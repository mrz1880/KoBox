import { NGINX_ACCESS_LOG, WEB_SERVER_USER } from '../installation/platform.js';
import { HTTPS_PORT, NFS_MOUNTD_PORT, PORTAL_HTTP_PORT, SAMBA_PORT } from '../installation/rendering.js';
import type { RenderedFile } from '../shared/files.js';
import { managedHeader } from '../shared/managedHeader.js';
import type { IpAddress } from '../shared/IpAddress.js';
import type { FirewallPolicy, FirewallUser } from './FirewallPolicy.js';
import { VPN_VARIANTS, bindsClientAddress, subnetOf } from './vpn.js';

// Pure, deterministic render of the complete firewall desired state as one
// iptables-restore document (never incremental -A over a live table). The
// mangle table is deliberately absent: it belongs to the shaper, so a firewall
// re-apply keeps live throttles.

function ipSortKey(ip: string): number {
  return ip.split('.').reduce((acc, octet) => acc * 256 + Number(octet), 0);
}

function chainOf(user: FirewallUser): string {
  return `kobox-u-${user.username.value}`;
}

// Deliberate legacy parity: a member's declared address is trusted for EVERY
// service, ahead of the pgl filter (like the legacy user rules + allow.p2p
// whitelisting). Per-service restriction would live in the kobox-u-* chains.
function trustedRules(users: readonly FirewallUser[]): readonly string[] {
  return users.flatMap((user) =>
    [...user.addresses]
      .sort((a, b) => ipSortKey(a.value) - ipSortKey(b.value))
      .map(
        (ip) =>
          `-A INPUT -s ${ip.value} -m comment --comment "kobox:trusted:${user.username.value}" -j ACCEPT`,
      ),
  );
}

// Whoever talks to an rTorrent's control port runs commands as its member, and
// loopback is shared by every account of the box: only root (the worker), the
// web server (/RPC-<USER>, which the portal gates), the portal's health page
// and the member themselves open a connection to it.
const CONTROL_CHAIN = 'kobox-scgi';

function controlPortRules({ users, portalUid }: FirewallPolicy): readonly string[] {
  const everyPort = [
    'root',
    WEB_SERVER_USER,
    ...(portalUid === undefined ? [] : [String(portalUid)]),
  ];
  return [
    ...everyPort.map((owner) => `-A ${CONTROL_CHAIN} -m owner --uid-owner ${owner} -j RETURN`),
    ...users.flatMap((user) => [
      `-A ${CONTROL_CHAIN} -p tcp --dport ${String(user.scgiPort)} -m owner --uid-owner ${String(user.uid)} -j RETURN`,
      `-A ${CONTROL_CHAIN} -p tcp --dport ${String(user.scgiPort)} -j REJECT --reject-with tcp-reset`,
    ]),
    // the portal believes the visitor's address nginx hands it, and fail2ban
    // bans that address: nobody speaks to it past nginx
    `-A ${CONTROL_CHAIN} -p tcp --dport ${String(PORTAL_HTTP_PORT)} -j REJECT --reject-with tcp-reset`,
  ];
}

