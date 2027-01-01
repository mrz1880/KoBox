import { beforeEach, describe, expect, it } from 'vitest';
import {
  MEMBER_PORT_RESERVATION_PATH,
  NFS_MOUNTD_PORT,
  renderMemberPortReservation,
} from '../../../../src/domain/installation/rendering.js';
import {
  InstallGuardError,
  buildInstallers,
  nextcloudSsoRelease,
  type ComponentInstaller,
  type InstallerContext,
} from '../../../../src/application/installation/installers.js';
import { renderUnattendedUpgrades } from '../../../../src/domain/maintenance/unattendedUpgradesRendering.js';
import type { CertbotRequest } from '../../../../src/application/maintenance/CertbotPort.js';
import { RenderFail2ban } from '../../../../src/application/security/RenderFail2ban.js';
import type { SecuritySettings } from '../../../../src/application/security/settings.js';
import { InMemoryUserAddressRepository } from '../../../../src/infrastructure/persistence/InMemoryUserAddressRepository.js';
import { FakeNetworkServices } from '../../../../src/infrastructure/system/fakes/FakeNetworkServices.js';
import type { SystemFacts } from '../../../../src/domain/installation/ports.js';
import { Cidr } from '../../../../src/domain/security/Cidr.js';
import type { HostKeyPairPort } from '../../../../src/domain/security/ports.js';
import { FakeConfigChecks } from '../../../../src/infrastructure/system/fakes/FakeConfigChecks.js';
import { FakeInstallHost } from '../../../../src/infrastructure/system/fakes/FakeInstallHost.js';
import { FakeIpset } from '../../../../src/infrastructure/system/fakes/FakeIpset.js';
import { FakePackages } from '../../../../src/infrastructure/system/fakes/FakePackages.js';
import { FakeSystemd } from '../../../../src/infrastructure/system/fakes/FakeSystemd.js';
import { FakeVpnPki } from '../../../../src/infrastructure/system/fakes/FakeVpnPki.js';
import { FakeNextcloud } from '../../../../src/infrastructure/system/fakes/FakeNextcloud.js';

const healthyFacts: SystemFacts = {
  osId: 'debian',
  osVersionId: '13',
  arch: 'amd64',
  euid: 0,
  rootFsType: 'ext4',
  hasDefaultRoute: true,
  hasTunDevice: true,
};

interface World {
  readonly packages: FakePackages;
  readonly host: FakeInstallHost;
  readonly systemd: FakeSystemd;
  readonly checks: FakeConfigChecks;
  readonly pki: FakeVpnPki;
  readonly ipset: FakeIpset;
  readonly hostKeys: FakeHostKeyPair;
  readonly certbot: FakeCertbot;
  readonly nextcloud: RecordingNextcloud;
  // host and Nextcloud steps in the order they happened, where order matters
  readonly journal: string[];
  readonly security: SecuritySettings;
  readonly installers: ReadonlyMap<string, ComponentInstaller>;
}

// records requests and materializes the live chain like real certbot would
class FakeCertbot {
  readonly requests: CertbotRequest[] = [];
  failWith: string | undefined = undefined;

  constructor(private readonly host: FakeInstallHost) {}

