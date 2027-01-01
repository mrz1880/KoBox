import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Cidr } from '../../../../src/domain/security/Cidr.js';
import {
  FirewallPolicy,
  InvalidFirewallPolicyError,
  type FirewallUser,
} from '../../../../src/domain/security/FirewallPolicy.js';
import { NFS_MOUNTD_PORT } from '../../../../src/domain/installation/rendering.js';
import { renderFirewallRules } from '../../../../src/domain/security/rendering.js';
import { IpAddress } from '../../../../src/domain/shared/IpAddress.js';
import { Username } from '../../../../src/domain/user/Username.js';

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../golden/security');

function expectGolden(name: string, actual: string): void {
  const goldenPath = join(GOLDEN_DIR, name);
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(goldenPath, actual);
  }
  expect(actual).toBe(readFileSync(goldenPath, 'utf8'));
}

const users: readonly FirewallUser[] = [
  {
    username: Username.parse('bob'),
    uid: 1002,
    rtorrentPort: 45002,
    scgiPort: 51102,
    addresses: [IpAddress.parse('198.51.100.9')],
  },
  {
    username: Username.parse('alice'),
    uid: 1001,
    rtorrentPort: 45001,
    scgiPort: 51101,
    addresses: [IpAddress.parse('198.51.100.7'), IpAddress.parse('192.0.2.42')],
  },
];

const settings = {
  sshPort: 22,
  portalPort: 8189,
  blocklistSet: false,
  vpn: {
    tunGwPort: 8193,
    tunPort: 8194,
    tapPort: 8195,
    tunGwSubnet: Cidr.parse('10.0.0.0/24'),
    tunSubnet: Cidr.parse('10.0.1.0/24'),
    tapSubnet: Cidr.parse('10.0.2.0/24'),
  },
} as const;

function policyWith(
  policyUsers: readonly FirewallUser[],
  opts?: { blocklistSet?: boolean },
): FirewallPolicy {
  return FirewallPolicy.create({
    ...settings,
    users: policyUsers,
    blocklistSet: opts?.blocklistSet ?? false,
  });
}

describe('FirewallPolicy', () => {
  it('should_reject_out_of_range_ports_and_uids', () => {
    expect(() => FirewallPolicy.create({ ...settings, sshPort: 0, users: [] })).toThrow(
      InvalidFirewallPolicyError,
    );
    expect(() => FirewallPolicy.create({ ...settings, portalPort: 65536, users: [] })).toThrow(
      InvalidFirewallPolicyError,
    );
    expect(() =>
      policyWith([{ ...users[0]!, uid: 0 }]),
    ).toThrow(InvalidFirewallPolicyError);
    expect(() =>
      policyWith([{ ...users[0]!, rtorrentPort: 1.5 }]),
    ).toThrow(InvalidFirewallPolicyError);
  });

  it('should_reject_duplicate_usernames', () => {
    expect(() => policyWith([users[0]!, users[0]!])).toThrow(InvalidFirewallPolicyError);
  });

  it('should_reject_usernames_whose_chain_name_would_exceed_the_iptables_limit', () => {
    // iptables chain names are capped at 28 chars; "kobox-u-" leaves 20.
    // Failing at policy construction names the culprit instead of letting
    // every iptables-restore die opaquely.
    const tooLong = { ...users[0]!, username: Username.parse('a'.repeat(21)) };
    expect(() => policyWith([tooLong])).toThrow(InvalidFirewallPolicyError);
    expect(() => policyWith([{ ...users[0]!, username: Username.parse('a'.repeat(20)) }])).not.toThrow();
  });

  it('should_accept_ports_1_and_65535_for_every_port_it_holds', () => {
    for (const port of [1, 65535]) {
      const policy = FirewallPolicy.create({
        ...settings,
        sshPort: port,
        portalPort: port,
        vpn: { ...settings.vpn, tunGwPort: port, tunPort: port, tapPort: port },
        users: [{ ...users[0]!, rtorrentPort: port }],
      });
      expect(policy.sshPort).toBe(port);
    }
  });

  it('should_name_each_port_out_of_range', () => {
    const cases: readonly [string, () => FirewallPolicy][] = [
      ['sshPort', () => FirewallPolicy.create({ ...settings, sshPort: 65536, users: [] })],
      ['portalPort', () => FirewallPolicy.create({ ...settings, portalPort: 0, users: [] })],
      [
        'vpn.tunGwPort',
        () => FirewallPolicy.create({ ...settings, vpn: { ...settings.vpn, tunGwPort: 0 }, users: [] }),
      ],
      [
        'vpn.tunPort',
        () => FirewallPolicy.create({ ...settings, vpn: { ...settings.vpn, tunPort: 0 }, users: [] }),
      ],
      [
        'vpn.tapPort',
        () => FirewallPolicy.create({ ...settings, vpn: { ...settings.vpn, tapPort: 0 }, users: [] }),
      ],
      ['rtorrentPort of bob', () => policyWith([{ ...users[0]!, rtorrentPort: 65536 }])],
      ['scgiPort of bob', () => policyWith([{ ...users[0]!, scgiPort: 0 }])],
    ];
    for (const [what, create] of cases) {
      expect(create).toThrow(`invalid firewall policy: ${what} must be a port in 1-65535`);
    }
  });

  it('should_accept_uid_1_and_refuse_a_fractional_uid', () => {
    expect(policyWith([{ ...users[0]!, uid: 1 }]).users[0]?.uid).toBe(1);
    expect(() => policyWith([{ ...users[0]!, uid: 1001.5 }])).toThrow(
      'uid of bob must be a positive integer, got 1001.5',
    );
    expect(() => policyWith([{ ...users[0]!, uid: 0 }])).toThrow(
      'uid of bob must be a positive integer, got 0',
    );
  });

  it('should_name_the_duplicate_and_the_overlong_user', () => {
    expect(() => policyWith([users[0]!, users[0]!])).toThrow('duplicate user bob');
    expect(() =>
      policyWith([{ ...users[0]!, username: Username.parse('a'.repeat(21)) }]),
    ).toThrow(`username ${'a'.repeat(21)} is too long for an iptables chain name (max 20)`);
  });

  it('should_hold_users_sorted_by_name_and_keep_its_settings', () => {
    const policy = policyWith(users, { blocklistSet: true });
    expect(policy.users.map((user) => user.username.value)).toEqual(['alice', 'bob']);
    expect(policy.portalPort).toBe(8189);
    expect(policy.vpn.tunPort).toBe(8194);
    expect(policy.blocklistSet).toBe(true);
  });

  it('should_close_ssh_to_all_as_soon_as_one_user_declares_an_address', () => {
    const undeclared = { ...users[0]!, addresses: [] };
    expect(policyWith([]).sshOpenToAll).toBe(true);
    expect(policyWith([undeclared]).sshOpenToAll).toBe(true);
    expect(policyWith([undeclared, users[1]!]).sshOpenToAll).toBe(false);
  });
});