export function renderFirewallRules(policy: FirewallPolicy): RenderedFile {
  const { users, vpn, syncGid } = policy;
  const subnets = [vpn.tunGwSubnet, vpn.tunSubnet, vpn.tapSubnet];
  const nfsSubnets = VPN_VARIANTS.filter(bindsClientAddress).map((variant) => subnetOf(variant, vpn));

  const filter = [
    '*filter',
    ':INPUT DROP [0:0]',
    ':FORWARD DROP [0:0]',
    ':OUTPUT ACCEPT [0:0]',
    ':kobox-meter-in - [0:0]',
    ':kobox-meter-out - [0:0]',
    `:${CONTROL_CHAIN} - [0:0]`,
    ...users.map((user) => `:${chainOf(user)} - [0:0]`),
    // lifelines first — these three lines are the anti-lockout invariant
    '-A INPUT -i lo -j ACCEPT',
    '-A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
    '-A INPUT -p icmp -j ACCEPT',
    ...trustedRules(users),
    // Let's Encrypt validates from several clouds at once and the blocklists
    // cover whole cloud ranges: port 80 answers before them, or no certificate
    // is issued or renewed. It serves the challenge and a redirect, nothing else.
    '-A INPUT -p tcp --dport 80 -j ACCEPT',
    // pgl successor: blocklisted sources die before any service accept.
    // Trusted members and established flows were already accepted above —
    // the allow.p2p semantics, structurally.
    ...(policy.blocklistSet
      ? ['-A INPUT -m set --match-set kobox-bl src -j DROP']
      : []),
    ...(policy.sshOpenToAll
      ? [`-A INPUT -p tcp --dport ${String(policy.sshPort)} -j ACCEPT`]
      : subnets.map(
          (subnet) => `-A INPUT -s ${subnet.value} -p tcp --dport ${String(policy.sshPort)} -j ACCEPT`,
        )),
    `-A INPUT -p tcp --dport ${String(policy.portalPort)} -j ACCEPT`,
    `-A INPUT -p tcp --dport ${String(HTTPS_PORT)} -j ACCEPT`,
    `-A INPUT -p udp --dport ${String(vpn.tunGwPort)} -j ACCEPT`,
    `-A INPUT -p udp --dport ${String(vpn.tunPort)} -j ACCEPT`,
    `-A INPUT -p udp --dport ${String(vpn.tapPort)} -j ACCEPT`,
    // VPN clients resolve through the box (bind on the tunnel address)
    ...subnets.flatMap((subnet) => [
      `-A INPUT -s ${subnet.value} -p udp --dport 53 -j ACCEPT`,
      `-A INPUT -s ${subnet.value} -p tcp --dport 53 -j ACCEPT`,
    ]),
    // file sharing rides the tunnels only: NFS v3 (rpcbind, nfsd, the pinned
    // mountd; nolock, so no statd) and Samba. Each export still names one
    // member's own address, so the tunnel is the door and not the key. No NFS
    // from the tap tunnel, where a client picks its own address.
    ...nfsSubnets.flatMap((subnet) => [
      `-A INPUT -s ${subnet.value} -p tcp --dport 111 -j ACCEPT`,
      `-A INPUT -s ${subnet.value} -p udp --dport 111 -j ACCEPT`,
      `-A INPUT -s ${subnet.value} -p tcp --dport 2049 -j ACCEPT`,
      `-A INPUT -s ${subnet.value} -p tcp --dport ${String(NFS_MOUNTD_PORT)} -j ACCEPT`,
      `-A INPUT -s ${subnet.value} -p udp --dport ${String(NFS_MOUNTD_PORT)} -j ACCEPT`,
    ]),
    // Samba asks for the member's password, whatever the tunnel
    ...subnets.map(
      (subnet) => `-A INPUT -s ${subnet.value} -p tcp --dport ${String(SAMBA_PORT)} -j ACCEPT`,
    ),
    ...users.map(
      (user) => `-A INPUT -p tcp --dport ${String(user.rtorrentPort)} -j ${chainOf(user)}`,
    ),
    // Nobody reaches a member's device through the box, another member least of
    // all. Only the full tunnel is routed, out to the internet: the two others
    // lead to the box itself. It must come out of a tunnel, where OpenVPN holds
    // a client to its address: a machine next to the box can write that address
    // on what it sends.
    ...subnets.map(
      (subnet) => `-A FORWARD -d ${subnet.value} -m conntrack --ctstate NEW -j DROP`,
    ),
    '-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
    `-A FORWARD -i tun+ -s ${vpn.tunGwSubnet.value} -j ACCEPT`,
    // opening a connection is what is refused: what is open already goes on
    `-A OUTPUT -o lo -p tcp --syn -j ${CONTROL_CHAIN}`,
    '-A OUTPUT -j kobox-meter-out',
    ...controlPortRules(policy),
    ...users.flatMap((user) => [`-A ${chainOf(user)} -j kobox-meter-in`, `-A ${chainOf(user)} -j ACCEPT`]),
    ...users.map(
      (user) =>
        `-A kobox-meter-in -p tcp --dport ${String(user.rtorrentPort)} -m comment --comment "kobox:ingress:${user.username.value}" -j RETURN`,
    ),
    // KoBox sending a member's downloads home is not their seeding: counted as
    // theirs, it got them throttled, and the sending with them
    ...(syncGid === undefined
      ? []
      : [`-A kobox-meter-out -m owner --gid-owner ${String(syncGid)} -j RETURN`]),
    ...users.map(
      (user) =>
        `-A kobox-meter-out -m owner --uid-owner ${String(user.uid)} -m comment --comment "kobox:egress:${user.username.value}" -j RETURN`,
    ),
    'COMMIT',
  ];

  // ONLY the filter table is owned. iptables-restore replaces whole tables:
  // nat is shared with Docker (embedded DNS DNAT, bridge rules — in dev
  // containers AND on the real box) so the VPN masquerade is ensured by a
  // targeted check-then-add in the adapter; mangle belongs to the shaper.
  return {
    path: '/etc/kobox/firewall.rules',
    content: [
      managedHeader('#', 'firewall'),
      '# Applied atomically via iptables-restore; blocklist lives in the kobox-bl ipset.',
      ...filter,
      '',
    ].join('\n'),
    mode: '0600',
    owner: 'root',
    group: 'root',
  };
}