  async obtain(request: CertbotRequest): Promise<void> {
    if (this.failWith !== undefined) {
      throw new Error(this.failWith);
    }
    this.requests.push(request);
    await this.host.ensureFile({
      path: `/etc/letsencrypt/live/${request.domain}/fullchain.pem`,
      content: 'CHAIN',
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
  }
}

// Records that the sealing pair was provisioned; the real generation is
// integration-tested (it must never regenerate over an existing private key).
class FakeHostKeyPair implements HostKeyPairPort {
  calls = 0;
  ensurePair(): Promise<void> {
    this.calls += 1;
    return Promise.resolve();
  }
}

// remembers which admin account Nextcloud was installed with
class RecordingNextcloud extends FakeNextcloud {
  readonly installedWith: { adminUser: string; adminPassword: string }[] = [];

  // the base fake ignores its arguments; the port passes (adminUser, adminPassword)
  override install(...args: readonly string[]): Promise<void> {
    const [adminUser = '', adminPassword = ''] = args;
    this.installedWith.push({ adminUser, adminPassword });
    return super.install();
  }
}

function buildWorld(overrides?: {
  facts?: Partial<SystemFacts>;
  manageAptSources?: boolean;
  quotaFs?: string;
  rutorrentPin?: 'none';
  nanomonPin?: 'none';
  nextcloud?: {
    url: string;
    sha256: string;
    adminPassword?: string;
    sso?: { url: string; sha256: string };
  };
  speedtestPin?: 'none';
  rtorrentPin?: 'none';
  autoUpdates?: 'on' | 'off';
  letsencrypt?: { domain: string; email: string; acmeUrl?: string };
}): World {
  const journal: string[] = [];
  const packages = new FakePackages();
  const host = new FakeInstallHost(journal);
  const systemd = new FakeSystemd();
  const checks = new FakeConfigChecks();
  const pki = new FakeVpnPki();
  const ipset = new FakeIpset();
  const hostKeys = new FakeHostKeyPair();
  const certbot = new FakeCertbot(host);
  const nextcloud = new RecordingNextcloud(journal);
  const ctx: InstallerContext = {
    packages,
    nextcloud,
    files: host,
    systemd,
    checks,
    host,
    ipset,
    hostKeys,
    certbot,
    pki,
    pkiProvision: pki,
    artifacts: host,
    facts: { ...healthyFacts, ...overrides?.facts },
    security: {
      sshPort: 22,
      portalPort: 8189,
      vpn: {
        tunGwPort: 8193,
        tunPort: 8194,
        tapPort: 8195,
        tunGwSubnet: Cidr.parse('10.0.0.0/24'),
        tunSubnet: Cidr.parse('10.0.1.0/24'),
        tapSubnet: Cidr.parse('10.0.2.0/24'),
      },
    },
    install: {
      nodeBin: '/usr/bin/node',
      sourceDir: '/opt/kobox-src',
      currentLink: '/opt/kobox/current',
      koboxBin: '/usr/local/bin/kobox',
      manageAptSources: overrides?.manageAptSources ?? false,
      autoUpdates: overrides?.autoUpdates ?? 'on',
      ...(overrides?.rutorrentPin !== 'none' && {
        rutorrentUrl: 'https://releases.example.net/rutorrent-4.3.9.tar.gz',
        rutorrentSha256: 'a'.repeat(64),
      }),
      ...(overrides?.nextcloud !== undefined && {
        nextcloudUrl: overrides.nextcloud.url,
        nextcloudSha256: overrides.nextcloud.sha256,
        ...(overrides.nextcloud.adminPassword !== undefined && {
          nextcloudAdminPassword: overrides.nextcloud.adminPassword,
        }),
        ...(overrides.nextcloud.sso !== undefined && {
          nextcloudSsoUrl: overrides.nextcloud.sso.url,
          nextcloudSsoSha256: overrides.nextcloud.sso.sha256,
        }),
      }),
      ...(overrides?.nanomonPin !== 'none' && {
        nanomonUrl: 'https://releases.example.net/nanomon-x86_64',
        nanomonSha256: 'b'.repeat(64),
      }),
      ...(overrides?.speedtestPin !== 'none' && {
        speedtestUrl: 'https://releases.example.net/librespeed-cli',
        speedtestSha256: 'c'.repeat(64),
      }),
      ...(overrides?.rtorrentPin !== 'none' && {
        rtorrentUrl: 'https://releases.example.net/rtorrent-0.16.31-trixie-amd64.tar.gz',
        rtorrentSha256: 'f'.repeat(64),
      }),
      ...(overrides?.quotaFs !== undefined && { quotaFs: overrides.quotaFs }),
      ...(overrides?.letsencrypt !== undefined && { letsencrypt: overrides.letsencrypt }),
      dbPath: '/var/lib/kobox/kobox.db',
      workerEnv: new Map([
        ['KOBOX_DB', '/var/lib/kobox/kobox.db'],
        // a worker-only secret: the root worker gets it, the portal must not
        ['KOBOX_DISCORD_WEBHOOK', 'the-webhook-secret'],
      ]),
    },
  };
  return {
    packages, host, systemd, checks, pki, ipset, hostKeys, certbot, nextcloud, journal,
    security: ctx.security,
    installers: buildInstallers(ctx),
  };
}

function installer(world: World, name: string): ComponentInstaller {
  const found = world.installers.get(name);
  if (!found) {
    throw new Error(`no installer for ${name}`);
  }
  return found;
}

let world: World;

beforeEach(() => {
  world = buildWorld();
});

describe('kobox-core installer', () => {
  // on a fresh box no member exists yet, and the folders that belong to all of
  // them (ruTorrent's profiles) are chowned to this group during the install
  it('should_create_the_members_group_before_any_member_exists', async () => {
    await installer(world, 'kobox-core').install();

    expect(world.host.groups).toContain('kobox-users');
  });

  // the firewall applied at the end of the install names it
  it('should_create_the_group_kobox_sends_files_under', async () => {
    await installer(world, 'kobox-core').install();

    expect(world.host.groups).toContain('kobox-sync');
  });

  it('should_create_dirs_render_units_and_activate_the_worker', async () => {
    const outcome = await installer(world, 'kobox-core').install();

    expect(outcome.state).toBe('installed');
    expect(world.host.dirs.get('/etc/kobox')).toBe('0755');
    // Phase 6: the DB dir is shared with the non-root portal (setgid group)
    expect(world.host.dirs.get('/var/lib/kobox')).toBe('2770');
    expect(world.host.serviceAccounts.has('kobox-portal')).toBe(true);
    expect(world.host.ownership.get('/var/lib/kobox')).toEqual({
      owner: 'root',
      group: 'kobox-portal',
      mode: '2770',
    });
    // The DIRECTORY being setgid is not enough: the database file is created by
    // whichever CLI invocation opens it first, and on a fresh box that happens
    // before this installer runs — so it lands root:root 0644 and the non-root
    // portal cannot write to it. Seen on a real install: the portal restart-
    // looped on "attempt to write a readonly database".
    expect(world.host.ownership.get('/var/lib/kobox/kobox.db')).toEqual({
      owner: 'root',
      group: 'kobox-portal',
      mode: '0660',
    });
    // Same trap one level down, seen on the first production box: SQLite made
    // the -wal and -shm files alongside, copying the 0644 the database had
    // then, and the worker keeps them open so they are never made again. The
    // portal writes the shared-memory index on every read.
    for (const sidecar of ['-wal', '-shm']) {
      expect(world.host.ownership.get(`/var/lib/kobox/kobox.db${sidecar}`)).toEqual({
        owner: 'root',
        group: 'kobox-portal',
        mode: '0660',
      });
    }
    expect(world.host.dirs.get('/var/spool/kobox/events')).toBe('1733');
    // the unit executes THROUGH the current symlink: upgrades flip the link,
    // never the unit (§5.6 versioned releases)
    expect(world.host.contentAt('/etc/systemd/system/kobox-worker.service')).toContain(
      'ExecStart=/usr/bin/node /opt/kobox/current/dist/interfaces/worker/main.js',
    );
    expect(world.host.symlinks.get('/opt/kobox/current')).toBe('/opt/kobox-src');
    expect(world.host.contentAt('/etc/kobox/worker.env')).toContain(
      'KOBOX_DB=/var/lib/kobox/kobox.db',
    );
    // the root worker is the one process that DOES hold the secrets
    expect(world.host.contentAt('/etc/kobox/worker.env')).toContain(
      'KOBOX_DISCORD_WEBHOOK=the-webhook-secret',
    );
    expect(world.systemd.log).toContain('daemon-reload');
    expect(world.systemd.log).toContain('enable-now kobox-worker');
    // boot oneshot is enabled but NOT started: no rules file exists yet
    expect(world.systemd.log).toContain('enable kobox-firewall');
  });

  it('should_provision_the_host_sealing_pair', async () => {
    await installer(world, 'kobox-core').install();

    // a NAS password cannot be sealed without it; the adapter itself guarantees
    // an existing private half is never regenerated
    expect(world.hostKeys.calls).toBe(1);
  });

  it('should_uninstall_units_but_never_touch_the_database_dir', async () => {
    await installer(world, 'kobox-core').install();

    await installer(world, 'kobox-core').uninstall();

    expect(world.systemd.log).toContain('disable-now kobox-worker');
    expect(world.host.contentAt('/etc/systemd/system/kobox-worker.service')).toBeUndefined();
    expect(world.host.contentAt('/etc/kobox/worker.env')).toBeUndefined();
    expect(world.host.dirs.has('/var/lib/kobox')).toBe(true);
  });
});

describe('sshd installer (the never-break-SSH guard)', () => {
  it('should_install_the_dropin_and_reload_only_after_sshd_t_passes', async () => {
    const outcome = await installer(world, 'sshd').install();

    expect(outcome.state).toBe('installed');
    expect(world.packages.installed).toContain('openssh-server');
    // what holds a member's rsync to their own folder
    expect(world.packages.installed).toEqual(expect.arrayContaining(['rsync', 'python3']));
    expect(world.host.contentAt('/etc/ssh/sshd_config.d/90-kobox.conf')).toContain(
      'PermitRootLogin prohibit-password',
    );
    expect(world.systemd.log).toContain('reload-or-restart ssh');
  });

  it('should_remove_the_dropin_and_throw_when_sshd_t_fails', async () => {
    world.checks.failSshd('Bad configuration option');

    await expect(installer(world, 'sshd').install()).rejects.toThrow(InstallGuardError);

    expect(world.host.contentAt('/etc/ssh/sshd_config.d/90-kobox.conf')).toBeUndefined();
    expect(world.systemd.log).not.toContain('reload-or-restart ssh');
  });

  it('should_roll_back_even_when_the_checker_itself_dies', async () => {
    // a checker spawn failure/timeout must not leave an unvalidated render
    world.checks.throwSshd(new Error('sshd binary vanished'));

    await expect(installer(world, 'sshd').install()).rejects.toThrow('sshd binary vanished');

    expect(world.host.contentAt('/etc/ssh/sshd_config.d/90-kobox.conf')).toBeUndefined();
  });

  it('should_not_reload_sshd_when_nothing_changed_on_re_run', async () => {
    await installer(world, 'sshd').install();
    world.systemd.log.length = 0;

    await installer(world, 'sshd').install();

    expect(world.systemd.log).not.toContain('reload-or-restart ssh');
  });
});

describe('nginx installer', () => {
  it('should_remove_the_debian_default_site_that_would_swallow_the_acme_port', async () => {
    // stock Debian nginx ships sites-enabled/default with `listen 80
    // default_server`: while it exists, every HTTP-01 challenge lands on the
    // wrong vhost and Let's Encrypt issuance can never validate
    await world.host.apply([
      {
        path: '/etc/nginx/sites-enabled/default',
        content: 'server { listen 80 default_server; }',
        mode: '0644',
        owner: 'root',
        group: 'root',
      },
    ]);

    await installer(world, 'nginx').install();

    expect(world.host.contentAt('/etc/nginx/sites-enabled/default')).toBeUndefined();
  });

  it('should_render_a_session_authed_vhost_and_hold_the_rpc_include_dir', async () => {
    await installer(world, 'nginx').install();

    expect(world.packages.installed).toEqual(
      expect.arrayContaining(['nginx', 'php-fpm', 'ssl-cert']),
    );
    const vhost = world.host.contentAt('/etc/nginx/conf.d/kobox.conf') ?? '';
    expect(vhost).toContain('listen 8189 ssl');
    // Phase 6: no shared Basic Auth; the portal owns auth
    expect(vhost).not.toContain('auth_basic');
    expect(world.host.dirs.get('/etc/nginx/kobox.d')).toBe('0755');
    expect(world.systemd.log).toContain('enable-now nginx');
  });

  it('should_drop_a_leftover_htpasswd_from_an_earlier_phase', async () => {
    await world.host.apply([
      {
        path: '/etc/nginx/kobox.htpasswd',
        content: 'alice:$hash',
        mode: '0640',
        owner: 'root',
        group: 'www-data',
      },
    ]);

    await installer(world, 'nginx').install();

    expect(world.host.contentAt('/etc/nginx/kobox.htpasswd')).toBeUndefined();
  });

  it('should_roll_back_the_vhost_when_nginx_t_fails', async () => {
    world.checks.failNginx('unexpected token');

    await expect(installer(world, 'nginx').install()).rejects.toThrow(InstallGuardError);

    expect(world.host.contentAt('/etc/nginx/conf.d/kobox.conf')).toBeUndefined();
  });
});

describe('portal installer', () => {
  it('should_render_the_non_root_unit_and_enable_it', async () => {
    const outcome = await installer(world, 'portal').install();

    expect(outcome.state).toBe('installed');
    const unit = world.host.contentAt('/etc/systemd/system/kobox-portal.service') ?? '';
    expect(unit).toContain('User=kobox-portal');
    expect(unit).toContain('ExecStart=/usr/bin/node /opt/kobox/current/dist/interfaces/http/main.js');
    expect(world.systemd.log).toContain('daemon-reload');
    expect(world.systemd.log).toContain('enable-now kobox-portal');
  });

  it('should_give_the_portal_its_own_env_without_the_worker_secrets', async () => {
    await installer(world, 'portal').install();

    const env = world.host.fileAt('/etc/kobox/portal.env');
    // the config it needs, none of the secrets it never uses
    expect(env?.content).toContain('KOBOX_DB=/var/lib/kobox/kobox.db');
    expect(env?.content).not.toContain('the-webhook-secret');
    // readable by the portal identity only
    expect(env?.mode).toBe('0640');
    expect(env?.group).toBe('kobox-portal');
    expect(world.host.contentAt('/etc/systemd/system/kobox-portal.service')).toContain(
      'EnvironmentFile=-/etc/kobox/portal.env',
    );
  });

  it('should_disable_and_remove_the_unit_on_uninstall', async () => {
    await installer(world, 'portal').install();

    await installer(world, 'portal').uninstall();

    expect(world.systemd.log).toContain('disable-now kobox-portal');
    expect(world.host.contentAt('/etc/systemd/system/kobox-portal.service')).toBeUndefined();
    expect(world.host.contentAt('/etc/kobox/portal.env')).toBeUndefined();
  });
});

describe('vendored extras installers', () => {
  it('should_install_the_nfs_server_and_hold_the_exports_dir', async () => {
    const outcome = await installer(world, 'nfs').install();

    expect(outcome.state).toBe('installed');
    expect(world.packages.installed).toContain('nfs-kernel-server');
    expect(world.host.dirs.get('/etc/exports.d')).toBe('0755');
    expect(world.systemd.log).toContain('enable-now nfs-server');
  });

  it('should_pin_mountd_to_the_port_the_firewall_opens_and_restart_it_on_change', async () => {
    // NFS v3 asks rpcbind where mountd listens: on a random port the firewall
    // could not let a NAS reach it through the tunnel
    await installer(world, 'nfs').install();

    expect(world.host.contentAt('/etc/nfs.conf.d/kobox.conf')).toContain(
      `[mountd]\nport=${String(NFS_MOUNTD_PORT)}`,
    );
    expect(world.systemd.log).toContain('reload-or-restart nfs-mountd');
  });

  it('should_take_its_mountd_pin_away_on_uninstall', async () => {
    await installer(world, 'nfs').install();

    await installer(world, 'nfs').uninstall();

    expect(world.host.contentAt('/etc/nfs.conf.d/kobox.conf')).toBeUndefined();
  });

  it('should_render_the_samba_config_under_the_testparm_guard', async () => {
    const outcome = await installer(world, 'samba').install();

    expect(outcome.state).toBe('installed');
    expect(world.host.contentAt('/etc/samba/smb.conf')).toContain('[homes]');
    expect(world.systemd.log).toContain('enable-now smbd');
  });

  it('should_roll_back_the_samba_config_when_testparm_fails', async () => {
    world.checks.failSamba('Unknown parameter encountered');

    await expect(installer(world, 'samba').install()).rejects.toThrow(InstallGuardError);

    expect(world.host.contentAt('/etc/samba/smb.conf')).toBeUndefined();
  });

  it('should_bind_shellinabox_to_localhost', async () => {
    const outcome = await installer(world, 'shellinabox').install();

    expect(outcome.state).toBe('installed');
    expect(world.host.contentAt('/etc/default/shellinabox')).toContain('--localhost-only');
    expect(world.systemd.log).toContain('enable-now shellinabox');
  });
});

describe('bind installer', () => {
  it('should_ask_for_the_bind_tools_under_their_trixie_package_name', async () => {
    // trixie dropped the bind9utils transitional package: asking for it fails
    // the whole install
    await installer(world, 'bind').install();

    expect(world.packages.installed).toContain('bind9-utils');
  });

  it('should_restore_the_previous_stock_config_when_named_checkconf_fails', async () => {
    await world.host.apply([
      {
        path: '/etc/bind/named.conf.options',
        content: 'stock-debian-options',
        mode: '0644',
        owner: 'root',
        group: 'bind',
      },
    ]);
    world.checks.failBind('unknown option');

    await expect(installer(world, 'bind').install()).rejects.toThrow(InstallGuardError);

    expect(world.host.contentAt('/etc/bind/named.conf.options')).toBe('stock-debian-options');
  });

  it('should_forward_to_dnscrypt_only_when_dnscrypt_is_actually_installed', async () => {
    await installer(world, 'dnscrypt').install(); // dnscrypt-proxy available here
    await installer(world, 'bind').install();
    expect(world.host.contentAt('/etc/bind/named.conf.options')).toContain('port 52');
    // the servers push their own address as the resolver of every VPN client
    expect(world.host.contentAt('/etc/bind/named.conf.options')).toContain('10.0.0.1; 10.0.1.1; 10.0.2.1;');

    const debian12 = buildWorld();
    debian12.packages.markUnavailable('dnscrypt-proxy');
    await installer(debian12, 'dnscrypt').install(); // skipped
    await installer(debian12, 'bind').install();
    // forward-only to a dead port would break the box's DNS entirely
    expect(debian12.host.contentAt('/etc/bind/named.conf.options')).not.toContain('port 52');
  });

  it('should_seed_the_blacklist_zones_file_without_stealing_it_from_render_whitelist', async () => {
    await installer(world, 'bind').install();
    const seeded = world.host.contentAt('/etc/bind/kobox.zones.blacklists');
    expect(seeded).toBeDefined();

    await world.host.apply([
      {
        path: '/etc/bind/kobox.zones.blacklists',
        content: 'zone "tracker.example.org" { type master; };',
        mode: '0644',
        owner: 'root',
        group: 'bind',
      },
    ]);
    await installer(world, 'bind').install();

    expect(world.host.contentAt('/etc/bind/kobox.zones.blacklists')).toContain(
      'tracker.example.org',
    );
  });
});

describe('dnscrypt installer', () => {
  it('should_let_systemd_hold_the_privileged_port_and_hand_it_over', async () => {
    // trixie runs dnscrypt-proxy as _dnscrypt-proxy, which may not bind a port
    // below 1024, and its unit Requires= the socket anyway. Disabling the
    // socket to listen ourselves died with "bind: permission denied" on the
    // first production box: systemd binds 127.0.0.1:52 as root instead.
    await installer(world, 'dnscrypt').install();

    const dropIn = world.host.contentAt('/etc/systemd/system/dnscrypt-proxy.socket.d/90-kobox.conf');
    // the empty assignments clear Debian's 127.0.2.1:53 before adding ours
    expect(dropIn).toContain('ListenStream=\nListenDatagram=\n');
    expect(dropIn).toContain('ListenStream=127.0.0.1:52');
    expect(dropIn).toContain('ListenDatagram=127.0.0.1:52');
    // socket activation: dnscrypt-proxy must not open listeners of its own
    expect(world.host.contentAt('/etc/dnscrypt-proxy/dnscrypt-proxy.toml')).toContain(
      'listen_addresses = []',
    );
    expect(world.systemd.log).not.toContain('disable-now dnscrypt-proxy.socket');
    expect(world.systemd.log).toContain('enable-now dnscrypt-proxy.socket');
    expect(world.systemd.log).toContain('enable-now dnscrypt-proxy');
  });

  it('should_rebind_the_socket_only_when_its_address_changed', async () => {
    // a socket cannot be restarted under its running service: stop, rebind, start
    await installer(world, 'dnscrypt').install();
    const firstRun = world.systemd.log.length;

    await installer(world, 'dnscrypt').install();

    const first = world.systemd.log.slice(0, firstRun);
    const at = (entry: string): number => first.indexOf(entry);
    expect(at('stop dnscrypt-proxy')).toBeGreaterThanOrEqual(0);
    expect(at('stop dnscrypt-proxy')).toBeLessThan(at('reload-or-restart dnscrypt-proxy.socket'));
    expect(at('daemon-reload')).toBeLessThan(at('reload-or-restart dnscrypt-proxy.socket'));
    expect(at('reload-or-restart dnscrypt-proxy.socket')).toBeLessThan(
      at('enable-now dnscrypt-proxy'),
    );
    expect(world.systemd.log.slice(firstRun)).not.toContain('reload-or-restart dnscrypt-proxy.socket');
  });

  it('should_skip_honestly_where_debian_does_not_package_it', async () => {
    // bookworm dropped dnscrypt-proxy (not even in backports); trixie has it
    world.packages.markUnavailable('dnscrypt-proxy');

    const outcome = await installer(world, 'dnscrypt').install();

    expect(outcome).toMatchObject({ state: 'skipped' });
    expect(outcome.state === 'skipped' && outcome.reason).toContain('not packaged');
    expect(world.packages.installed).not.toContain('dnscrypt-proxy');
  });
});

describe('letsencrypt installer', () => {
  it('should_skip_with_guidance_when_no_public_fqdn_is_configured', async () => {
    const outcome = await installer(world, 'letsencrypt').install();

    expect(outcome).toMatchObject({ state: 'skipped' });
    expect(outcome.state === 'skipped' && outcome.reason).toContain('KOBOX_LE_DOMAIN');
    // snakeoil stays: no vhost rewrite happened
    expect(world.certbot.requests).toEqual([]);
  });

  it('should_obtain_the_cert_via_webroot_and_flip_the_vhost_to_the_live_chain', async () => {
    const w = buildWorld({ letsencrypt: { domain: 'box.example.org', email: 'ops@example.org' } });
    await installer(w, 'nginx').install(); // snakeoil first

    const outcome = await installer(w, 'letsencrypt').install();

    expect(outcome.state).toBe('installed');
    expect(w.packages.installed).toContain('certbot');
    expect(w.host.dirs.get('/var/www/acme')).toBe('0755');
    expect(w.certbot.requests).toEqual([
      { domain: 'box.example.org', email: 'ops@example.org', webroot: '/var/www/acme' },
    ]);
    const vhost = w.host.contentAt('/etc/nginx/conf.d/kobox.conf') ?? '';
    expect(vhost).toContain('ssl_certificate /etc/letsencrypt/live/box.example.org/fullchain.pem;');
    expect(vhost).not.toContain('snakeoil');
    expect(w.host.contentAt('/etc/letsencrypt/renewal-hooks/deploy/kobox-nginx')).toContain(
      'systemctl reload nginx',
    );
    expect(w.systemd.log).toContain('enable-now certbot.timer');
  });

  it('should_fail_the_component_and_keep_snakeoil_when_issuance_fails', async () => {
    const w = buildWorld({ letsencrypt: { domain: 'box.example.org', email: 'ops@example.org' } });
    await installer(w, 'nginx').install();
    w.certbot.failWith = 'challenge failed';

    await expect(installer(w, 'letsencrypt').install()).rejects.toThrow('challenge failed');

    expect(w.host.contentAt('/etc/nginx/conf.d/kobox.conf')).toContain('snakeoil');
  });

  it('should_pass_a_custom_acme_directory_through_to_certbot', async () => {
    const w = buildWorld({
      letsencrypt: {
        domain: 'box.example.org',
        email: 'ops@example.org',
        acmeUrl: 'https://acme.example.net:14000/dir',
      },
    });
    await installer(w, 'nginx').install();

    await installer(w, 'letsencrypt').install();

    expect(w.certbot.requests[0]?.acmeUrl).toBe('https://acme.example.net:14000/dir');
  });

  it('should_render_the_live_chain_directly_on_nginx_re_runs_once_issued', async () => {
    // anti-drift: a full re-install must not flap the vhost back to snakeoil
    const w = buildWorld({ letsencrypt: { domain: 'box.example.org', email: 'ops@example.org' } });
    await installer(w, 'nginx').install();
    await installer(w, 'letsencrypt').install();

    await installer(w, 'nginx').install();

    expect(w.host.contentAt('/etc/nginx/conf.d/kobox.conf')).not.toContain('snakeoil');
  });
});

describe('ipset installer', () => {
  it('should_install_the_tool_and_create_the_live_set', async () => {
    const outcome = await installer(world, 'ipset').install();

    expect(outcome.state).toBe('installed');
    expect(world.packages.installed).toContain('ipset');
    expect(world.ipset.ensured).toBe(1);
  });

  it('should_skip_honestly_when_the_kernel_lacks_ip_set', async () => {
    world.ipset.supported = false;

    const outcome = await installer(world, 'ipset').install();

    expect(outcome).toMatchObject({ state: 'skipped' });
    expect(outcome.state === 'skipped' && outcome.reason).toBe(
      'kernel lacks ip_set support (container?), rtorrent ipv4_filter enforcement continues; re-run kobox install on a host with the module',
    );
  });
});

describe('scheduler installer', () => {
  it('should_render_the_declarative_cron_file_and_activate_cron', async () => {
    const outcome = await installer(world, 'scheduler').install();

    expect(outcome.state).toBe('installed');
    expect(world.packages.installed).toContain('cron');
    const content = world.host.contentAt('/etc/cron.d/kobox');
    expect(content).toContain('*/5 * * * * root systemd-cat -t kobox-cron --stderr-priority=warning /usr/local/bin/kobox send-mails');
    expect(content).toContain('30 5 * * * root systemd-cat -t kobox-cron --stderr-priority=warning /usr/local/bin/kobox run-backup');
    expect(world.systemd.log).toContain('enable-now cron');
  });

  it('should_uninstall_by_removing_the_cron_file_only', async () => {
    await installer(world, 'scheduler').install();

    await installer(world, 'scheduler').uninstall();

    expect(world.host.contentAt('/etc/cron.d/kobox')).toBeUndefined();
    // cron itself stays: it is a stock Debian service, not ours
    expect(world.systemd.log).not.toContain('disable-now cron');
  });

  // one switch for everything that changes the box on its own
  it('should_leave_the_tuesday_window_out_when_automatic_updates_are_off', async () => {
    const off = buildWorld({ autoUpdates: 'off' });

    await installer(off, 'scheduler').install();

    const content = off.host.contentAt('/etc/cron.d/kobox') ?? '';
    expect(content).toContain('kobox run-backup');
    expect(content).not.toContain('weekly-maintenance');
    expect(content).not.toContain('announce-restart');
  });

  it('should_arm_the_check_that_runs_after_each_start', async () => {
    await installer(world, 'scheduler').install();

    expect(world.host.contentAt('/etc/systemd/system/kobox-boot-check.service')).toContain(
      'ExecStart=/usr/local/bin/kobox boot-check',
    );
    expect(world.systemd.log).toEqual(expect.arrayContaining(['daemon-reload', 'enable kobox-boot-check.timer']));
  });

  it('should_take_the_check_after_each_start_away_on_uninstall', async () => {
    await installer(world, 'scheduler').install();

    await installer(world, 'scheduler').uninstall();

    expect(world.systemd.log).toContain('disable kobox-boot-check.timer');
    expect(world.host.contentAt('/etc/systemd/system/kobox-boot-check.timer')).toBeUndefined();
    expect(world.host.contentAt('/etc/systemd/system/kobox-boot-check.service')).toBeUndefined();
  });
});

describe('apt-sources installer', () => {
  it('should_skip_unless_the_operator_opted_in', async () => {
    const outcome = await installer(world, 'apt-sources').install();
    expect(outcome).toMatchObject({ state: 'skipped' });
    expect(world.host.contentAt('/etc/apt/sources.list')).toBeUndefined();
  });

  it('should_render_and_refresh_when_opted_in', async () => {
    const opted = buildWorld({ manageAptSources: true });
    const outcome = await installer(opted, 'apt-sources').install();

    expect(outcome.state).toBe('installed');
    expect(opted.host.contentAt('/etc/apt/sources.list.d/debian.sources')).toContain(
      'trixie-security',
    );
    expect(opted.packages.refreshCount).toBe(1);
  });
});

describe('openvpn installer', () => {
  it('should_lay_down_address_books_the_servers_can_read_once_dropped_to_nobody', async () => {
    // OpenVPN refuses to start on a client-config-dir it cannot reach, and with
    // ccd-exclusive an unreadable one would refuse every client
    await installer(world, 'openvpn').install();

    for (const variant of ['tun-gw', 'tun', 'tap']) {
      expect(world.host.dirs.get(`/etc/openvpn/server/kobox-ccd-${variant}`)).toBe('0755');
    }
  });

  it('should_bootstrap_the_pki_render_servers_and_start_when_tun_exists', async () => {
    const outcome = await installer(world, 'openvpn').install();

    expect(outcome.state).toBe('installed');
    expect(world.pki.pkiEnsured).toBe(true);
    expect(world.host.contentAt('/etc/openvpn/server/kobox-tun-gw.conf')).toContain('dh none');
    for (const unit of [
      'openvpn-server@kobox-tun-gw',
      'openvpn-server@kobox-tun',
      'openvpn-server@kobox-tap',
    ]) {
      expect(world.systemd.log).toContain(`enable ${unit}`);
      expect(world.systemd.log).toContain(`start ${unit}`);
    }
  });

  it('should_not_start_tunnels_without_a_tun_device', async () => {
    const container = buildWorld({ facts: { hasTunDevice: false } });

    const outcome = await installer(container, 'openvpn').install();

    expect(outcome.state).toBe('installed');
    expect(container.systemd.log).toContain('enable openvpn-server@kobox-tun-gw');
    expect(container.systemd.log.filter((line) => line.startsWith('start '))).toEqual([]);
  });
});

describe('postfix installer', () => {
  it('should_preseed_debconf_then_pin_loopback_only_via_postconf', async () => {
    await installer(world, 'postfix').install();

    expect(world.host.preseeded.join('\n')).toContain('postfix/main_mailer_type');
    expect(world.host.postconfSettings.inet_interfaces).toBe('loopback-only');
    expect(world.systemd.log).toContain('enable-now postfix');
  });

  it('should_try_ipv4_first_and_apply_it_to_a_running_postfix', async () => {
    // a provider router can advertise an IPv6 default route to a box with no
    // global IPv6 address: every relayed mail on the first production box
    // waited 30 s on a timed-out IPv6 connect before falling back to IPv4
    await installer(world, 'postfix').install();

    expect(world.host.postconfSettings.smtp_address_preference).toBe('ipv4');
    // postconf edits main.cf only; a postfix already running keeps the old values
    expect(world.systemd.log).toContain('reload-or-restart postfix');
  });
});

describe('quota installer', () => {
  it('should_activate_quota_when_the_mount_already_has_usrquota', async () => {
    const withQuota = buildWorld({ quotaFs: '/home' });
    withQuota.host.setMountOptions('/home', ['rw', 'relatime', 'usrquota']);

    const outcome = await installer(withQuota, 'quota').install();

    expect(outcome.state).toBe('installed');
    expect(withQuota.host.quotaActivated).toEqual(['/home']);
  });

  it('should_install_tools_and_print_guidance_when_fstab_is_not_ready', async () => {
    const withQuota = buildWorld({ quotaFs: '/home' });
    withQuota.host.setMountOptions('/home', ['rw', 'relatime']);

    const outcome = await installer(withQuota, 'quota').install();

    expect(outcome.state).toBe('installed');
    expect(withQuota.host.quotaActivated).toEqual([]);
    expect(outcome.state === 'installed' && outcome.detail).toContain('usrquota');
  });
});

describe('rutorrent installer', () => {
  it('should_skip_with_guidance_when_no_release_pin_is_configured', async () => {
    const unpinned = buildWorld({ rutorrentPin: 'none' });

    const outcome = await installer(unpinned, 'rutorrent').install();

    expect(outcome).toMatchObject({ state: 'skipped' });
    expect(outcome.state === 'skipped' && outcome.reason).toBe(
      'no ruTorrent release pinned: add "rutorrent" to pins.json, then re-run kobox install',
    );
    expect(unpinned.host.fetched).toHaveLength(0);
  });

  // a release extracted over the last one kept whatever upstream had dropped;
  // the members' own settings are the one thing inside it KoBox must carry
  it('should_install_a_release_as_a_fresh_tree_keeping_the_members_settings', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.replacedTrees).toEqual([
      expect.objectContaining({ dir: '/var/www/rutorrent', keep: ['conf/users'] }),
    ]);
  });

  // ruTorrent's plugins have rTorrent or the web server run these: a missing
  // one shows as an error at every load and its plugin stays off
  it('should_install_what_its_plugins_run', async () => {
    const outcome = await installer(world, 'rutorrent').install();

    expect(outcome.state).toBe('installed');
    for (const pkg of ['mediainfo', 'ffmpeg', 'sox', 'python-is-python3', 'python3-cloudscraper', 'unrar']) {
      expect(world.packages.installed, pkg).toContain(pkg);
    }
  });

  // each member's ruTorrent reads its own config under conf/users: the worker
  // creating that folder with its 027 umask made it 0750, and no member could
  // reach their file
  it('should_let_every_member_traverse_to_their_own_config', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.dirs.get('/var/www/rutorrent/conf/users')).toBe('0755');
  });

  it('should_lay_down_the_ratio_groups_members_are_offered', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.contentAt('/usr/local/share/kobox/rutorrent-ratios.php')).toContain(
      'Privé : ratio 1 ou 3 jours',
    );
  });

  it('should_lay_down_the_default_theme_beside_rutorrents_own_settings', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.contentAt('/var/www/rutorrent/plugins/theme/conf.local.php')).toContain(
      'MaterialDesign',
    );
  });

  it('should_lay_down_the_port_checkers_the_blocklist_lets_through', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.contentAt('/var/www/rutorrent/plugins/check_port/conf.local.php')).toContain(
      '$useWebsiteIPv4 = "portchecker";',
    );
  });

  it('should_lay_down_the_answer_the_disk_meter_gets_its_quota_from', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.contentAt('/usr/local/share/kobox/rutorrent-quota.php')).toContain('kobox-quota.json');
  });

  it('should_say_where_unrar_comes_from_rather_than_fail_without_it', async () => {
    // only non-free has the unrar that opens RAR5; a box whose sources KoBox
    // does not manage may not list it
    world.packages.markUnavailable('unrar');

    const outcome = await installer(world, 'rutorrent').install();

    expect(outcome.state).toBe('installed');
    expect(world.packages.installed).not.toContain('unrar');
    expect(outcome.state === 'installed' && outcome.detail).toContain('non-free');
  });

  it('should_start_php_now_rather_than_leaving_it_for_the_next_reboot', async () => {
    // ruTorrent is a PHP application. Enabling the unit without starting it
    // leaves it working only after the box is rebooted — seen on a real
    // install, where /ru/ answered 403 until php-fpm was started by hand.
    await installer(world, 'rutorrent').install();

    expect(world.systemd.log).toContain('enable-now php8.4-fpm');
  });

  it.each([
    ['an em dash', '// KoBox-managed \u2014 DO NOT EDIT (rendered declaratively).'],
    ['a comma', '// KoBox-managed, DO NOT EDIT (rendered declaratively).'],
  ])(
    'should_restore_rutorrents_own_config_where_kobox_once_overwrote_it_with_%s_in_its_header',
    async (_wording, header) => {
      // earlier versions replaced config.php with a few lines of their own, and
      // the throttle plugin died on a default that file no longer held
      await installer(world, 'rutorrent').install();
      await world.host.ensureFile({
        path: '/var/www/rutorrent/conf/config.php',
        content: `<?php\n${header}\n$scgi_port = 5000;\n`,
        mode: '0640',
        owner: 'root',
        group: 'www-data',
      });

      await installer(world, 'rutorrent').install();

      // fetched and installed again, though the pinned release did not change
      expect(world.host.fetched).toHaveLength(2);
      expect(world.host.replacedTrees).toHaveLength(2);
    },
  );

  it('should_fetch_verify_extract_once_and_render_the_global_config', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.fetched).toEqual([
      ['https://releases.example.net/rutorrent-4.3.9.tar.gz', 'a'.repeat(64)],
    ]);
    expect(world.host.replacedTrees).toHaveLength(1);
    // ruTorrent's own config.php holds every default its plugins read
    // ($throttleMaxSpeed, $do_diagnostic...): KoBox writes only its overrides,
    // in the file that config.php loads last
    expect(world.host.contentAt('/var/www/rutorrent/conf/config.local.php')).toContain('$profileMask');
    expect(world.host.contentAt('/var/www/rutorrent/conf/config.php')).toBeUndefined();
    expect(world.host.contentAt('/var/www/rutorrent/conf/plugins.ini')).toContain('[dump]');

    await installer(world, 'rutorrent').install();

    expect(world.host.fetched).toHaveLength(1); // marker matched, no re-download
  });

  it('should_give_php_a_private_profile_directory_outside_the_web_root', async () => {
    // php-fpm (www-data) writes every member's settings there, and each member's
    // own rTorrent must reach their folder too: ruTorrent asks it to run its
    // external checks and leave the answer in that folder. Members traverse,
    // they do not list; each member's folder is theirs alone (RenderRutorrentUsers).
    await installer(world, 'rutorrent').install();

    for (const dir of ['/var/lib/rutorrent', '/var/lib/rutorrent/users']) {
      expect(world.host.dirs.get(dir), dir).toBe('0710');
      expect(world.host.chowned).toContainEqual({ path: dir, owner: 'www-data', group: 'kobox-users' });
    }
  });
});