describe('renderFirewallRules', () => {
  it('should_render_the_complete_ruleset_deterministically', () => {
    // golden documents the full variant (ipset available)
    const file = renderFirewallRules(policyWith(users, { blocklistSet: true }));
    expect(file.path).toBe('/etc/kobox/firewall.rules');
    expect(file.mode).toBe('0600');
    expect(file.owner).toBe('root');
    expectGolden('firewall.rules.golden', file.content);
  });

  it('should_keep_ssh_open_to_all_while_no_address_is_declared', () => {
    // a fresh box is reached over SSH by whoever installs it
    const undeclared = users.map((user) => ({ ...user, addresses: [] }));
    for (const content of [
      renderFirewallRules(policyWith([])).content,
      renderFirewallRules(policyWith(undeclared)).content,
    ]) {
      expect(content).toContain('-A INPUT -p tcp --dport 22 -j ACCEPT');
    }
  });

  it('should_always_preserve_loopback_established_and_ssh_even_with_no_users', () => {
    // Anti-lockout by construction: there is no API to omit these three rules.
    const content = renderFirewallRules(policyWith([])).content;
    expect(content).toContain('-A INPUT -i lo -j ACCEPT');
    expect(content).toContain('-A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT');
    expect(content).toContain('-A INPUT -p tcp --dport 22 -j ACCEPT');
    const lines = content.split('\n');
    const sshIndex = lines.findIndex((line) => line === '-A INPUT -p tcp --dport 22 -j ACCEPT');
    const loIndex = lines.findIndex((line) => line === '-A INPUT -i lo -j ACCEPT');
    expect(loIndex).toBeGreaterThan(-1);
    expect(loIndex).toBeLessThan(sshIndex);
  });

  it('should_answer_ssh_only_from_declared_addresses_and_the_vpn_once_an_address_is_declared', () => {
    // option 2 of the access policy: the web stays open to all, SSH and SFTP
    // (the most attacked door) answer only declared addresses and the tunnels
    const lines = renderFirewallRules(policyWith(users)).content.split('\n');

    expect(lines).not.toContain('-A INPUT -p tcp --dport 22 -j ACCEPT');
    for (const subnet of ['10.0.0.0/24', '10.0.1.0/24', '10.0.2.0/24']) {
      expect(lines).toContain(`-A INPUT -s ${subnet} -p tcp --dport 22 -j ACCEPT`);
    }
    // declared addresses are trusted for every port, SSH included
    expect(lines).toContain(
      '-A INPUT -s 198.51.100.9 -m comment --comment "kobox:trusted:bob" -j ACCEPT',
    );
  });

  it('should_default_deny_input_and_forward_but_never_block_output', () => {
    // Issue #120: outbound is metered, never blocked — tracker announces and
    // blocklist downloads cannot be broken by the firewall.
    const content = renderFirewallRules(policyWith(users)).content;
    expect(content).toContain(':INPUT DROP [0:0]');
    expect(content).toContain(':FORWARD DROP [0:0]');
    expect(content).toContain(':OUTPUT ACCEPT [0:0]');
    expect(content).not.toMatch(/-A OUTPUT .*-j (DROP|REJECT)/);
  });

  // a member's device in a tunnel is theirs alone: the box routes the full
  // tunnel to the internet, and never one member to another
  it('should_route_the_full_tunnel_out_and_no_member_to_another', () => {
    const lines = renderFirewallRules(policyWith(users)).content.split('\n');

    expect(lines.filter((line) => line.startsWith('-A FORWARD '))).toEqual([
      '-A FORWARD -d 10.0.0.0/24 -m conntrack --ctstate NEW -j DROP',
      '-A FORWARD -d 10.0.1.0/24 -m conntrack --ctstate NEW -j DROP',
      '-A FORWARD -d 10.0.2.0/24 -m conntrack --ctstate NEW -j DROP',
      '-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
      '-A FORWARD -i tun+ -s 10.0.0.0/24 -j ACCEPT',
    ]);
  });

  it('should_let_only_the_member_and_the_box_services_open_a_control_port', () => {
    const lines = renderFirewallRules(
      FirewallPolicy.create({ ...settings, users, portalUid: 990 }),
    ).content.split('\n');

    // in this order: what returns is let through, the last rule refuses the rest
    expect(lines.filter((line) => line.startsWith('-A kobox-scgi '))).toEqual([
      '-A kobox-scgi -m owner --uid-owner root -j RETURN',
      '-A kobox-scgi -m owner --uid-owner www-data -j RETURN',
      '-A kobox-scgi -m owner --uid-owner 990 -j RETURN',
      '-A kobox-scgi -p tcp --dport 51101 -m owner --uid-owner 1001 -j RETURN',
      '-A kobox-scgi -p tcp --dport 51101 -j REJECT --reject-with tcp-reset',
      '-A kobox-scgi -p tcp --dport 51102 -m owner --uid-owner 1002 -j RETURN',
      '-A kobox-scgi -p tcp --dport 51102 -j REJECT --reject-with tcp-reset',
      '-A kobox-scgi -p tcp --dport 8190 -j REJECT --reject-with tcp-reset', // the portal, past nginx
    ]);
    // new loopback connections only, ahead of the metering
    const jump = lines.indexOf('-A OUTPUT -o lo -p tcp --syn -j kobox-scgi');
    expect(jump).toBeGreaterThan(-1);
    expect(jump).toBeLessThan(lines.indexOf('-A OUTPUT -j kobox-meter-out'));
  });

  it('should_name_no_portal_account_while_the_portal_is_not_installed', () => {
    // one unknown account makes iptables-restore refuse the whole file
    const content = renderFirewallRules(policyWith(users)).content;
    expect(content).not.toContain('undefined');
    expect(content).not.toContain('kobox-portal');
  });

  it('should_drop_blocklisted_sources_after_the_lifelines_when_the_ipset_is_available', () => {
    // pgl retired (Phase 5): the kernel enforcement is one match-set rule
    const lines = renderFirewallRules(policyWith(users, { blocklistSet: true })).content.split('\n');
    expect(lines).not.toContain(':pgl_in - [0:0]');
    const dropIndex = lines.indexOf('-A INPUT -m set --match-set kobox-bl src -j DROP');
    const establishedIndex = lines.indexOf(
      '-A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
    );
    const portalIndex = lines.indexOf('-A INPUT -p tcp --dport 8189 -j ACCEPT');
    expect(dropIndex).toBeGreaterThan(establishedIndex);
    expect(dropIndex).toBeLessThan(portalIndex); // blocklisted IPs never reach services
  });

  it('should_let_certificate_validation_reach_port_80_ahead_of_the_blocklist', () => {
    // Let's Encrypt validates from several clouds at once, and the blocklists
    // cover whole cloud ranges: dropped there, no certificate is ever issued or
    // renewed. Port 80 serves the challenge and a redirect to https, nothing else.
    const lines = renderFirewallRules(policyWith(users, { blocklistSet: true })).content.split('\n');
    const http = lines.indexOf('-A INPUT -p tcp --dport 80 -j ACCEPT');
    const dropIndex = lines.indexOf('-A INPUT -m set --match-set kobox-bl src -j DROP');
    expect(http).toBeGreaterThan(-1);
    expect(http).toBeLessThan(dropIndex);
  });

  it('should_omit_the_match_set_rule_when_the_kernel_lacks_ipset', () => {
    // containers without the ip_set module still get a loadable ruleset
    const content = renderFirewallRules(policyWith(users, { blocklistSet: false })).content;
    expect(content).not.toContain('--match-set');
    expect(content).not.toContain('pgl_in');
  });

  it('should_trust_declared_user_addresses_before_the_blocklist_drop', () => {
    const lines = renderFirewallRules(policyWith(users, { blocklistSet: true })).content.split('\n');
    const trusted = lines.indexOf(
      '-A INPUT -s 192.0.2.42 -m comment --comment "kobox:trusted:alice" -j ACCEPT',
    );
    const dropIndex = lines.indexOf('-A INPUT -m set --match-set kobox-bl src -j DROP');
    expect(trusted).toBeGreaterThan(-1);
    expect(trusted).toBeLessThan(dropIndex);
  });

  it('should_route_each_user_rtorrent_port_through_its_chain_with_metering', () => {
    const content = renderFirewallRules(policyWith(users)).content;
    expect(content).toContain('-A INPUT -p tcp --dport 45001 -j kobox-u-alice');
    expect(content).toContain('-A kobox-u-alice -j kobox-meter-in');
    expect(content).toContain('-A kobox-u-alice -j ACCEPT');
    expect(content).toContain(
      '-A kobox-meter-in -p tcp --dport 45001 -m comment --comment "kobox:ingress:alice" -j RETURN',
    );
    expect(content).toContain(
      '-A kobox-meter-out -m owner --uid-owner 1001 -m comment --comment "kobox:egress:alice" -j RETURN',
    );
  });

  it('should_leave_what_kobox_sends_for_a_member_out_of_their_own_traffic', () => {
    const lines = renderFirewallRules(
      FirewallPolicy.create({ ...settings, users, syncGid: 1700 }),
    ).content.split('\n');

    // in this order: what returns first is not counted
    expect(lines.filter((line) => line.startsWith('-A kobox-meter-out '))).toEqual([
      '-A kobox-meter-out -m owner --gid-owner 1700 -j RETURN',
      '-A kobox-meter-out -m owner --uid-owner 1001 -m comment --comment "kobox:egress:alice" -j RETURN',
      '-A kobox-meter-out -m owner --uid-owner 1002 -m comment --comment "kobox:egress:bob" -j RETURN',
    ]);
  });

  it('should_name_no_sync_group_while_it_does_not_exist', () => {
    expect(renderFirewallRules(policyWith(users)).content).not.toContain('--gid-owner');
  });

  it('should_open_nfs_and_samba_to_the_vpn_tunnels_and_never_to_the_internet', () => {
    const lines = renderFirewallRules(policyWith(users)).content.split('\n');
    const nfs = [
      '-p tcp --dport 111',
      '-p udp --dport 111',
      '-p tcp --dport 2049',
      `-p tcp --dport ${String(NFS_MOUNTD_PORT)}`,
      `-p udp --dport ${String(NFS_MOUNTD_PORT)}`,
    ];
    const samba = '-p tcp --dport 445';
    const expected = [
      ...['10.0.0.0/24', '10.0.1.0/24'].flatMap((subnet) =>
        [...nfs, samba].map((match) => `-A INPUT -s ${subnet} ${match} -j ACCEPT`),
      ),
      // a tap client picks its own address, which is all NFS goes by
      `-A INPUT -s 10.0.2.0/24 ${samba} -j ACCEPT`,
    ];

    const fileSharing = lines.filter((line) =>
      new RegExp(`--dport (111|2049|445|${String(NFS_MOUNTD_PORT)}) `).test(line),
    );
    expect([...fileSharing].sort()).toEqual([...expected].sort());
  });

  it('should_own_only_the_filter_table', () => {
    const content = renderFirewallRules(policyWith(users)).content;
    // nat is SHARED (Docker's embedded DNS and bridges live there — on the
    // container AND on the real box): iptables-restore replaces whole tables,
    // so nat must never appear here. The VPN masquerade is ensured by a
    // targeted check-then-add, like the shaper owns mangle.
    expect(content).not.toContain('*nat');
    expect(content).not.toContain('MASQUERADE');
    // mangle is owned by the shaper: a firewall re-apply must not wipe live throttles
    expect(content).not.toContain('*mangle');
  });

  it('should_render_identically_regardless_of_user_input_order', () => {
    const forward = renderFirewallRules(policyWith(users)).content;
    const reversed = renderFirewallRules(policyWith([...users].reverse())).content;
    expect(reversed).toBe(forward);
  });
});