const ROOT_FILE = { mode: '0644', owner: 'root', group: 'root' } as const;

// Where each fail2ban file KoBox owns lives: its render and the configuration
// files screen both read these.
export const FAIL2BAN_JAILS_PATH = '/etc/fail2ban/jail.d/kobox.local';
export const PORTAL_LOGIN_FILTER_PATH = '/etc/fail2ban/filter.d/kobox-portal.conf';
export const NEXTCLOUD_AUTH_FILTER_PATH = '/etc/fail2ban/filter.d/kobox-nextcloud.conf';
export const PUBLICKEY_FLOOD_FILTER_PATH = '/etc/fail2ban/filter.d/kobox-publickey-flood.conf';

// The jail no stock fail2ban setup has: it counts *accepted* publickey logins.
// A valid key makes a flood invisible to every failure-based jail (the user-h
// vector: 1979 connections/day) — abnormal success frequency IS the signal.
export interface JailPorts {
  readonly sshPort: number;
  // the portal and Nextcloud answer on it as well as on 80 and 443
  readonly portalPort: number;
}

export function renderFail2banJails(
  ignoreIps: readonly IpAddress[],
  { sshPort, portalPort }: JailPorts,
): RenderedFile {
  const webPorts = `http,https,${String(portalPort)}`;
  const sorted = [...ignoreIps].sort((a, b) => ipSortKey(a.value) - ipSortKey(b.value));
  const ignoreLine = ['127.0.0.1/8', '::1', ...sorted.map((ip) => ip.value)].join(' ');
  return {
    path: FAIL2BAN_JAILS_PATH,
    content: [
      managedHeader('#', 'fail2ban jails'),
      '# backend is set per-jail (not in DEFAULT): the journald backend fits',
      '# the ssh jails only; nginx jails keep their file-based default.',
      '[DEFAULT]',
      `ignoreip = ${ignoreLine}`,
      '',
      '[sshd]',
      'enabled = true',
      'backend = systemd',
      `port = ${String(sshPort)}`,
      '',
      '[nginx-http-auth]',
      'enabled = true',
      '',
      '[kobox-publickey-flood]',
      'enabled = true',
      'backend = systemd',
      'filter = kobox-publickey-flood',
      `port = ${String(sshPort)}`,
      'maxretry = 30',
      'findtime = 3600',
      'bantime = 3600',
      '',
      // the Phase 6 replacement for the legacy shared Basic Auth brute-force
      // surface: counts failed portal logins from the portal's journal
      '[kobox-portal]',
      'enabled = true',
      'backend = systemd',
      'filter = kobox-portal',
      `port = ${webPorts}`,
      'maxretry = 10',
      'findtime = 600',
      'bantime = 3600',
      '',
      // Nextcloud's desktop and mobile apps sign in with the password, not
      // through the portal: a refused one shows as a 401 naming a user in the
      // web server's own log
      '[kobox-nextcloud]',
      'enabled = true',
      'filter = kobox-nextcloud',
      `logpath = ${NGINX_ACCESS_LOG}`,
      `port = ${webPorts}`,
      'maxretry = 10',
      'findtime = 600',
      'bantime = 3600',
      '',
    ].join('\n'),
    ...ROOT_FILE,
  };
}