describe('nanomon installer', () => {
  it('should_skip_with_guidance_when_no_release_pin_is_configured', async () => {
    const unpinned = buildWorld({ nanomonPin: 'none' });

    const outcome = await installer(unpinned, 'nanomon').install();

    expect(outcome).toMatchObject({ state: 'skipped' });
    expect(outcome.state === 'skipped' && outcome.reason).toBe(
      'no NanoMon release pinned: add "nanomon" to pins.json, then re-run kobox install',
    );
    expect(unpinned.host.fetched).toHaveLength(0);
  });

  it('should_fetch_the_binary_create_the_account_and_enable_the_unit', async () => {
    const outcome = await installer(world, 'nanomon').install();

    expect(outcome.state).toBe('installed');
    expect(world.host.fetched).toEqual([
      ['https://releases.example.net/nanomon-x86_64', 'b'.repeat(64)],
    ]);
    expect(world.host.serviceAccounts.has('nanomon')).toBe(true);
    expect(world.host.contentAt('/etc/systemd/system/kobox-nanomon.service')).toContain(
      'User=nanomon',
    );
    expect(world.systemd.log).toContain('enable-now kobox-nanomon');

    await installer(world, 'nanomon').install();

    expect(world.host.fetched).toHaveLength(1); // marker matched, no re-download
  });

  it('should_remove_the_unit_and_binary_on_uninstall', async () => {
    await installer(world, 'nanomon').install();

    await installer(world, 'nanomon').uninstall();

    expect(world.systemd.log).toContain('disable-now kobox-nanomon');
    expect(world.host.contentAt('/usr/local/bin/nanomon')).toBeUndefined();
  });
});

describe('speedtest installer', () => {
  it('should_skip_when_no_binary_is_pinned', async () => {
    const unpinned = buildWorld({ speedtestPin: 'none' });

    const outcome = await installer(unpinned, 'speedtest').install();

    expect(outcome).toMatchObject({ state: 'skipped' });
    expect(outcome.state === 'skipped' && outcome.reason).toBe(
      'no speedtest binary pinned: add "speedtest" to pins.json, then re-run kobox install',
    );
  });

  it('should_vendor_the_verified_binary_and_remember_its_sum', async () => {
    const outcome = await installer(world, 'speedtest').install();

    expect(outcome.state).toBe('installed');
    // the tarball is fetched then installed as a fresh dir of its own
    expect(world.host.replacedTrees.map(({ archive, dir }) => [archive, dir])).toContainEqual([
      '/var/tmp/kobox/librespeed-cli.tar.gz',
      '/usr/local/lib/kobox-speedtest',
    ]);
    expect(world.host.contentAt('/etc/kobox/speedtest.sha256')).toContain('c'.repeat(64));
  });

  it('should_not_refetch_when_the_pinned_sum_already_matches', async () => {
    await installer(world, 'speedtest').install();
    const fetchedOnce = world.host.fetched.length;

    await installer(world, 'speedtest').install();

    expect(world.host.fetched).toHaveLength(fetchedOnce);
  });

  it('should_remove_the_binary_on_uninstall', async () => {
    await installer(world, 'speedtest').install();

    await installer(world, 'speedtest').uninstall();

    expect(world.host.contentAt('/usr/local/lib/kobox-speedtest/librespeed-cli')).toBeUndefined();
  });
});

describe('fail2ban installer', () => {
  it('should_install_and_enable_the_service', async () => {
    await installer(world, 'fail2ban').install();

    expect(world.packages.installed).toContain('fail2ban');
    expect(world.systemd.log).toContain('enable-now fail2ban');
  });
});