// Bans repeated failed portal logins. The portal logs one line per failure to
// the journal; the IP is the client address the portal saw behind nginx. The
// unit is journald's own field: any account can log under the portal's
// identifier, and choose who gets banned.
export function renderPortalLoginFilter(): RenderedFile {
  return {
    path: PORTAL_LOGIN_FILTER_PATH,
    content: [
      '# KoBox: bans repeated failed portal logins (application auth, Phase 6).',
      '[Definition]',
      'journalmatch = _SYSTEMD_UNIT=kobox-portal.service',
      String.raw`failregex = portal login failed for .* from <HOST>`,
      'ignoreregex =',
      '',
    ].join('\n'),
    ...ROOT_FILE,
  };
}

// A Basic Auth request to WebDAV, OCS or a public link that named a user and
// got a 401: a refused password. The first request of a sync client carries no
// credentials ("-") and gets its 401 challenge; that one is not counted.
export function renderNextcloudAuthFilter(): RenderedFile {
  return {
    path: NEXTCLOUD_AUTH_FILTER_PATH,
    content: [
      '# KoBox: bans repeated refused Nextcloud passwords (apps, WebDAV, OCS).',
      '[Definition]',
      String.raw`failregex = ^<HOST> - (?!- )\S+ \[[^\]]*\] "[A-Z]+ /nextcloud/(?:remote\.php|public\.php|ocs)/\S* HTTP/[^"]*" 401 `,
      'ignoreregex =',
      '',
    ].join('\n'),
    ...ROOT_FILE,
  };
}

// OpenSSH logs its sessions from a binary of their own since version 10
export const SSHD_IDENTIFIERS = ['sshd', 'sshd-session'] as const;

export function renderPublickeyFloodFilter(): RenderedFile {
  return {
    path: PUBLICKEY_FLOOD_FILTER_PATH,
    content: [
      '# KoBox: bans a flood of *successful* publickey logins (abnormal auth',
      '# frequency with a valid key, invisible to failure-based jails).',
      '[Definition]',
      // an identifier is anybody's to choose, the uid is the kernel's word
      `journalmatch = ${SSHD_IDENTIFIERS.map((identifier) => `SYSLOG_IDENTIFIER=${identifier} _UID=0`).join(' + ')}`,
      // from the start of the line (host, sshd[pid]:): further on, the text can
      // be the login name a client sent
      String.raw`failregex = ^\s*(?:\S+ )?sshd(?:-session)?(?:\[\d+\])?: Accepted publickey for \S+ from <HOST> port \d+`,
      'ignoreregex =',
      '',
    ].join('\n'),
    ...ROOT_FILE,
  };
}

// Every filter the jails name. The render job writes exactly these and the
// uninstall removes exactly these, so a new filter cannot be left behind.
export function renderFail2banFilters(): readonly RenderedFile[] {
  return [renderPublickeyFloodFilter(), renderPortalLoginFilter(), renderNextcloudAuthFilter()];
}

// Every fail2ban file KoBox owns on the host: the jails and their filters.
export function fail2banManagedPaths(): readonly string[] {
  return [FAIL2BAN_JAILS_PATH, ...renderFail2banFilters().map((filter) => filter.path)];
}