describe('nextcloud installer', () => {
  it('should_skip_honestly_when_no_release_is_pinned', async () => {
    const outcome = await installer(world, 'nextcloud').install();

    expect(outcome.state).toBe('skipped');
    if (outcome.state === 'skipped') {
      expect(outcome.reason).toContain('"nextcloud" to pins.json');
    }
  });

  it('should_skip_rather_than_install_with_an_admin_password_nobody_chose', async () => {
    // an installed Nextcloud whose admin password KoBox invented would be a
    // door nobody knows the key to, on a box exposed to the web
    const pinned = buildWorld({ nextcloud: { url: 'https://example.net/nc.tar.gz', sha256: 'd'.repeat(64) } });

    const outcome = await installer(pinned, 'nextcloud').install();

    expect(outcome.state).toBe('skipped');
    if (outcome.state === 'skipped') {
      expect(outcome.reason).toContain('KOBOX_NEXTCLOUD_ADMIN_PASSWORD');
    }
  });

  // a member signed in to the portal opens Nextcloud already signed in
  it('should_let_nextcloud_open_the_session_of_the_member_signed_in_to_the_portal', async () => {
    const pinned = buildWorld({
      nextcloud: {
        url: 'https://example.net/nc.tar.bz2',
        sha256: 'd'.repeat(64),
        adminPassword: 'chosen-by-the-operator',
        sso: { url: 'https://example.net/user_saml.tar.gz', sha256: 'e'.repeat(64) },
      },
    });

    const outcome = await installer(pinned, 'nextcloud').install();

    expect(outcome.state).toBe('installed');
    expect(pinned.host.fetched).toContainEqual(['https://example.net/user_saml.tar.gz', 'e'.repeat(64)]);
    // a fresh tree too: the 8.4 to 8.6 upgrade extracted over itself left a file behind
    expect(pinned.host.replacedTrees).toContainEqual(
      expect.objectContaining({ dir: '/var/www/nextcloud/apps/user_saml', keep: [] }),
    );
    expect(pinned.nextcloud.enabledApps).toContain('user_saml');
    // the name nginx alone sets, from the portal session
    expect(pinned.nextcloud.portalSignIn).toBe('KOBOX_PORTAL_USER');
  });

  it('should_fetch_the_sso_app_once_per_pinned_release', async () => {
    const pinned = buildWorld({
      nextcloud: {
        url: 'https://example.net/nc.tar.bz2',
        sha256: 'd'.repeat(64),
        adminPassword: 'chosen-by-the-operator',
        sso: { url: 'https://example.net/user_saml.tar.gz', sha256: 'e'.repeat(64) },
      },
    });
    await installer(pinned, 'nextcloud').install();

    await installer(pinned, 'nextcloud').install();

    const ssoFetches = pinned.host.fetched.filter(([url]) => url.endsWith('user_saml.tar.gz'));
    expect(ssoFetches).toHaveLength(1);
  });

  it('should_say_how_to_get_the_portal_sign_in_rather_than_skip_nextcloud', async () => {
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.bz2', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });

    const outcome = await installer(pinned, 'nextcloud').install();

    expect(outcome.state).toBe('installed');
    expect(outcome.state === 'installed' && outcome.detail).toContain('"nextcloudSso"');
    expect(pinned.nextcloud.enabledApps).not.toContain('user_saml');
  });

  // what Nextcloud's admin page listed as wrong with the box, set by KoBox
  // rather than by hand on one server
  it('should_give_nextcloud_the_php_and_settings_its_admin_page_asks_for', async () => {
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.bz2', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });

    await installer(pinned, 'nextcloud').install();

    expect(pinned.packages.installed).toEqual(expect.arrayContaining(['php-apcu', 'php-imagick']));
    expect(pinned.host.contentAt('/etc/php/8.4/fpm/conf.d/90-kobox.ini')).toContain('memory_limit = 512M');
    expect(pinned.host.contentAt('/etc/php/8.4/fpm/pool.d/zz-kobox.conf')).toContain('clear_env = no');
    // occ runs on the command line: APCu has to be on there too, or every occ
    // call fails once Nextcloud is told to cache with it
    expect(pinned.host.contentAt('/etc/php/8.4/cli/conf.d/90-kobox.ini')).toContain('apc.enable_cli = 1');
    expect(pinned.nextcloud.systemValues.get('memcache.local')).toBe('\\OC\\Memcache\\APCu');
    expect(pinned.nextcloud.systemValues.get('default_phone_region')).toBe('FR');
    // a new account starts with its torrent folders and nothing else: no
    // sample photos, manual or document templates to delete by hand
    expect(pinned.nextcloud.systemValues.get('skeletondirectory')).toBe('');
    expect(pinned.nextcloud.systemValues.get('templatedirectory')).toBe('');
    expect(pinned.nextcloud.disabledApps).toContain('app_api');
  });

  // 35.0.2 to 35.0.4 by hand: extracted over the old tree, Nextcloud stopped on
  // a migration the new release no longer ships, and nothing ran occ upgrade
  it('should_move_an_installed_nextcloud_to_a_new_release_inside_a_maintenance_window', async () => {
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.bz2', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });
    await installer(pinned, 'nextcloud').install();
    await pinned.host.apply([
      { path: '/var/lib/kobox/nextcloud.release-sha256', content: `${'c'.repeat(64)}\n`, mode: '0644', owner: 'root', group: 'root' },
    ]);
    pinned.journal.length = 0;

    await installer(pinned, 'nextcloud').install();

    expect(pinned.journal).toEqual([
      'copy /var/lib/nextcloud/data/owncloud.db /var/backups/kobox/nextcloud-before-upgrade.db',
      'nextcloud maintenance on',
      'replace /var/www/nextcloud keeping config/config.php,apps/user_saml',
      'nextcloud upgrade',
      'nextcloud maintenance off',
    ]);
  });

  it('should_leave_the_previous_release_serving_when_its_upgrade_fails', async () => {
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.bz2', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });
    await installer(pinned, 'nextcloud').install();
    await pinned.host.apply([
      { path: '/var/lib/kobox/nextcloud.release-sha256', content: `${'c'.repeat(64)}\n`, mode: '0644', owner: 'root', group: 'root' },
    ]);
    pinned.nextcloud.failUpgrade = true;
    pinned.journal.length = 0;

    await expect(installer(pinned, 'nextcloud').install()).rejects.toThrow('occ upgrade failed');

    // a failed upgrade may have migrated half the database: the copy taken
    // before it goes back with the previous tree
    expect(pinned.journal.slice(-4)).toEqual([
      'nextcloud upgrade',
      'copy /var/backups/kobox/nextcloud-before-upgrade.db /var/lib/nextcloud/data/owncloud.db',
      'restore /var/www/nextcloud',
      'nextcloud maintenance off',
    ]);
    // the release that failed is not recorded: the next run tries it again
    expect(pinned.host.contentAt('/var/lib/kobox/nextcloud.release-sha256')).toBe(`${'c'.repeat(64)}\n`);
  });

  // Nextcloud checks its tree file by file: a marker of ours inside it made
  // the integrity check fail on the admin page
  it('should_keep_its_release_marker_out_of_nextclouds_tree', async () => {
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.bz2', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });
    // a box installed before: the marker sits in the tree, the release with it
    await pinned.host.apply([
      { path: '/var/www/nextcloud/.kobox-artifact-sha256', content: `${'d'.repeat(64)}\n`, mode: '0644', owner: 'root', group: 'root' },
    ]);

    await installer(pinned, 'nextcloud').install();

    expect(pinned.host.contentAt('/var/www/nextcloud/.kobox-artifact-sha256')).toBeUndefined();
    expect(pinned.host.contentAt('/var/lib/kobox/nextcloud.release-sha256')).toBe(`${'d'.repeat(64)}\n`);
    // the release it records is already there: no download to move a marker
    expect(pinned.host.fetched.map(([url]) => url)).not.toContain('https://example.net/nc.tar.bz2');
  });

  it('should_install_the_decompressor_its_own_release_needs', async () => {
    // Nextcloud ships .tar.bz2 and a minimal Debian has no bzip2, so without
    // this the extraction fails on a fresh box with "bzip2: not found". Nothing
    // else KoBox vendors needs it, which is how it went unnoticed.
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.bz2', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });

    await installer(pinned, 'nextcloud').install();

    expect(pinned.packages.installed).toContain('bzip2');
  });

  it('should_give_the_code_and_the_data_to_the_web_server_user', async () => {
    // occ and php-fpm both run as www-data: a tree it cannot write is an
    // install that fails at its first upgrade or upload
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.gz', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });

    await installer(pinned, 'nextcloud').install();

    for (const path of ['/var/www/nextcloud', '/var/lib/nextcloud/data']) {
      expect(pinned.host.chowned).toContainEqual({ path, owner: 'www-data', group: 'www-data' });
    }
  });

  it('should_keep_the_data_directory_out_of_the_web_root', async () => {
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.gz', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
    });

    const outcome = await installer(pinned, 'nextcloud').install();

    expect(outcome.state).toBe('installed');
    // served by alias from /var/www/nextcloud; the data lives elsewhere so no
    // location block can ever hand a member's files to the open web
    expect(pinned.host.dirs.get('/var/lib/nextcloud/data')).toBe('0750');
    expect(pinned.nextcloud.enabledApps).toContain('files_external');
  });

  it('should_answer_on_the_public_name_the_portal_is_served_on', async () => {
    // On the first production box Nextcloud trusted localhost only: every
    // request through the portal's name failed with "Trusted domain error"
    const pinned = buildWorld({
      nextcloud: { url: 'https://example.net/nc.tar.gz', sha256: 'd'.repeat(64), adminPassword: 'chosen-by-the-operator' },
      letsencrypt: { domain: 'box.example.org', email: 'ops@example.org' },
    });

    await installer(pinned, 'nextcloud').install();

    expect(pinned.nextcloud.servedAt).toEqual({ host: 'box.example.org', port: 8189 });
  });
});

describe('installer catalog', () => {
  it('should_build_one_installer_per_catalog_component_under_its_own_name', () => {
    expect([...world.installers.keys()].sort()).toEqual([
      'apt-sources', 'bind', 'dnscrypt', 'fail2ban', 'ipset', 'kobox-core',
      'letsencrypt', 'nanomon', 'nextcloud', 'nfs', 'nginx', 'openvpn', 'portal', 'postfix',
      'quota', 'rtorrent', 'rutorrent', 'samba', 'scheduler', 'shellinabox', 'speedtest',
      'sshd', 'tweaks', 'unattended-upgrades',
    ]);
  });
});

describe('the config check guard', () => {
  it('should_name_the_component_and_the_checker_complaint_when_it_rolls_back', async () => {
    world.checks.failSshd('Bad configuration option: Foo');

    const failure = installer(world, 'sshd').install();

    await expect(failure).rejects.toThrow('sshd: config check failed, changes rolled back');
    await expect(failure).rejects.toThrow(
      /^sshd: config check failed, changes rolled back: Bad configuration option: Foo$/,
    );
    await expect(failure).rejects.toHaveProperty('name', 'InstallGuardError');
  });

  it('should_put_the_previous_file_back_when_the_checker_itself_dies', async () => {
    const previous = {
      path: '/etc/ssh/sshd_config.d/90-kobox.conf',
      content: 'Port 2222\n',
      mode: '0644',
      owner: 'root',
      group: 'root',
    };
    await world.host.apply([previous]);
    world.checks.throwSshd(new Error('sshd binary vanished'));

    await expect(installer(world, 'sshd').install()).rejects.toThrow('sshd binary vanished');

    expect(world.host.contentAt('/etc/ssh/sshd_config.d/90-kobox.conf')).toBe('Port 2222\n');
  });
});

describe('kobox-core installer: the command and the units', () => {
  it('should_install_the_kobox_command_running_the_cli_through_the_current_link', async () => {
    await installer(world, 'kobox-core').install();

    const command = world.host.fileAt('/usr/local/bin/kobox');
    expect(command?.content).toContain(
      'exec /usr/bin/node /opt/kobox/current/dist/interfaces/cli/main.js "$@"',
    );
    expect(command?.mode).toBe('0755');
  });

  it('should_lay_down_the_firewall_boot_unit_and_enable_the_worker_after_reloading_systemd', async () => {
    await installer(world, 'kobox-core').install();

    expect(world.host.contentAt('/etc/systemd/system/kobox-firewall.service')).toBeDefined();
    expect(world.systemd.log).toEqual([
      'daemon-reload',
      'enable-now kobox-worker',
      'enable kobox-firewall',
    ]);
  });

  it('should_stop_both_units_and_forget_them_on_uninstall', async () => {
    await installer(world, 'kobox-core').install();
    world.systemd.log.length = 0;

    await installer(world, 'kobox-core').uninstall();

    expect(world.systemd.log).toEqual([
      'disable-now kobox-worker',
      'disable-now kobox-firewall',
      'daemon-reload',
    ]);
    expect(world.host.contentAt('/etc/systemd/system/kobox-firewall.service')).toBeUndefined();
    // the spool holds data too
    expect(world.host.dirs.has('/var/spool/kobox/events')).toBe(true);
  });
});

describe('apt-sources installer: opting in', () => {
  it('should_say_how_to_opt_in_and_leave_the_package_index_alone_when_skipping', async () => {
    const outcome = await installer(world, 'apt-sources').install();

    expect(outcome.state === 'skipped' && outcome.reason).toContain('--manage-apt-sources');
    expect(world.packages.refreshCount).toBe(0);
  });

  it('should_leave_the_sources_in_place_on_uninstall', async () => {
    const opted = buildWorld({ manageAptSources: true });
    await installer(opted, 'apt-sources').install();

    await installer(opted, 'apt-sources').uninstall();

    expect(opted.host.contentAt('/etc/apt/sources.list.d/debian.sources')).toBeDefined();
  });
});

describe('sshd installer: outcome and uninstall', () => {
  it('should_report_the_installed_openssh_version', async () => {
    const outcome = await installer(world, 'sshd').install();

    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
  });

  it('should_remove_the_dropin_and_reload_ssh_on_uninstall', async () => {
    await installer(world, 'sshd').install();
    world.systemd.log.length = 0;

    await installer(world, 'sshd').uninstall();

    expect(world.host.contentAt('/etc/ssh/sshd_config.d/90-kobox.conf')).toBeUndefined();
    expect(world.systemd.log).toEqual(['reload-or-restart ssh']);
  });
});

describe('tweaks installer', () => {
  it('should_render_the_sysctl_dropin_and_apply_it', async () => {
    const outcome = await installer(world, 'tweaks').install();

    expect(outcome).toEqual({ state: 'installed' });
    expect(world.host.contentAt('/etc/sysctl.d/90-kobox.conf')).toBeDefined();
    expect(world.host.sysctlApplies).toBe(1);
  });

  it('should_remove_the_dropin_and_apply_sysctl_again_on_uninstall', async () => {
    await installer(world, 'tweaks').install();

    await installer(world, 'tweaks').uninstall();

    expect(world.host.contentAt('/etc/sysctl.d/90-kobox.conf')).toBeUndefined();
    expect(world.host.sysctlApplies).toBe(2);
  });

  it('should_take_the_members_port_reservation_away_with_the_other_kernel_settings', async () => {
    await installer(world, 'tweaks').install();
    await world.host.apply([renderMemberPortReservation([])]);

    await installer(world, 'tweaks').uninstall();

    expect(world.host.contentAt(MEMBER_PORT_RESERVATION_PATH)).toBeUndefined();
  });
});

describe('quota installer: guidance', () => {
  it('should_install_the_tools_and_say_which_setting_activates_enforcement_when_no_fs_is_set', async () => {
    const outcome = await installer(world, 'quota').install();

    expect(world.packages.installed).toContain('quota');
    expect(outcome).toEqual({
      state: 'installed',
      detail: 'tools installed; set KOBOX_QUOTA_FS to activate enforcement',
    });
    expect(world.host.quotaActivated).toEqual([]);
  });

  it('should_name_the_filesystem_to_remount_when_fstab_is_not_ready', async () => {
    const withQuota = buildWorld({ quotaFs: '/srv' });
    withQuota.host.setMountOptions('/srv', ['rw']);

    const outcome = await installer(withQuota, 'quota').install();

    expect(outcome.state === 'installed' && outcome.detail).toBe(
      'tools installed; add usrquota to the /srv mount options in /etc/fstab, remount, then re-run kobox install',
    );
  });

  it('should_say_quotas_are_active_on_the_filesystem_once_activated', async () => {
    const withQuota = buildWorld({ quotaFs: '/srv' });
    withQuota.host.setMountOptions('/srv', ['rw', 'usrquota']);

    const outcome = await installer(withQuota, 'quota').install();

    expect(outcome.state === 'installed' && outcome.detail).toBe('hard quotas active on /srv');
  });
});

describe('nginx installer: reloads and uninstall', () => {
  it('should_reload_nginx_on_a_changed_vhost_and_report_its_version', async () => {
    const outcome = await installer(world, 'nginx').install();

    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
    expect(world.systemd.log).toEqual(['enable-now nginx', 'reload-or-restart nginx']);
  });

  it('should_not_reload_nginx_when_the_vhost_did_not_change', async () => {
    await installer(world, 'nginx').install();
    world.systemd.log.length = 0;

    await installer(world, 'nginx').install();

    expect(world.systemd.log).toEqual(['enable-now nginx']);
  });

  it('should_stay_on_snakeoil_while_a_configured_domain_has_no_certificate_yet', async () => {
    const w = buildWorld({ letsencrypt: { domain: 'box.example.org', email: 'ops@example.org' } });

    await installer(w, 'nginx').install();

    expect(w.host.contentAt('/etc/nginx/conf.d/kobox.conf')).toContain('snakeoil');
  });

  it('should_drop_the_vhost_and_reload_a_running_nginx_on_uninstall', async () => {
    await installer(world, 'nginx').install();
    world.systemd.log.length = 0;

    await installer(world, 'nginx').uninstall();

    expect(world.host.contentAt('/etc/nginx/conf.d/kobox.conf')).toBeUndefined();
    expect(world.systemd.log).toEqual(['reload-or-restart nginx']);
  });

  it('should_not_start_a_stopped_nginx_on_uninstall', async () => {
    await installer(world, 'nginx').uninstall();

    expect(world.systemd.log).toEqual([]);
  });
});

describe('rtorrent installer', () => {
  it('should_install_rtorrent_with_the_tools_that_carry_downloads_home', async () => {
    const unpinned = buildWorld({ rtorrentPin: 'none' });

    const outcome = await installer(unpinned, 'rtorrent').install();

    expect(unpinned.packages.installed).toEqual(['rtorrent', 'rsync', 'sshpass']);
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
  });

  // members run the pinned build; Debian's stays installed, so a release
  // rolled back to the old config still has a binary that reads it
  it('should_vendor_the_pinned_build_in_a_directory_of_its_own', async () => {
    const outcome = await installer(world, 'rtorrent').install();

    expect(world.host.replacedTrees.map(({ archive, dir }) => [archive, dir])).toEqual([
      ['/var/tmp/kobox/rtorrent.tar.gz', `/usr/local/lib/kobox-rtorrent/${'f'.repeat(64)}`],
    ]);
    expect(world.packages.installed).toContain('rtorrent');
    expect(outcome).toEqual({ state: 'installed', version: 'ffffffffffff' });
  });

  it('should_not_refetch_a_build_already_in_place', async () => {
    await installer(world, 'rtorrent').install();
    const fetchedOnce = world.host.fetched.length;

    await installer(world, 'rtorrent').install();

    expect(world.host.fetched).toHaveLength(fetchedOnce);
  });

  it('should_install_debian_s_rtorrent_alone_when_none_is_pinned', async () => {
    const unpinned = buildWorld({ rtorrentPin: 'none' });

    const outcome = await installer(unpinned, 'rtorrent').install();

    expect(unpinned.host.replacedTrees).toEqual([]);
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
  });

  it('should_leave_the_package_on_uninstall', async () => {
    await installer(world, 'rtorrent').install();

    await installer(world, 'rtorrent').uninstall();

    expect(world.packages.installed).toContain('rtorrent');
  });
});

describe('rutorrent installer: the vendored release', () => {
  it('should_install_php_and_unzip_and_report_no_note_when_unrar_is_available', async () => {
    const outcome = await installer(world, 'rutorrent').install();

    expect(world.packages.installed).toEqual(expect.arrayContaining(['php-fpm', 'php-cli', 'unzip']));
    expect(outcome).toEqual({ state: 'installed' });
  });

  it('should_unpack_the_verified_archive_into_the_web_tree_and_record_its_sum', async () => {
    await installer(world, 'rutorrent').install();

    expect(world.host.contentAt('/var/tmp/kobox/rutorrent.tar.gz')).toBe(
      'ARTIFACT:https://releases.example.net/rutorrent-4.3.9.tar.gz',
    );
    expect(world.host.dirs.get('/var/www/rutorrent')).toBe('0755');
    expect(world.host.replacedTrees.map(({ archive, dir }) => [archive, dir])).toEqual([
      ['/var/tmp/kobox/rutorrent.tar.gz', '/var/www/rutorrent'],
    ]);
    expect(world.host.fileAt('/var/www/rutorrent/.kobox-artifact-sha256')).toEqual({
      path: '/var/www/rutorrent/.kobox-artifact-sha256',
      content: `${'a'.repeat(64)}\n`,
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
  });

  it('should_fetch_again_when_the_recorded_release_is_another_one', async () => {
    await world.host.apply([
      {
        path: '/var/www/rutorrent/.kobox-artifact-sha256',
        content: `${'f'.repeat(64)}\n`,
        mode: '0644',
        owner: 'root',
        group: 'root',
      },
    ]);

    await installer(world, 'rutorrent').install();

    expect(world.host.fetched).toHaveLength(1);
  });

  it('should_keep_a_config_php_that_kobox_never_overwrote', async () => {
    await installer(world, 'rutorrent').install();
    await world.host.ensureFile({
      path: '/var/www/rutorrent/conf/config.php',
      content: '<?php\n$scgi_port = 5000;\n',
      mode: '0644',
      owner: 'root',
      group: 'root',
    });

    await installer(world, 'rutorrent').install();

    expect(world.host.fetched).toHaveLength(1);
  });
});

describe('nextcloud installer: the release and its site', () => {
  const pins = {
    url: 'https://example.net/nc.tar.bz2',
    sha256: 'd'.repeat(64),
    adminPassword: 'chosen-by-the-operator',
  };

  it('should_install_nextcloud_once_with_the_admin_password_the_operator_chose', async () => {
    const pinned = buildWorld({ nextcloud: pins });

    await installer(pinned, 'nextcloud').install();
    await installer(pinned, 'nextcloud').install();

    expect(pinned.nextcloud.installedWith).toEqual([
      { adminUser: 'kobox-admin', adminPassword: 'chosen-by-the-operator' },
    ]);
  });

  it('should_unpack_the_verified_release_into_its_tree_and_record_it_outside', async () => {
    const pinned = buildWorld({ nextcloud: pins });

    await installer(pinned, 'nextcloud').install();

    expect(pinned.host.fetched).toContainEqual(['https://example.net/nc.tar.bz2', 'd'.repeat(64)]);
    expect(pinned.host.contentAt('/var/tmp/kobox/nextcloud.tar.bz2')).toBe(
      'ARTIFACT:https://example.net/nc.tar.bz2',
    );
    expect(pinned.host.dirs.get('/var/www/nextcloud')).toBe('0755');
    expect(pinned.host.replacedTrees.map(({ archive, dir }) => [archive, dir])).toContainEqual([
      '/var/tmp/kobox/nextcloud.tar.bz2',
      '/var/www/nextcloud',
    ]);
    expect(pinned.host.fileAt('/var/lib/kobox/nextcloud.release-sha256')).toEqual({
      path: '/var/lib/kobox/nextcloud.release-sha256',
      content: `${'d'.repeat(64)}\n`,
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
  });

  it('should_not_fetch_a_release_already_recorded', async () => {
    const pinned = buildWorld({ nextcloud: pins });
    await installer(pinned, 'nextcloud').install();

    await installer(pinned, 'nextcloud').install();

    expect(pinned.host.fetched.filter(([url]) => url === pins.url)).toHaveLength(1);
  });

  it('should_move_the_old_in_tree_marker_out_with_root_ownership', async () => {
    const pinned = buildWorld({ nextcloud: pins });
    await pinned.host.apply([
      { path: '/var/www/nextcloud/.kobox-artifact-sha256', content: 'old-sum\n', mode: '0600', owner: 'www-data', group: 'www-data' },
    ]);

    await installer(pinned, 'nextcloud').install();

    // the moved marker records another release: this one is fetched and recorded
    expect(pinned.host.fetched.map(([url]) => url)).toContain(pins.url);
    expect(pinned.host.fileAt('/var/lib/kobox/nextcloud.release-sha256')).toEqual(
      expect.objectContaining({ mode: '0644', owner: 'root', group: 'root' }),
    );
  });

  it('should_install_the_php_modules_and_archive_tools_nextcloud_runs_on', async () => {
    const pinned = buildWorld({ nextcloud: pins });

    await installer(pinned, 'nextcloud').install();

    expect(pinned.packages.installed).toEqual([
      'bzip2', 'php-fpm', 'php-cli', 'php-sqlite3', 'php-gd', 'php-curl', 'php-mbstring',
      'php-xml', 'php-zip', 'php-intl', 'php-bcmath', 'php-gmp', 'php-apcu', 'php-imagick',
      'unzip',
    ]);
  });

  it('should_restart_php_when_its_settings_change_and_only_then', async () => {
    const pinned = buildWorld({ nextcloud: pins });

    await installer(pinned, 'nextcloud').install();
    expect(pinned.systemd.log).toContain('reload-or-restart php8.4-fpm');
    pinned.systemd.log.length = 0;
    await installer(pinned, 'nextcloud').install();

    expect(pinned.systemd.log).not.toContain('reload-or-restart php8.4-fpm');
    expect(pinned.systemd.log).toContain('enable-now php8.4-fpm');
  });

  it('should_lay_down_its_site_and_reload_nginx', async () => {
    const pinned = buildWorld({ nextcloud: pins });

    await installer(pinned, 'nextcloud').install();

    expect(pinned.host.contentAt('/etc/nginx/kobox.d/nextcloud.conf')).toBeDefined();
    expect(pinned.systemd.log.at(-1)).toBe('reload-or-restart nginx');
  });

  it('should_answer_on_the_machine_name_when_no_public_name_is_configured', async () => {
    const pinned = buildWorld({ nextcloud: pins });

    await installer(pinned, 'nextcloud').install();

    expect(pinned.nextcloud.servedAt).toEqual({ host: 'kobox-test', port: 8189 });
  });

  it('should_drop_its_site_and_reload_nginx_on_uninstall_keeping_the_data', async () => {
    const pinned = buildWorld({ nextcloud: pins });
    await installer(pinned, 'nextcloud').install();
    pinned.systemd.log.length = 0;

    await installer(pinned, 'nextcloud').uninstall();

    expect(pinned.host.contentAt('/etc/nginx/kobox.d/nextcloud.conf')).toBeUndefined();
    expect(pinned.systemd.log).toEqual(['reload-or-restart nginx']);
    expect(pinned.host.contentAt('/var/lib/kobox/nextcloud.release-sha256')).toBeDefined();
  });

  it('should_unpack_the_sso_app_for_the_web_server_and_record_its_release', async () => {
    const pinned = buildWorld({
      nextcloud: { ...pins, sso: { url: 'https://example.net/user_saml.tar.gz', sha256: 'e'.repeat(64) } },
    });

    const outcome = await installer(pinned, 'nextcloud').install();

    expect(outcome).toEqual({ state: 'installed' });
    expect(pinned.host.contentAt('/var/tmp/kobox/user_saml.tar.gz')).toBe(
      'ARTIFACT:https://example.net/user_saml.tar.gz',
    );
    expect(pinned.host.dirs.get('/var/www/nextcloud/apps/user_saml')).toBe('0755');
    expect(pinned.host.replacedTrees.map(({ archive, dir }) => [archive, dir])).toContainEqual([
      '/var/tmp/kobox/user_saml.tar.gz',
      '/var/www/nextcloud/apps/user_saml',
    ]);
    // a tree left beside it would sit in Nextcloud's apps folder, read as an app
    expect(pinned.journal).toContain('remove /var/www/nextcloud/apps/user_saml.previous');
    expect(pinned.host.fileAt('/var/lib/kobox/user_saml.release-sha256')).toEqual({
      path: '/var/lib/kobox/user_saml.release-sha256',
      content: `${'e'.repeat(64)}\n`,
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
    expect(pinned.host.chowned).toContainEqual({
      path: '/var/www/nextcloud/apps/user_saml',
      owner: 'www-data',
      group: 'www-data',
    });
  });

  it('should_move_the_sso_marker_out_of_nextclouds_tree', async () => {
    const pinned = buildWorld({
      nextcloud: { ...pins, sso: { url: 'https://example.net/user_saml.tar.gz', sha256: 'e'.repeat(64) } },
    });
    await pinned.host.apply([
      {
        path: '/var/www/nextcloud/apps/user_saml/.kobox-artifact-sha256',
        content: `${'e'.repeat(64)}\n`,
        mode: '0644',
        owner: 'root',
        group: 'root',
      },
    ]);

    await installer(pinned, 'nextcloud').install();

    expect(pinned.host.contentAt('/var/www/nextcloud/apps/user_saml/.kobox-artifact-sha256')).toBeUndefined();
    expect(pinned.host.fileAt('/var/lib/kobox/user_saml.release-sha256')).toEqual({
      path: '/var/lib/kobox/user_saml.release-sha256',
      content: `${'e'.repeat(64)}\n`,
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
    expect(pinned.host.fetched.map(([url]) => url)).not.toContain('https://example.net/user_saml.tar.gz');
  });

  it('should_say_how_to_open_nextcloud_from_the_portal_session_when_sso_is_not_pinned', async () => {
    const pinned = buildWorld({ nextcloud: pins });

    const outcome = await installer(pinned, 'nextcloud').install();

    expect(outcome).toEqual({
      state: 'installed',
      detail:
        'Nextcloud asks for the password again: add "nextcloudSso" (its user_saml app) to pins.json, then re-run kobox install, to open it from the portal session',
    });
    expect(pinned.nextcloud.portalSignIn).toBeUndefined();
  });

  it('should_skip_without_touching_the_box_when_the_release_is_half_pinned', async () => {
    const outcome = await installer(world, 'nextcloud').install();

    expect(outcome).toEqual({
      state: 'skipped',
      reason:
        'no Nextcloud release pinned: add "nextcloud" to pins.json, then re-run kobox install',
    });
    expect(world.packages.installed).toEqual([]);
  });
});

describe('nextcloudSsoRelease', () => {
  it('should_give_the_release_when_both_its_url_and_its_sum_are_pinned', () => {
    expect(
      nextcloudSsoRelease({ nextcloudSsoUrl: 'https://example.net/s.tar.gz', nextcloudSsoSha256: 'e'.repeat(64) }),
    ).toEqual({ url: 'https://example.net/s.tar.gz', sha256: 'e'.repeat(64) });
  });

  it('should_give_nothing_when_only_the_url_is_pinned', () => {
    expect(nextcloudSsoRelease({ nextcloudSsoUrl: 'https://example.net/s.tar.gz' })).toBeUndefined();
  });

  it('should_give_nothing_when_only_the_sum_is_pinned', () => {
    expect(nextcloudSsoRelease({ nextcloudSsoSha256: 'e'.repeat(64) })).toBeUndefined();
  });
});

describe('bind installer: reloads and uninstall', () => {
  it('should_seed_a_zones_file_bind_can_read', async () => {
    await installer(world, 'bind').install();

    expect(world.host.fileAt('/etc/bind/kobox.zones.blacklists')).toEqual({
      path: '/etc/bind/kobox.zones.blacklists',
      content: '// rendered by kobox render-whitelist\n',
      mode: '0644',
      owner: 'root',
      group: 'bind',
    });
    expect(world.host.contentAt('/etc/bind/named.conf.local')).toBeDefined();
  });

  it('should_start_named_reload_it_on_change_and_report_its_version', async () => {
    const outcome = await installer(world, 'bind').install();

    expect(world.packages.installed).toContain('bind9');
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
    expect(world.systemd.log).toEqual(['enable-now named', 'reload-or-restart named']);
  });

  it('should_not_reload_named_when_nothing_changed', async () => {
    await installer(world, 'bind').install();
    world.systemd.log.length = 0;

    await installer(world, 'bind').install();

    expect(world.systemd.log).toEqual(['enable-now named']);
  });

  it('should_stop_named_on_uninstall_and_keep_its_config', async () => {
    await installer(world, 'bind').install();

    await installer(world, 'bind').uninstall();

    expect(world.systemd.log.at(-1)).toBe('disable-now named');
    expect(world.host.contentAt('/etc/bind/named.conf.options')).toBeDefined();
  });
});

describe('dnscrypt installer: reloads and uninstall', () => {
  it('should_seed_an_empty_blocked_names_list_and_report_the_version', async () => {
    const outcome = await installer(world, 'dnscrypt').install();

    expect(world.host.fileAt('/etc/dnscrypt-proxy/blocked-names.txt')).toEqual({
      path: '/etc/dnscrypt-proxy/blocked-names.txt',
      content: '',
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
  });

  it('should_restart_the_service_on_a_changed_config_and_only_then', async () => {
    await installer(world, 'dnscrypt').install();
    expect(world.systemd.log.at(-1)).toBe('reload-or-restart dnscrypt-proxy');
    world.systemd.log.length = 0;

    await installer(world, 'dnscrypt').install();

    expect(world.systemd.log).toEqual(['enable-now dnscrypt-proxy.socket', 'enable-now dnscrypt-proxy']);
  });

  it('should_stop_the_service_on_uninstall', async () => {
    await installer(world, 'dnscrypt').uninstall();

    expect(world.systemd.log).toEqual(['disable-now dnscrypt-proxy']);
  });
});

describe('letsencrypt installer: reloads and uninstall', () => {
  const le = { domain: 'box.example.org', email: 'ops@example.org' };

  it('should_reload_nginx_once_the_vhost_points_at_the_live_chain_and_report_certbots_version', async () => {
    const w = buildWorld({ letsencrypt: le });
    await installer(w, 'nginx').install();
    w.systemd.log.length = 0;

    const outcome = await installer(w, 'letsencrypt').install();

    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
    expect(w.systemd.log).toEqual(['reload-or-restart nginx', 'enable-now certbot.timer']);
  });

  it('should_not_reload_nginx_when_the_vhost_already_points_at_the_live_chain', async () => {
    const w = buildWorld({ letsencrypt: le });
    await installer(w, 'letsencrypt').install();
    w.systemd.log.length = 0;

    await installer(w, 'letsencrypt').install();

    expect(w.systemd.log).toEqual(['enable-now certbot.timer']);
  });

  it('should_roll_the_vhost_back_when_nginx_refuses_the_live_chain', async () => {
    const w = buildWorld({ letsencrypt: le });
    await installer(w, 'nginx').install();
    w.checks.failNginx('cannot load certificate');

    await expect(installer(w, 'letsencrypt').install()).rejects.toThrow(
      'letsencrypt: config check failed',
    );

    expect(w.host.contentAt('/etc/nginx/conf.d/kobox.conf')).toContain('snakeoil');
  });

  it('should_fall_back_to_snakeoil_on_uninstall_while_nginx_runs', async () => {
    const w = buildWorld({ letsencrypt: le });
    await installer(w, 'nginx').install();
    await installer(w, 'letsencrypt').install();
    w.systemd.log.length = 0;

    await installer(w, 'letsencrypt').uninstall();

    expect(w.host.contentAt('/etc/letsencrypt/renewal-hooks/deploy/kobox-nginx')).toBeUndefined();
    expect(w.host.contentAt('/etc/nginx/conf.d/kobox.conf')).toContain('snakeoil');
    expect(w.systemd.log).toEqual(['disable-now certbot.timer', 'reload-or-restart nginx']);
  });

  it('should_leave_a_stopped_nginx_alone_on_uninstall', async () => {
    const w = buildWorld({ letsencrypt: le });

    await installer(w, 'letsencrypt').uninstall();

    expect(w.systemd.log).toEqual(['disable-now certbot.timer']);
    expect(w.host.contentAt('/etc/nginx/conf.d/kobox.conf')).toBeUndefined();
  });

  it('should_roll_back_the_snakeoil_render_when_nginx_refuses_it_on_uninstall', async () => {
    const w = buildWorld({ letsencrypt: le });
    await installer(w, 'nginx').install();
    await installer(w, 'letsencrypt').install();
    w.checks.failNginx('unexpected token');

    await expect(installer(w, 'letsencrypt').uninstall()).rejects.toThrow(InstallGuardError);

    expect(w.host.contentAt('/etc/nginx/conf.d/kobox.conf')).not.toContain('snakeoil');
  });
});

describe('ipset installer: outcome', () => {
  it('should_report_the_ipset_version', async () => {
    expect(await installer(world, 'ipset').install()).toEqual({ state: 'installed', version: '1.0-1' });
  });
});

describe('scheduler installer: outcome', () => {
  it('should_report_the_cron_version', async () => {
    expect(await installer(world, 'scheduler').install()).toEqual({ state: 'installed', version: '1.0-1' });
  });
});

describe('fail2ban installer: outcome and uninstall', () => {
  it('should_report_the_fail2ban_version', async () => {
    expect(await installer(world, 'fail2ban').install()).toEqual({ state: 'installed', version: '1.0-1' });
  });

  it('should_stop_the_service_and_remove_every_kobox_jail_and_filter_on_uninstall', async () => {
    const managed = [
      '/etc/fail2ban/jail.d/kobox.local',
      '/etc/fail2ban/filter.d/kobox-publickey-flood.conf',
      '/etc/fail2ban/filter.d/kobox-portal.conf',
      '/etc/fail2ban/filter.d/kobox-nextcloud.conf',
    ];
    await world.host.apply(
      managed.map((path) => ({ path, content: '[x]', mode: '0644', owner: 'root', group: 'root' })),
    );

    await installer(world, 'fail2ban').uninstall();

    expect(world.systemd.log).toEqual(['disable-now fail2ban']);
    for (const path of managed) {
      expect(world.host.contentAt(path), path).toBeUndefined();
    }
  });

  it('should_leave_none_of_the_files_the_fail2ban_render_wrote_after_uninstall', async () => {
    // the real render-fail2ban job writes onto the same host the installer cleans
    const render = new RenderFail2ban({
      addresses: new InMemoryUserAddressRepository(),
      files: world.host,
      reload: new FakeNetworkServices(),
      settings: world.security,
    });
    const { changedFiles } = await render.execute();

    await installer(world, 'fail2ban').uninstall();

    const leftBehind = changedFiles.filter((path) => world.host.contentAt(path) !== undefined);
    expect(leftBehind).toEqual([]);
  });
});

describe('portal installer: restarts', () => {
  it('should_restart_the_portal_when_its_unit_or_env_changed', async () => {
    await installer(world, 'portal').install();

    expect(world.systemd.log).toEqual(['daemon-reload', 'enable-now kobox-portal', 'reload-or-restart kobox-portal']);
  });

  it('should_leave_a_running_portal_alone_when_nothing_changed', async () => {
    await installer(world, 'portal').install();
    world.systemd.log.length = 0;

    await installer(world, 'portal').install();

    expect(world.systemd.log).not.toContain('reload-or-restart kobox-portal');
  });

  it('should_reload_systemd_after_removing_the_unit_on_uninstall', async () => {
    await installer(world, 'portal').install();
    world.systemd.log.length = 0;

    await installer(world, 'portal').uninstall();

    expect(world.systemd.log).toEqual(['disable-now kobox-portal', 'daemon-reload']);
  });
});

describe('openvpn installer: outcome and uninstall', () => {
  it('should_hold_the_log_dir_and_report_the_openvpn_version', async () => {
    const outcome = await installer(world, 'openvpn').install();

    expect(world.packages.installed).toEqual(expect.arrayContaining(['openvpn', 'easy-rsa']));
    expect(world.host.dirs.get('/var/log/openvpn')).toBe('0755');
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
  });

  it('should_render_every_variant_server', async () => {
    await installer(world, 'openvpn').install();

    for (const variant of ['tun-gw', 'tun', 'tap']) {
      expect(world.host.contentAt(`/etc/openvpn/server/kobox-${variant}.conf`), variant).toBeDefined();
    }
  });

  it('should_enable_without_starting_the_tunnels_and_say_why_without_a_tun_device', async () => {
    const container = buildWorld({ facts: { hasTunDevice: false } });

    const outcome = await installer(container, 'openvpn').install();

    expect(outcome).toMatchObject({ state: 'installed', version: '1.0-1' });
    expect(outcome.state === 'installed' && outcome.detail).toMatch(
      /^no \/dev\/net\/tun here: units enabled, tunnels validated on the VM$/,
    );
    expect(container.systemd.log).toEqual([
      'enable openvpn-server@kobox-tun-gw',
      'enable openvpn-server@kobox-tun',
      'enable openvpn-server@kobox-tap',
    ]);
  });

  it('should_stop_every_tunnel_on_uninstall', async () => {
    await installer(world, 'openvpn').uninstall();

    expect(world.systemd.log).toEqual([
      'disable-now openvpn-server@kobox-tun-gw',
      'disable-now openvpn-server@kobox-tun',
      'disable-now openvpn-server@kobox-tap',
    ]);
  });
});

describe('postfix installer: outcome and uninstall', () => {
  it('should_preseed_a_local_only_mailer_named_after_the_machine', async () => {
    await installer(world, 'postfix').install();

    expect(world.host.preseeded).toEqual([
      'postfix postfix/main_mailer_type select Local only',
      'postfix postfix/mailname string kobox-test',
    ]);
  });

  it('should_relay_only_for_the_machine_itself_and_report_its_version', async () => {
    const outcome = await installer(world, 'postfix').install();

    expect(world.packages.installed).toContain('postfix');
    expect(world.host.postconfSettings.mynetworks).toBe('127.0.0.0/8 [::1]/128');
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
  });

  it('should_stop_postfix_on_uninstall', async () => {
    await installer(world, 'postfix').uninstall();

    expect(world.systemd.log).toEqual(['disable-now postfix']);
  });
});

describe('nfs installer: restarts and uninstall', () => {
  it('should_report_the_nfs_server_version', async () => {
    expect(await installer(world, 'nfs').install()).toEqual({ state: 'installed', version: '1.0-1' });
  });

  it('should_not_restart_mountd_when_its_pin_did_not_change', async () => {
    await installer(world, 'nfs').install();
    world.systemd.log.length = 0;

    await installer(world, 'nfs').install();

    expect(world.systemd.log).toEqual(['enable-now nfs-server']);
  });

  it('should_stop_the_server_and_drop_the_exports_on_uninstall', async () => {
    await world.host.apply([
      { path: '/etc/exports.d/kobox.exports', content: '/home/alice 10.0.0.2(rw)', mode: '0644', owner: 'root', group: 'root' },
    ]);

    await installer(world, 'nfs').uninstall();

    expect(world.systemd.log).toEqual(['disable-now nfs-server']);
    expect(world.host.contentAt('/etc/exports.d/kobox.exports')).toBeUndefined();
  });
});

describe('samba installer: reloads and uninstall', () => {
  it('should_reload_smbd_on_a_changed_config_and_report_its_version', async () => {
    const outcome = await installer(world, 'samba').install();

    expect(world.packages.installed).toContain('samba');
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
    expect(world.systemd.log).toEqual(['enable-now smbd', 'reload-or-restart smbd']);
  });

  it('should_not_reload_smbd_when_nothing_changed', async () => {
    await installer(world, 'samba').install();
    world.systemd.log.length = 0;

    await installer(world, 'samba').install();

    expect(world.systemd.log).toEqual(['enable-now smbd']);
  });

  it('should_stop_smbd_and_remove_its_config_on_uninstall', async () => {
    await installer(world, 'samba').install();
    world.systemd.log.length = 0;

    await installer(world, 'samba').uninstall();

    expect(world.systemd.log).toEqual(['disable-now smbd']);
    expect(world.host.contentAt('/etc/samba/smb.conf')).toBeUndefined();
  });
});

describe('shellinabox installer: reloads and uninstall', () => {
  it('should_reload_shellinabox_on_a_changed_default_and_report_its_version', async () => {
    const outcome = await installer(world, 'shellinabox').install();

    expect(world.packages.installed).toContain('shellinabox');
    expect(outcome).toEqual({ state: 'installed', version: '1.0-1' });
    expect(world.systemd.log).toEqual(['enable-now shellinabox', 'reload-or-restart shellinabox']);
  });

  it('should_not_reload_shellinabox_when_nothing_changed', async () => {
    await installer(world, 'shellinabox').install();
    world.systemd.log.length = 0;

    await installer(world, 'shellinabox').install();

    expect(world.systemd.log).toEqual(['enable-now shellinabox']);
  });

  it('should_stop_it_and_remove_its_default_on_uninstall', async () => {
    await installer(world, 'shellinabox').install();
    world.systemd.log.length = 0;

    await installer(world, 'shellinabox').uninstall();

    expect(world.systemd.log).toEqual(['disable-now shellinabox']);
    expect(world.host.contentAt('/etc/default/shellinabox')).toBeUndefined();
  });
});

describe('nanomon installer: the binary and restarts', () => {
  it('should_make_the_fetched_binary_root_owned_and_executable_and_record_its_sum', async () => {
    const outcome = await installer(world, 'nanomon').install();

    expect(outcome).toEqual({ state: 'installed' });
    expect(world.host.contentAt('/usr/local/bin/nanomon')).toBe(
      'ARTIFACT:https://releases.example.net/nanomon-x86_64',
    );
    expect(world.host.ownership.get('/usr/local/bin/nanomon')).toEqual({
      owner: 'root',
      group: 'root',
      mode: '0755',
    });
    expect(world.host.fileAt('/etc/kobox/nanomon.sha256')).toEqual({
      path: '/etc/kobox/nanomon.sha256',
      content: `${'b'.repeat(64)}\n`,
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
  });

  it('should_restart_nanomon_on_first_install', async () => {
    await installer(world, 'nanomon').install();

    expect(world.systemd.log).toEqual([
      'daemon-reload',
      'enable-now kobox-nanomon',
      'reload-or-restart kobox-nanomon',
    ]);
  });

  it('should_leave_nanomon_running_when_neither_binary_nor_unit_changed', async () => {
    await installer(world, 'nanomon').install();
    world.systemd.log.length = 0;

    await installer(world, 'nanomon').install();

    expect(world.systemd.log).toEqual(['daemon-reload', 'enable-now kobox-nanomon']);
  });

  it('should_restart_nanomon_on_a_new_binary_even_when_its_unit_did_not_change', async () => {
    await installer(world, 'nanomon').install();
    await world.host.apply([
      { path: '/etc/kobox/nanomon.sha256', content: `${'0'.repeat(64)}\n`, mode: '0644', owner: 'root', group: 'root' },
    ]);
    world.systemd.log.length = 0;

    await installer(world, 'nanomon').install();

    expect(world.host.fetched).toHaveLength(2);
    expect(world.systemd.log).toContain('reload-or-restart kobox-nanomon');
  });

  it('should_restart_nanomon_on_a_changed_unit_even_when_the_binary_did_not_change', async () => {
    await installer(world, 'nanomon').install();
    await world.host.apply([
      { path: '/etc/systemd/system/kobox-nanomon.service', content: '[Unit]\n', mode: '0644', owner: 'root', group: 'root' },
    ]);
    world.systemd.log.length = 0;

    await installer(world, 'nanomon').install();

    expect(world.host.fetched).toHaveLength(1);
    expect(world.systemd.log).toContain('reload-or-restart kobox-nanomon');
  });

  it('should_remove_the_unit_and_reload_systemd_on_uninstall', async () => {
    await installer(world, 'nanomon').install();
    world.systemd.log.length = 0;

    await installer(world, 'nanomon').uninstall();

    expect(world.host.contentAt('/etc/systemd/system/kobox-nanomon.service')).toBeUndefined();
    expect(world.systemd.log).toEqual(['disable-now kobox-nanomon', 'daemon-reload']);
  });
});

describe('speedtest installer: the vendored binary', () => {
  it('should_report_the_first_twelve_characters_of_the_pinned_sum_as_its_version', async () => {
    const outcome = await installer(world, 'speedtest').install();

    expect(outcome).toEqual({ state: 'installed', version: 'cccccccccccc' });
  });

  it('should_report_the_same_version_when_already_vendored', async () => {
    await installer(world, 'speedtest').install();

    expect(await installer(world, 'speedtest').install()).toEqual({
      state: 'installed',
      version: 'cccccccccccc',
    });
  });

  it('should_fetch_the_archive_into_its_own_directory_and_make_the_binary_executable', async () => {
    await installer(world, 'speedtest').install();

    expect(world.host.fetched).toEqual([['https://releases.example.net/librespeed-cli', 'c'.repeat(64)]]);
    expect(world.host.contentAt('/var/tmp/kobox/librespeed-cli.tar.gz')).toBe(
      'ARTIFACT:https://releases.example.net/librespeed-cli',
    );
    expect(world.host.dirs.get('/usr/local/lib/kobox-speedtest')).toBe('0755');
    expect(world.host.ownership.get('/usr/local/lib/kobox-speedtest/librespeed-cli')).toEqual({
      owner: 'root',
      group: 'root',
      mode: '0755',
    });
    expect(world.host.fileAt('/etc/kobox/speedtest.sha256')).toEqual({
      path: '/etc/kobox/speedtest.sha256',
      content: `${'c'.repeat(64)}\n`,
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
  });

  it('should_remove_the_archive_and_the_recorded_sum_on_uninstall', async () => {
    await installer(world, 'speedtest').install();

    await installer(world, 'speedtest').uninstall();

    expect(world.host.contentAt('/var/tmp/kobox/librespeed-cli.tar.gz')).toBeUndefined();
    expect(world.host.contentAt('/etc/kobox/speedtest.sha256')).toBeUndefined();
  });
});

describe('unattended-upgrades installer', () => {
  it('should_install_every_stable_update_each_night_without_restarting', async () => {
    const outcome = await installer(world, 'unattended-upgrades').install();

    expect(outcome.state).toBe('installed');
    expect(world.packages.installed).toContain('unattended-upgrades');
    expect(world.host.contentAt('/etc/apt/apt.conf.d/52kobox-unattended-upgrades')).toContain(
      'Unattended-Upgrade::Automatic-Reboot "false";',
    );
    expect(world.host.contentAt('/etc/systemd/system/apt-daily-upgrade.timer.d/kobox.conf')).toContain('04:30');
    // the timers read their drop-ins only once systemd reloads
    expect(world.systemd.log).toContain('daemon-reload');
  });

  it('should_leave_the_nights_alone_when_the_operator_switched_them_off', async () => {
    // a box where they were on until now
    const off = buildWorld({ autoUpdates: 'off' });
    await off.host.apply(renderUnattendedUpgrades());

    const outcome = await installer(off, 'unattended-upgrades').install();

    expect(outcome).toEqual({
      state: 'skipped',
      reason: 'automatic updates switched off (KOBOX_AUTO_UPDATES=off): nothing installs at night',
    });
    expect(off.host.contentAt('/etc/apt/apt.conf.d/52kobox-unattended-upgrades')).toBeUndefined();
    expect(off.host.contentAt('/etc/systemd/system/apt-daily-upgrade.timer.d/kobox.conf')).toBeUndefined();
    expect(off.systemd.log).toContain('daemon-reload');
  });
});

