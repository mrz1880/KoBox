import { rtorrentBuildAt } from '../../domain/torrent/RtorrentBuild.js';
import {
  MEMBERS_GROUP,
  SYNC_GROUP,
  PHP_FPM,
  RUTORRENT_DIR,
  WEB_SERVER_USER,
} from '../../domain/installation/platform.js';
import { renderUnattendedUpgrades } from '../../domain/maintenance/unattendedUpgradesRendering.js';
import {
  NEXTCLOUD_SYSTEM_VALUES,
  NEXTCLOUD_UNUSED_APPS,
  PORTAL_USER_VARIABLE,
} from '../../domain/installation/NextcloudPort.js';
import type { NextcloudPort } from '../../domain/installation/NextcloudPort.js';
import type { ComponentNameValue } from '../../domain/installation/ComponentName.js';
import type {
  ArtifactFetchPort,
  ConfigCheckPort,
  ConfigCheckResult,
  InstallHostPort,
  PackagePort,
  SystemFacts,
  SystemdPort,
} from '../../domain/installation/ports.js';
import type { CertbotPort } from '../maintenance/CertbotPort.js';
import {
  ACME_WEBROOT,
  renderAptSources,
  renderBindLocal,
  renderCertbotDeployHook,
  renderBindOptions,
  renderDnscryptConfig,
  renderDnscryptSocketDropIn,
  renderFirewallBootUnit,
  renderNginxVhost,
  renderNanomonUnit,
  renderNfsConf,
  renderPortalEnv,
  renderPortalUnit,
  renderNextcloudPhp,
  renderNextcloudSite,
  renderRutorrentConfig,
  renderRutorrentPlugins,
  renderRutorrentQuotaAnswer,
  renderRutorrentRatioOffer,
  renderRutorrentDefaultTheme,
  renderRutorrentPortCheck,
  RUTORRENT_OWN_CONFIG,
  RUTORRENT_PROFILE_DIR,
  rutorrentProfilesDir,
  renderShellinaboxDefault,
  renderSmbConf,
  MEMBER_SESSION_DIR,
  renderMemberSession,
  renderSshdDropin,
  renderSysctlTweaks,
  SSHD_DROPIN_PATH,
  KERNEL_TUNING_PATH,
  MEMBER_PORT_RESERVATION_PATH,
  renderWorkerEnv,
  renderWorkerUnit,
  type NginxVhostSettings,
} from '../../domain/installation/rendering.js';
import {
  BOOT_CHECK_TIMER,
  renderBootCheckUnits,
  renderCronFile,
  renderKoboxCommand,
} from '../../domain/maintenance/rendering.js';
import type { IpsetPort } from '../../domain/tracker/ports.js';
import type {
  HostKeyPairPort,
  VpnPkiPort,
  VpnPkiProvisionPort,
} from '../../domain/security/ports.js';
import { fail2banManagedPaths } from '../../domain/security/rendering.js';
import {
  PORTAL_GROUP,
  VPN_VARIANTS,
  subnetOf,
  renderOpenVpnServer,
  vpnClientAddressDir,
} from '../../domain/security/vpn.js';
import type { ManagedFilesPort, RenderedFile } from '../../domain/shared/files.js';
import { MANAGED_MARK } from '../../domain/shared/managedHeader.js';
import type { SecuritySettings } from '../security/settings.js';

export interface InstallSettings {
  readonly nodeBin: string;
  // where the shared SQLite store lives: the installer has to fix the FILE's
  // ownership, not only its directory's (see KoboxCoreInstaller)
  readonly dbPath: string;
  // the running source tree (linked as `current` on first install) and the
  // symlink the worker unit executes through — upgrades flip the link only
  readonly sourceDir: string;
  readonly currentLink: string;
  readonly koboxBin: string;
  readonly manageAptSources: boolean;
  // KOBOX_AUTO_UPDATES: 'off' leaves Debian's updates to the portal's button
  readonly autoUpdates: 'on' | 'off';
  // release pin for the vendored ruTorrent archive (env-driven: shipping a
  // baked sha for a moving upstream would be a lie) — unset = honest skip
  readonly nextcloudUrl?: string;
  readonly nextcloudSha256?: string;
  readonly nextcloudAdminPassword?: string;
  // Nextcloud's SSO app, which opens the session of the member signed in to the
  // portal — unset = Nextcloud asks for the password again, and says so
  readonly nextcloudSsoUrl?: string;
  readonly nextcloudSsoSha256?: string;
  readonly rutorrentUrl?: string;
  readonly rutorrentSha256?: string;
  // release pin for the vendored NanoMon binary (env-driven, same rationale as
  // ruTorrent) — unset = honest skip
  readonly nanomonUrl?: string;
  readonly nanomonSha256?: string;
  // link measurement binary, pinned like the other vendored artifacts —
  // unset = the component honestly skips and the admin screen says so
  readonly speedtestUrl?: string;
  readonly speedtestSha256?: string;
  // KoBox's own build (kobox/tools/rtorrent/build.sh), not Debian's 0.9.8
  readonly rtorrentUrl?: string;
  readonly rtorrentSha256?: string;
  readonly quotaFs?: string;
  // env-driven: KOBOX_LE_DOMAIN/KOBOX_LE_EMAIL (+ KOBOX_ACME_URL for the
  // pebble fixture); unset = honest skip, snakeoil stays
  readonly letsencrypt?: {
    readonly domain: string;
    readonly email: string;
    readonly acmeUrl?: string;
  };
  readonly workerEnv: ReadonlyMap<string, string>;
}

export interface InstallerContext {
  readonly packages: PackagePort;
  readonly files: ManagedFilesPort;
  readonly systemd: SystemdPort;
  readonly checks: ConfigCheckPort;
  readonly host: InstallHostPort;
  readonly ipset: IpsetPort;
  readonly hostKeys: HostKeyPairPort;
  readonly certbot: CertbotPort;
  readonly pki: VpnPkiPort;
  readonly pkiProvision: VpnPkiProvisionPort;
  readonly artifacts: ArtifactFetchPort;
  readonly facts: SystemFacts;
  readonly security: SecuritySettings;
  readonly nextcloud: NextcloudPort;
  readonly install: InstallSettings;
}

export type InstallOutcome =
  | { readonly state: 'installed'; readonly version?: string; readonly detail?: string }
  | { readonly state: 'skipped'; readonly reason: string };

export interface ComponentInstaller {
  readonly name: ComponentNameValue;
  install(): Promise<InstallOutcome>;
  uninstall(): Promise<void>;
}

export class InstallGuardError extends Error {
  constructor(component: string, detail: string) {
    super(`${component}: config check failed, changes rolled back: ${detail}`);
    this.name = 'InstallGuardError';
  }
}

// The anti-brick primitive: render, validate with the service's own checker,
// and on failure restore what was there before (or remove what was not).
// Returns the changed paths so callers reload only when something moved.
async function guardedApply(
  ctx: InstallerContext,
  component: string,
  rendered: readonly RenderedFile[],
  check: () => Promise<ConfigCheckResult>,
): Promise<readonly string[]> {
  const priors = new Map<string, string | undefined>();
  for (const file of rendered) {
    priors.set(file.path, await ctx.host.readFile(file.path));
  }
  const changed = await ctx.files.apply(rendered);
  // a checker that DIES (spawn failure, timeout) rolls back exactly like a
  // checker that says no — an unvalidated render never stays on disk
  let result: ConfigCheckResult;
  try {
    result = await check();
  } catch (error) {
    await restorePriors(ctx, rendered, priors);
    throw error;
  }
  if (result.ok) {
    return changed;
  }
  await restorePriors(ctx, rendered, priors);
  throw new InstallGuardError(component, result.detail);
}

async function restorePriors(
  ctx: InstallerContext,
  rendered: readonly RenderedFile[],
  priors: ReadonlyMap<string, string | undefined>,
): Promise<void> {
  for (const file of rendered) {
    const prior = priors.get(file.path);
    if (prior === undefined) {
      await ctx.host.removeFile(file.path);
    } else {
      await ctx.files.apply([{ ...file, content: prior }]);
    }
  }
}

const WORKER_UNIT = '/etc/systemd/system/kobox-worker.service';
const FIREWALL_UNIT = '/etc/systemd/system/kobox-firewall.service';
const WORKER_ENV = '/etc/kobox/worker.env';
const PORTAL_ENV = '/etc/kobox/portal.env';
const NGINX_VHOST = '/etc/nginx/conf.d/kobox.conf';
const HTPASSWD = '/etc/nginx/kobox.htpasswd';
const NEXTCLOUD_DIR = '/var/www/nextcloud';
const NEXTCLOUD_DATA = '/var/lib/nextcloud/data';
// the SQLite database the install chose, and where an upgrade copies it first
const NEXTCLOUD_DATABASE = `${NEXTCLOUD_DATA}/owncloud.db`;
const NEXTCLOUD_DATABASE_BACKUP = '/var/backups/kobox/nextcloud-before-upgrade.db';
// outside the tree: Nextcloud checks its files one by one, and a file of ours
// in there failed its integrity check. The old place is read once, then cleared.
const NEXTCLOUD_MARKER = '/var/lib/kobox/nextcloud.release-sha256';
const NEXTCLOUD_MARKER_IN_TREE = `${NEXTCLOUD_DIR}/.kobox-artifact-sha256`;
const NEXTCLOUD_ARCHIVE = '/var/tmp/kobox/nextcloud.tar.bz2';
const NEXTCLOUD_SSO_APP = 'user_saml';
const NEXTCLOUD_SSO_DIR = `${NEXTCLOUD_DIR}/apps/${NEXTCLOUD_SSO_APP}`;
// relative to the tree, carried into each new release: the instance's own
// configuration, and the one app KoBox vendors that Nextcloud does not ship
const NEXTCLOUD_KEPT: readonly string[] = ['config/config.php', `apps/${NEXTCLOUD_SSO_APP}`];
const NEXTCLOUD_SSO_MARKER = '/var/lib/kobox/user_saml.release-sha256';
const NEXTCLOUD_SSO_MARKER_IN_TREE = `${NEXTCLOUD_SSO_DIR}/.kobox-artifact-sha256`;
const NEXTCLOUD_SSO_ARCHIVE = '/var/tmp/kobox/user_saml.tar.gz';
const RUTORRENT_MARKER = `${RUTORRENT_DIR}/.kobox-artifact-sha256`;
// relative to the tree: each member's ruTorrent settings, rendered by
// render-rutorrent-users rather than by this installer
const RUTORRENT_MEMBER_SETTINGS = 'conf/users';
const RUTORRENT_ARCHIVE = '/var/tmp/kobox/rutorrent.tar.gz';
const NANOMON_BIN = '/usr/local/bin/nanomon';
const NANOMON_MARKER = '/etc/kobox/nanomon.sha256';
const NANOMON_UNIT = '/etc/systemd/system/kobox-nanomon.service';
// the release ships a tar.gz (binary + LICENSE at the root), so it is extracted
// into its own directory and run from there — no copy step, nothing to keep in sync
const SPEEDTEST_DIR = '/usr/local/lib/kobox-speedtest';
const SPEEDTEST_BIN = `${SPEEDTEST_DIR}/librespeed-cli`;
const SPEEDTEST_ARCHIVE = '/var/tmp/kobox/librespeed-cli.tar.gz';
const SPEEDTEST_MARKER = '/etc/kobox/speedtest.sha256';
const ZONES_SEED = '/etc/bind/kobox.zones.blacklists';
const CRON_FILE = '/etc/cron.d/kobox';
const BLOCKED_NAMES_SEED = '/etc/dnscrypt-proxy/blocked-names.txt';

function installed(version?: string, detail?: string): InstallOutcome {
  return {
    state: 'installed',
    ...(version !== undefined && { version }),
    ...(detail !== undefined && { detail }),
  };
}

class KoboxCoreInstaller implements ComponentInstaller {
  readonly name = 'kobox-core';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { host, files, systemd, install } = this.ctx;
    // the non-root identity the SSR portal runs under (Phase 6)
    await host.ensureServiceAccount(PORTAL_GROUP);
    // before any member exists: what belongs to all of them is chowned to it
    await host.ensureGroup(MEMBERS_GROUP);
    // before the firewall is applied, whose rules name it
    await host.ensureGroup(SYNC_GROUP);
    await host.ensureDir('/etc/kobox', '0755');
    // the DB is shared: the root worker writes, the portal (kobox-portal group)
    // reads and writes sessions/credentials. 2770 + setgid keeps new WAL/-shm
    // files group-owned so both processes can open them.
    await host.ensureDir('/var/lib/kobox', '2770');
    await host.setOwnership('/var/lib/kobox', 'root', PORTAL_GROUP, '2770');
    // The directory being setgid is not enough. The database file is created by
    // whichever CLI invocation opens it first — on a fresh box that is this very
    // `kobox install`, before this line runs — so it lands root:root 0644 and
    // the non-root portal restart-loops on "attempt to write a readonly
    // database". setgid gives new files the right GROUP, never the write bit.
    // SQLite made the -wal and -shm files at the same moment, copying that
    // 0644, and the worker keeps them open so they are never made again. They
    // exist here: this process holds the database open in WAL mode.
    for (const path of [install.dbPath, `${install.dbPath}-wal`, `${install.dbPath}-shm`]) {
      await host.setOwnership(path, 'root', PORTAL_GROUP, '0660');
    }
    await host.ensureDir('/var/spool/kobox/events', '1733');
    // first install: current -> the tree the installer runs from; upgrades
    // own the link afterwards (ensureSymlink never overwrites an existing one)
    await host.ensureSymlink(install.currentLink, install.sourceDir);
    // the pair that seals NAS passwords; idempotent, so re-installs and
    // upgrades never orphan a sealed value
    await this.ctx.hostKeys.ensurePair();
    await files.apply([
      renderKoboxCommand({
        nodeBin: install.nodeBin,
        currentLink: install.currentLink,
        koboxBin: install.koboxBin,
      }),
      renderWorkerEnv(install.workerEnv),
      renderWorkerUnit({
        nodeBin: install.nodeBin,
        workerMain: `${install.currentLink}/dist/interfaces/worker/main.js`,
      }),
      renderFirewallBootUnit(),
    ]);
    await systemd.daemonReload();
    await systemd.enable('kobox-worker', { now: true });
    // enabled only: ConditionPathExists guards the pre-first-apply boot
    await systemd.enable('kobox-firewall');
    return installed();
  }

  async uninstall(): Promise<void> {
    const { host, systemd } = this.ctx;
    await systemd.disable('kobox-worker', { now: true });
    await systemd.disable('kobox-firewall', { now: true });
    for (const path of [WORKER_UNIT, FIREWALL_UNIT, WORKER_ENV]) {
      await host.removeFile(path);
    }
    // /var/lib/kobox (the database) and the spool are DATA — never removed
    await systemd.daemonReload();
  }
}

class AptSourcesInstaller implements ComponentInstaller {
  readonly name = 'apt-sources';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    if (!this.ctx.install.manageAptSources) {
      return { state: 'skipped', reason: 'operator-managed sources (--manage-apt-sources to opt in)' };
    }
    await this.ctx.files.apply(renderAptSources());
    await this.ctx.packages.refresh();
    return installed();
  }

  async uninstall(): Promise<void> {
    // the sources stay: removing the package index source would strand apt
  }
}

class SshdInstaller implements ComponentInstaller {
  readonly name = 'sshd';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, systemd, security, checks } = this.ctx;
    // rsync brings rrsync, a python script: see renderMemberSession
    await packages.ensureInstalled(['openssh-server', 'rsync', 'python3']);
    const changed = await guardedApply(
      this.ctx,
      this.name,
      [renderMemberSession(), renderSshdDropin(security.sshPort)],
      () => checks.sshd(),
    );
    if (changed.length > 0) {
      await systemd.reloadOrRestart('ssh');
    }
    return installed(await packages.installedVersion('openssh-server'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.host.removeFile(SSHD_DROPIN_PATH);
    await this.ctx.systemd.reloadOrRestart('ssh');
    // only once sshd no longer sends members to it
    await this.ctx.host.removeDir(MEMBER_SESSION_DIR);
  }
}

class TweaksInstaller implements ComponentInstaller {
  readonly name = 'tweaks';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    await this.ctx.files.apply([renderSysctlTweaks()]);
    await this.ctx.host.applySysctl();
    return installed();
  }

  async uninstall(): Promise<void> {
    await this.ctx.host.removeFile(KERNEL_TUNING_PATH);
    // rendered by the reserve-member-ports job, but kernel tuning all the same
    await this.ctx.host.removeFile(MEMBER_PORT_RESERVATION_PATH);
    await this.ctx.host.applySysctl();
  }
}

class QuotaInstaller implements ComponentInstaller {
  readonly name = 'quota';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, install } = this.ctx;
    await packages.ensureInstalled(['quota']);
    const fs = install.quotaFs;
    if (fs === undefined) {
      return installed(undefined, 'tools installed; set KOBOX_QUOTA_FS to activate enforcement');
    }
    const options = await host.mountOptions(fs);
    if (!options.includes('usrquota')) {
      // never edit fstab automatically — brick territory; tell the operator
      return installed(
        undefined,
        `tools installed; add usrquota to the ${fs} mount options in /etc/fstab, remount, then re-run kobox install`,
      );
    }
    await host.activateQuota(fs);
    return installed(undefined, `hard quotas active on ${fs}`);
  }

  async uninstall(): Promise<void> {
    // quota tools and any active quota stay: turning quotas off is an
    // operator decision, not a side effect of uninstalling KoBox
  }
}

class NginxInstaller implements ComponentInstaller {
  readonly name = 'nginx';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, systemd, checks } = this.ctx;
    await packages.ensureInstalled(['nginx', 'php-fpm', 'ssl-cert']);
    // stock Debian ships sites-enabled/default with `listen 80
    // default_server`: while that symlink exists it swallows every HTTP-01
    // challenge (server_name _ never matches a Host) and Let's Encrypt can
    // never validate — remove it; sites-available/default stays untouched
    await host.removeFile('/etc/nginx/sites-enabled/default');
    // Phase 6: the shared Basic Auth is retired — the vhost authenticates via
    // the portal now. Drop any leftover htpasswd and hold the include dir the
    // per-user /RPC-<USER> mounts land in.
    await host.removeFile(HTPASSWD);
    await host.ensureDir('/etc/nginx/kobox.d', '0755');
    const changed = await guardedApply(
      this.ctx,
      this.name,
      [renderNginxVhost(await nginxVhostSettings(this.ctx))],
      () => checks.nginx(),
    );
    await systemd.enable('nginx', { now: true });
    if (changed.length > 0) {
      await systemd.reloadOrRestart('nginx');
    }
    return installed(await packages.installedVersion('nginx'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.host.removeFile(NGINX_VHOST);
    if (await this.ctx.systemd.isActive('nginx')) {
      await this.ctx.systemd.reloadOrRestart('nginx');
    }
  }
}

const RTORRENT_ARCHIVE = '/var/tmp/kobox/rtorrent.tar.gz';

class RtorrentInstaller implements ComponentInstaller {
  readonly name = 'rtorrent';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, artifacts, install } = this.ctx;
    // Debian's rtorrent 0.9.8 stays: it brings the libraries the pinned build
    // links against, and a release rolled back to its config still finds it.
    //
    // rsync and sshpass ride along: they are what carries a finished download to
    // the member's own machine. sshpass is only ever used with -e, so the
    // password travels through the environment and never through an argv where
    // every other member of the box could read it out of `ps`.
    await packages.ensureInstalled(['rtorrent', 'rsync', 'sshpass']);
    if (install.rtorrentUrl === undefined || install.rtorrentSha256 === undefined) {
      return installed(await packages.installedVersion('rtorrent'));
    }
    // Debian's 0.9.8 is refused by trackers for its known flaws: members run
    // KoBox's own build, compiled once in CI (Annexe B #95: never on the box).
    // Placing it restarts nobody: a member moves to it when its config, written
    // for it, is rendered again (render-rtorrent-configs).
    const build = rtorrentBuildAt(install.rtorrentSha256);
    // replaceTree swaps a whole tree in: a directory there is a complete build
    if (!(await host.pathExists(build.directory))) {
      await artifacts.fetchVerified(install.rtorrentUrl, install.rtorrentSha256, RTORRENT_ARCHIVE);
      await host.replaceTree(build.directory, RTORRENT_ARCHIVE, 'files-at-the-top', []);
    }
    return installed(install.rtorrentSha256.slice(0, 12));
  }

  async uninstall(): Promise<void> {
    // per-user units are owned by deprovision-rtorrent; the package stays
  }
}

// What ruTorrent's plugins have rTorrent or the web server run: mediainfo,
// screenshots (ffmpeg), spectrogram (sox), _cloudflare (python + cloudscraper).
// A missing one is an error at every load and leaves its plugin off.
const RUTORRENT_PLUGIN_TOOLS = ['mediainfo', 'ffmpeg', 'sox', 'python-is-python3', 'python3-cloudscraper'];

class RutorrentInstaller implements ComponentInstaller {
  readonly name = 'rutorrent';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, artifacts, files, install, systemd } = this.ctx;
    if (install.rutorrentUrl === undefined || install.rutorrentSha256 === undefined) {
      return {
        state: 'skipped',
        reason:
          'no ruTorrent release pinned: add "rutorrent" to pins.json, then re-run kobox install',
      };
    }
    await packages.ensureInstalled(['php-fpm', 'php-cli', 'unzip', ...RUTORRENT_PLUGIN_TOOLS]);
    // unrar opens RAR5 archives and only non-free has it: a box whose apt
    // sources KoBox does not manage may not list it, and that is no reason to
    // leave ruTorrent uninstalled
    let unrar: string | undefined;
    if (await packages.isAvailable('unrar')) {
      await packages.ensureInstalled(['unrar']);
    } else {
      unrar =
        'unrar is not available: enable the non-free component (or re-run kobox install --manage-apt-sources), then re-run kobox install, for the unpack plugin';
    }
    // ruTorrent IS a PHP application: without the pool running, nginx answers
    // 403 on the very first visit. apt enables the unit but does not start it,
    // so `now` is what makes ruTorrent work today rather than after a reboot.
    await systemd.enable(PHP_FPM.unit, { now: true });
    const marker = await host.readFile(RUTORRENT_MARKER);
    // earlier KoBox versions replaced ruTorrent's own config.php: put it back
    const ownConfig = await host.readFile(RUTORRENT_OWN_CONFIG);
    const overwritten = ownConfig?.includes(MANAGED_MARK) === true;
    if (marker?.trim() !== install.rutorrentSha256 || overwritten) {
      await artifacts.fetchVerified(install.rutorrentUrl, install.rutorrentSha256, RUTORRENT_ARCHIVE);
      // a fresh tree: what upstream dropped must not survive. The members'
      // settings are rendered by another job, so they cross over; the files
      // this installer renders inside the tree are written again below.
      await host.replaceTree(RUTORRENT_DIR, RUTORRENT_ARCHIVE, 'inside-one-directory', [
        RUTORRENT_MEMBER_SETTINGS,
      ]);
      // the worker's 027 umask would leave the new tree 0750, shut to nginx
      await host.ensureDir(RUTORRENT_DIR, '0755');
      await files.apply([
        {
          path: RUTORRENT_MARKER,
          content: `${install.rutorrentSha256}\n`,
          mode: '0644',
          owner: 'root',
          group: 'root',
        },
      ]);
    }
    // php-fpm writes every member's settings here, and each member's own
    // rTorrent reaches their folder too (ruTorrent has it run its external
    // checks and leave the answer there): members traverse, they do not list
    for (const dir of [RUTORRENT_PROFILE_DIR, rutorrentProfilesDir()]) {
      await host.ensureDir(dir, '0710');
      await host.chown(dir, WEB_SERVER_USER, MEMBERS_GROUP);
    }
    // each member's own ruTorrent reaches its config through here: made by
    // the worker's 027 umask it would be 0750, and closed to all of them
    await host.ensureDir(`${RUTORRENT_DIR}/conf/users`, '0755');
    await files.apply([
      renderRutorrentConfig(),
      renderRutorrentPlugins(),
      renderRutorrentRatioOffer(),
      renderRutorrentDefaultTheme(),
      renderRutorrentPortCheck(),
      renderRutorrentQuotaAnswer()]);
    return installed(undefined, unrar);
  }

  async uninstall(): Promise<void> {
    // the vendored tree stays (nothing references it once nginx drops the
    // vhost); removal is an operator decision
  }
}

// Nextcloud's SSO app is installed with both its release and its checksum,
// never one of them. The portal asks here too, to know whether its Nextcloud
// link can open the session of the member signed in.
export function nextcloudSsoRelease(pins: {
  readonly nextcloudSsoUrl?: string;
  readonly nextcloudSsoSha256?: string;
}): { readonly url: string; readonly sha256: string } | undefined {
  return pins.nextcloudSsoUrl === undefined || pins.nextcloudSsoSha256 === undefined
    ? undefined
    : { url: pins.nextcloudSsoUrl, sha256: pins.nextcloudSsoSha256 };
}

// The release a marker records, moving one left inside an application's tree
// by an older KoBox out to where the application does not look.
async function releaseMarker(
  host: InstallHostPort,
  marker: string,
  inTree: string,
): Promise<string | undefined> {
  const recorded = await host.readFile(marker);
  if (recorded !== undefined) {
    return recorded;
  }
  const old = await host.readFile(inTree);
  if (old === undefined) {
    return undefined;
  }
  await host.ensureFile({ path: marker, content: old, mode: '0644', owner: 'root', group: 'root' });
  await host.removeFile(inTree);
  return old;
}

class NextcloudInstaller implements ComponentInstaller {
  readonly name = 'nextcloud';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, artifacts, files, install, systemd, nextcloud } = this.ctx;
    if (install.nextcloudUrl === undefined || install.nextcloudSha256 === undefined) {
      return {
        state: 'skipped',
        reason:
          'no Nextcloud release pinned: add "nextcloud" to pins.json, then re-run kobox install',
      };
    }
    if (install.nextcloudAdminPassword === undefined) {
      return {
        state: 'skipped',
        reason:
          'no Nextcloud admin password: set KOBOX_NEXTCLOUD_ADMIN_PASSWORD, then re-run kobox install',
      };
    }
    await packages.ensureInstalled([
      // Nextcloud ships .tar.bz2 and a minimal Debian has no bzip2, so tar
      // cannot open the release without this. Nothing else KoBox vendors needs
      // it, which is why it was missing.
      'bzip2',
      'php-fpm',
      'php-cli',
      'php-sqlite3',
      'php-gd',
      'php-curl',
      'php-mbstring',
      'php-xml',
      'php-zip',
      'php-intl',
      'php-bcmath',
      'php-gmp',
      // the memory cache and the image library its admin page asks for
      'php-apcu',
      'php-imagick',
      'unzip',
    ]);
    await systemd.enable(PHP_FPM.unit, { now: true });
    if ((await files.apply(renderNextcloudPhp())).length > 0) {
      await systemd.reloadOrRestart(PHP_FPM.unit);
    }
    const marker = await releaseMarker(host, NEXTCLOUD_MARKER, NEXTCLOUD_MARKER_IN_TREE);
    if (marker?.trim() !== install.nextcloudSha256) {
      await artifacts.fetchVerified(
        install.nextcloudUrl,
        install.nextcloudSha256,
        NEXTCLOUD_ARCHIVE,
      );
      await this.installRelease();
      await files.apply([
        {
          path: NEXTCLOUD_MARKER,
          content: `${install.nextcloudSha256}\n`,
          mode: '0644',
          owner: 'root',
          group: 'root',
        },
      ]);
    }
    // the data directory lives OUTSIDE the web root: nginx serves the tree by
    // alias, and a data dir under it would be one misconfigured location block
    // away from being downloadable
    await host.ensureDir(NEXTCLOUD_DATA, '0750');
    await host.chown(NEXTCLOUD_DIR, WEB_SERVER_USER, WEB_SERVER_USER);
    await host.chown(NEXTCLOUD_DATA, WEB_SERVER_USER, WEB_SERVER_USER);
    if (!(await nextcloud.isInstalled())) {
      await nextcloud.install('kobox-admin', install.nextcloudAdminPassword);
    }
    // external storage is how a member's rtorrent folders appear at the root of
    // their Nextcloud; without this app the mounts silently do nothing
    await nextcloud.enableApp('files_external');
    await nextcloud.setSystemValues(NEXTCLOUD_SYSTEM_VALUES);
    for (const app of NEXTCLOUD_UNUSED_APPS) {
      await nextcloud.disableApp(app);
    }
    // the name the portal is served on; without one, the machine's own
    await nextcloud.serveAt({
      host: install.letsencrypt?.domain ?? (await host.hostname()),
      port: this.ctx.security.portalPort,
    });
    const signIn = await this.trustPortalSignIn();
    await files.apply([renderNextcloudSite()]);
    await systemd.reloadOrRestart('nginx');
    return installed(undefined, signIn);
  }

  // A release goes in as a fresh tree: extracted over the old one, what
  // upstream dropped stayed behind (35.0.4 then stopped on a migration it no
  // longer ships). An installed Nextcloud is swapped inside a maintenance
  // window, its database copied aside first, and brought to the new release
  // by occ upgrade; if that fails, the previous tree and database serve again.
  private async installRelease(): Promise<void> {
    const { host, nextcloud } = this.ctx;
    const upgrading = await nextcloud.isInstalled();
    if (upgrading) {
      await host.copyFile(NEXTCLOUD_DATABASE, NEXTCLOUD_DATABASE_BACKUP);
      await nextcloud.enterMaintenance();
    }
    await host.replaceTree(NEXTCLOUD_DIR, NEXTCLOUD_ARCHIVE, 'inside-one-directory', NEXTCLOUD_KEPT);
    // the worker's 027 umask would leave the new tree 0750, shut to nginx;
    // occ upgrade runs as the web server user and writes into the tree
    await host.ensureDir(NEXTCLOUD_DIR, '0755');
    await host.chown(NEXTCLOUD_DIR, WEB_SERVER_USER, WEB_SERVER_USER);
    if (!upgrading) {
      return;
    }
    try {
      await nextcloud.upgrade();
    } catch (error) {
      // the upgrade may have migrated part of the database before failing
      await host.copyFile(NEXTCLOUD_DATABASE_BACKUP, NEXTCLOUD_DATABASE);
      await host.restorePreviousTree(NEXTCLOUD_DIR);
      await nextcloud.leaveMaintenance();
      throw error;
    }
    await nextcloud.leaveMaintenance();
  }

  // A member signed in to the portal opens Nextcloud already signed in, through
  // Nextcloud's SSO app reading the name nginx passes. Without the app pinned,
  // Nextcloud still works and asks for the password: a note, not a failure.
  private async trustPortalSignIn(): Promise<string | undefined> {
    const { host, artifacts, files, install, nextcloud } = this.ctx;
    const release = nextcloudSsoRelease(install);
    if (release === undefined) {
      return 'Nextcloud asks for the password again: add "nextcloudSso" (its user_saml app) to pins.json, then re-run kobox install, to open it from the portal session';
    }
    const marker = await releaseMarker(host, NEXTCLOUD_SSO_MARKER, NEXTCLOUD_SSO_MARKER_IN_TREE);
    if (marker?.trim() !== release.sha256) {
      await artifacts.fetchVerified(
        release.url,
        release.sha256,
        NEXTCLOUD_SSO_ARCHIVE,
      );
      // a fresh tree, like Nextcloud's own: 8.4 to 8.6 extracted over itself
      // left a file the integrity check reported
      await host.replaceTree(NEXTCLOUD_SSO_DIR, NEXTCLOUD_SSO_ARCHIVE, 'inside-one-directory', []);
      // left beside it, the old tree would sit in Nextcloud's apps folder and
      // be read as an app; Nextcloud's own previous tree carries the rollback
      await host.removeDir(`${NEXTCLOUD_SSO_DIR}.previous`);
      await host.ensureDir(NEXTCLOUD_SSO_DIR, '0755');
      await files.apply([
        {
          path: NEXTCLOUD_SSO_MARKER,
          content: `${release.sha256}\n`,
          mode: '0644',
          owner: 'root',
          group: 'root',
        },
      ]);
      await host.chown(NEXTCLOUD_SSO_DIR, WEB_SERVER_USER, WEB_SERVER_USER);
    }
    await nextcloud.enableApp(NEXTCLOUD_SSO_APP);
    await nextcloud.trustPortalSignIn(PORTAL_USER_VARIABLE);
    return undefined;
  }

  async uninstall(): Promise<void> {
    await this.ctx.host.removeFile('/etc/nginx/kobox.d/nextcloud.conf');
    await this.ctx.systemd.reloadOrRestart('nginx');
    // the tree and the data directory stay: removing somebody's files is an
    // operator decision, never a side effect of uninstalling a component
  }
}

class BindInstaller implements ComponentInstaller {
  readonly name = 'bind';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, systemd, checks, security } = this.ctx;
    await packages.ensureInstalled(['bind9', 'bind9-utils']);
    // seed only: render-whitelist owns the real zone content
    await host.ensureFile({
      path: ZONES_SEED,
      content: '// rendered by kobox render-whitelist\n',
      mode: '0644',
      owner: 'root',
      group: 'bind',
    });
    // the dnscrypt component ran first (catalog dependency): forward to it
    // only when it actually landed
    const dnscryptForwarder = await packages.isInstalled('dnscrypt-proxy');
    const vpnSubnets = VPN_VARIANTS.map((variant) => subnetOf(variant, security.vpn));
    const changed = await guardedApply(
      this.ctx,
      this.name,
      [renderBindLocal(), renderBindOptions({ dnscryptForwarder, vpnSubnets })],
      () => checks.bind(),
    );
    await systemd.enable('named', { now: true });
    if (changed.length > 0) {
      await systemd.reloadOrRestart('named');
    }
    return installed(await packages.installedVersion('bind9'));
  }

  async uninstall(): Promise<void> {
    // config files stay valid; the service simply stops being ours
    await this.ctx.systemd.disable('named', { now: true });
  }
}

class DnscryptInstaller implements ComponentInstaller {
  readonly name = 'dnscrypt';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, systemd, files } = this.ctx;
    if (!(await packages.isAvailable('dnscrypt-proxy'))) {
      // bookworm dropped dnscrypt-proxy, trixie packages it again; where it is
      // missing, bind renders direct recursion instead
      return {
        state: 'skipped',
        reason:
          'dnscrypt-proxy is not packaged on this Debian release; bind falls back to direct recursion',
      };
    }
    await packages.ensureInstalled(['dnscrypt-proxy']);
    await host.ensureFile({
      path: BLOCKED_NAMES_SEED,
      content: '',
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
    const socketChanged = await files.apply([renderDnscryptSocketDropIn()]);
    if (socketChanged.length > 0) {
      // a socket cannot be rebound under its running service
      await systemd.stop('dnscrypt-proxy');
      await systemd.daemonReload();
      await systemd.reloadOrRestart('dnscrypt-proxy.socket');
    }
    const configChanged = await files.apply([renderDnscryptConfig()]);
    await systemd.enable('dnscrypt-proxy.socket', { now: true });
    await systemd.enable('dnscrypt-proxy', { now: true });
    if (configChanged.length > 0) {
      await systemd.reloadOrRestart('dnscrypt-proxy');
    }
    return installed(await packages.installedVersion('dnscrypt-proxy'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.systemd.disable('dnscrypt-proxy', { now: true });
  }
}

// Shared with NginxInstaller: once a live chain exists for the configured
// domain, EVERY vhost render uses it — a full re-install must never flap the
// portal back to snakeoil.
async function nginxVhostSettings(ctx: InstallerContext): Promise<NginxVhostSettings> {
  const le = ctx.install.letsencrypt;
  if (le && (await ctx.host.pathExists(`/etc/letsencrypt/live/${le.domain}/fullchain.pem`))) {
    return { portalPort: ctx.security.portalPort, letsencrypt: { domain: le.domain } };
  }
  return { portalPort: ctx.security.portalPort };
}

class LetsencryptInstaller implements ComponentInstaller {
  readonly name = 'letsencrypt';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, files, systemd, checks, certbot, install } = this.ctx;
    const le = install.letsencrypt;
    if (!le) {
      return {
        state: 'skipped',
        reason:
          'no public FQDN configured: set one under Domain in the admin console (or KOBOX_LE_DOMAIN and KOBOX_LE_EMAIL), then re-run kobox install; the self-signed certificate stays until then',
      };
    }
    await packages.ensureInstalled(['certbot']);
    await host.ensureDir(ACME_WEBROOT, '0755');
    // the :80 ACME block is already part of the nginx vhost — certbot can
    // validate through the running server (webroot, no downtime)
    await certbot.obtain({
      domain: le.domain,
      email: le.email,
      webroot: ACME_WEBROOT,
      ...(le.acmeUrl !== undefined && { acmeUrl: le.acmeUrl }),
    });
    const changed = await guardedApply(
      this.ctx,
      this.name,
      [renderNginxVhost(await nginxVhostSettings(this.ctx))],
      () => checks.nginx(),
    );
    if (changed.length > 0) {
      await systemd.reloadOrRestart('nginx');
    }
    await files.apply([renderCertbotDeployHook()]);
    await systemd.enable('certbot.timer', { now: true });
    return installed(await packages.installedVersion('certbot'));
  }

  async uninstall(): Promise<void> {
    const { host, systemd, checks } = this.ctx;
    await host.removeFile('/etc/letsencrypt/renewal-hooks/deploy/kobox-nginx');
    await systemd.disable('certbot.timer', { now: true });
    // certificates are operator data and stay; the vhost falls back to
    // snakeoil only when nginx re-installs
    if (await this.ctx.systemd.isActive('nginx')) {
      await guardedApply(
        this.ctx,
        this.name,
        [renderNginxVhost({ portalPort: this.ctx.security.portalPort })],
        () => checks.nginx(),
      );
      await systemd.reloadOrRestart('nginx');
    }
  }
}

class IpsetInstaller implements ComponentInstaller {
  readonly name = 'ipset';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, ipset } = this.ctx;
    await packages.ensureInstalled(['ipset']);
    // the tool can be present while the kernel lacks ip_set (containers):
    // probe by actually creating the live set
    if (!(await ipset.ensureBlocklistSet())) {
      return {
        state: 'skipped',
        reason:
          'kernel lacks ip_set support (container?), rtorrent ipv4_filter enforcement continues; re-run kobox install on a host with the module',
      };
    }
    return installed(await packages.installedVersion('ipset'));
  }

  async uninstall(): Promise<void> {
    // the in-kernel set evaporates at reboot; the package stays (harmless)
  }
}

// Debian's own updates, installed each night by unattended-upgrades; KoBox
// reports what went in (report-nightly-upgrades) and schedules any restart.
class UnattendedUpgradesInstaller implements ComponentInstaller {
  readonly name = 'unattended-upgrades';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, files, systemd, install } = this.ctx;
    if (install.autoUpdates === 'off') {
      await this.uninstall();
      return {
        state: 'skipped',
        reason: 'automatic updates switched off (KOBOX_AUTO_UPDATES=off): nothing installs at night',
      };
    }
    await packages.ensureInstalled(['unattended-upgrades']);
    await files.apply(renderUnattendedUpgrades());
    // the timers read their drop-ins only once systemd reloads
    await systemd.daemonReload();
    return installed(await packages.installedVersion('unattended-upgrades'));
  }

  // the package stays: only KoBox's schedule and origins go, which leaves
  // Debian's own defaults off (no 20auto-upgrades is written by the package)
  async uninstall(): Promise<void> {
    for (const { path } of renderUnattendedUpgrades()) {
      await this.ctx.host.removeFile(path);
    }
    await this.ctx.systemd.daemonReload();
  }
}

class SchedulerInstaller implements ComponentInstaller {
  readonly name = 'scheduler';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, files, systemd, install } = this.ctx;
    // cron ships active on Debian; ensureInstalled is a fast no-op then
    await packages.ensureInstalled(['cron']);
    await files.apply([renderCronFile({ koboxBin: install.koboxBin, autoUpdates: install.autoUpdates })]);
    await systemd.enable('cron', { now: true });
    await files.apply(renderBootCheckUnits({ koboxBin: install.koboxBin }));
    await systemd.daemonReload();
    // not --now: the timer counts from the start of the box, which has passed
    await systemd.enable(BOOT_CHECK_TIMER);
    return installed(await packages.installedVersion('cron'));
  }

  async uninstall(): Promise<void> {
    // cron itself is a stock Debian service, not ours: only our files go
    await this.ctx.host.removeFile(CRON_FILE);
    await this.ctx.systemd.disable(BOOT_CHECK_TIMER);
    for (const { path } of renderBootCheckUnits({ koboxBin: this.ctx.install.koboxBin })) {
      await this.ctx.host.removeFile(path);
    }
    await this.ctx.systemd.daemonReload();
  }
}

class Fail2banInstaller implements ComponentInstaller {
  readonly name = 'fail2ban';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    await this.ctx.packages.ensureInstalled(['fail2ban']);
    // jail content arrives via the chained render-fail2ban job
    await this.ctx.systemd.enable('fail2ban', { now: true });
    return installed(await this.ctx.packages.installedVersion('fail2ban'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.systemd.disable('fail2ban', { now: true });
    for (const path of fail2banManagedPaths()) {
      await this.ctx.host.removeFile(path);
    }
  }
}

// The SSR portal service (Phase 6): renders and enables kobox-portal.service.
// The kobox-portal account and DB group perms are set by kobox-core; nginx
// proxies this unit and gates /ru + /RPC-* against its session.
class PortalInstaller implements ComponentInstaller {
  readonly name = 'portal';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { files, systemd, install } = this.ctx;
    const changed = await files.apply([
      // the portal's own env: the install snapshot minus every worker-only
      // secret, so the non-root process never holds one it cannot use
      renderPortalEnv(install.workerEnv),
      renderPortalUnit({
        nodeBin: install.nodeBin,
        portalMain: `${install.currentLink}/dist/interfaces/http/main.js`,
      }),
    ]);
    await systemd.daemonReload();
    await systemd.enable('kobox-portal', { now: true });
    // enable --now leaves an ALREADY-running portal untouched: restart it so a
    // changed env (a secret withdrawn, a port moved) actually takes effect
    if (changed.length > 0) {
      await systemd.reloadOrRestart('kobox-portal');
    }
    return installed();
  }

  async uninstall(): Promise<void> {
    const { host, systemd } = this.ctx;
    await systemd.disable('kobox-portal', { now: true });
    await host.removeFile('/etc/systemd/system/kobox-portal.service');
    await host.removeFile(PORTAL_ENV);
    await systemd.daemonReload();
  }
}

const OPENVPN_UNITS = VPN_VARIANTS.map((variant) => `openvpn-server@kobox-${variant}`);

class OpenVpnInstaller implements ComponentInstaller {
  readonly name = 'openvpn';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, pkiProvision, pki, files, systemd, host, facts, security } = this.ctx;
    await packages.ensureInstalled(['openvpn', 'easy-rsa']);
    await pkiProvision.ensurePki();
    await host.ensureDir('/var/log/openvpn', '0755');
    // each member's address, read by the servers after they drop to nobody;
    // OpenVPN refuses to start on a client-config-dir it cannot reach
    for (const variant of VPN_VARIANTS) {
      await host.ensureDir(vpnClientAddressDir(variant), '0755');
    }
    // servers render here so the units can start; the chained render-openvpn
    // re-applies them (idempotent) and adds per-user profiles
    await files.apply(
      VPN_VARIANTS.map((variant) => renderOpenVpnServer(variant, security.vpn, pki.serverPaths())),
    );
    for (const unit of OPENVPN_UNITS) {
      await systemd.enable(unit);
    }
    if (facts.hasTunDevice) {
      for (const unit of OPENVPN_UNITS) {
        await systemd.start(unit);
      }
      return installed(await packages.installedVersion('openvpn'));
    }
    return installed(
      await packages.installedVersion('openvpn'),
      'no /dev/net/tun here: units enabled, tunnels validated on the VM',
    );
  }

  async uninstall(): Promise<void> {
    for (const unit of OPENVPN_UNITS) {
      await this.ctx.systemd.disable(unit, { now: true });
    }
  }
}

class PostfixInstaller implements ComponentInstaller {
  readonly name = 'postfix';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, systemd } = this.ctx;
    const mailname = await host.hostname();
    // preseed BEFORE apt: noninteractive postfix would otherwise install
    // itself unconfigured and refuse to start
    await host.preseedDebconf([
      'postfix postfix/main_mailer_type select Local only',
      `postfix postfix/mailname string ${mailname}`,
    ]);
    await packages.ensureInstalled(['postfix']);
    // main.cf belongs to postfix: postconf is the sanctioned editor, never a
    // file clobber (relay credentials arrive with the Phase 5 outbox)
    await host.postconf({
      inet_interfaces: 'loopback-only',
      mynetworks: '127.0.0.0/8 [::1]/128',
      // a router can advertise an IPv6 default route to a box with no global
      // IPv6 address; IPv6 stays a fallback, it just no longer goes first
      smtp_address_preference: 'ipv4',
    });
    await systemd.enable('postfix', { now: true });
    // postconf edits main.cf only: a running postfix keeps the old values
    await systemd.reloadOrRestart('postfix');
    return installed(await packages.installedVersion('postfix'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.systemd.disable('postfix', { now: true });
  }
}

// NFS (KEEP from prod: active): the per-user home exports arrive via the
// chained render-nfs-exports job; here we just install the server and enable it.
class NfsInstaller implements ComponentInstaller {
  readonly name = 'nfs';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, host, systemd } = this.ctx;
    await packages.ensureInstalled(['nfs-kernel-server']);
    await host.ensureDir('/etc/exports.d', '0755');
    await systemd.enable('nfs-server', { now: true });
    // mountd only binds its port at start: a changed pin needs a restart
    if ((await this.ctx.files.apply([renderNfsConf()])).length > 0) {
      await systemd.reloadOrRestart('nfs-mountd');
    }
    return installed(await packages.installedVersion('nfs-kernel-server'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.systemd.disable('nfs-server', { now: true });
    await this.ctx.host.removeFile('/etc/exports.d/kobox.exports');
    await this.ctx.host.removeFile(renderNfsConf().path);
  }
}

// Samba (KEEP from prod): user-level [homes] shares. A member's password is
// their portal password, handed to smbpasswd by SmbpasswdLogin.
class SambaInstaller implements ComponentInstaller {
  readonly name = 'samba';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, systemd, checks } = this.ctx;
    await packages.ensureInstalled(['samba']);
    const changed = await guardedApply(this.ctx, this.name, [renderSmbConf()], () => checks.samba());
    await systemd.enable('smbd', { now: true });
    if (changed.length > 0) {
      await systemd.reloadOrRestart('smbd');
    }
    return installed(await packages.installedVersion('samba'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.systemd.disable('smbd', { now: true });
    await this.ctx.host.removeFile('/etc/samba/smb.conf');
  }
}

// ShellInABox hardened to localhost (Phase 5 debt): reachable only through the
// portal's admin-gated /shell proxy.
class ShellinaboxInstaller implements ComponentInstaller {
  readonly name = 'shellinabox';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { packages, files, systemd } = this.ctx;
    await packages.ensureInstalled(['shellinabox']);
    const changed = await files.apply([renderShellinaboxDefault()]);
    await systemd.enable('shellinabox', { now: true });
    if (changed.length > 0) {
      await systemd.reloadOrRestart('shellinabox');
    }
    return installed(await packages.installedVersion('shellinabox'));
  }

  async uninstall(): Promise<void> {
    await this.ctx.systemd.disable('shellinabox', { now: true });
    await this.ctx.host.removeFile('/etc/default/shellinabox');
  }
}

// Phase 8 — vendored NanoMon: a fetched, verified binary run non-root behind
// the portal's admin-gated /monitoring proxy. Skips honestly when unpinned
// (same env-driven rationale as ruTorrent).
class NanomonInstaller implements ComponentInstaller {
  readonly name = 'nanomon';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { host, artifacts, files, systemd, install } = this.ctx;
    if (install.nanomonUrl === undefined || install.nanomonSha256 === undefined) {
      return {
        state: 'skipped',
        reason:
          'no NanoMon release pinned: add "nanomon" to pins.json, then re-run kobox install',
      };
    }
    await host.ensureServiceAccount('nanomon');
    const marker = await host.readFile(NANOMON_MARKER);
    const binaryChanged = marker?.trim() !== install.nanomonSha256;
    if (binaryChanged) {
      await artifacts.fetchVerified(install.nanomonUrl, install.nanomonSha256, NANOMON_BIN);
      await host.setOwnership(NANOMON_BIN, 'root', 'root', '0755');
      await files.apply([
        {
          path: NANOMON_MARKER,
          content: `${install.nanomonSha256}\n`,
          mode: '0644',
          owner: 'root',
          group: 'root',
        },
      ]);
    }
    const unitChanged = await files.apply([renderNanomonUnit()]);
    await systemd.daemonReload();
    await systemd.enable('kobox-nanomon', { now: true });
    if (binaryChanged || unitChanged.length > 0) {
      await systemd.reloadOrRestart('kobox-nanomon');
    }
    return installed();
  }

  async uninstall(): Promise<void> {
    const { host, systemd } = this.ctx;
    await systemd.disable('kobox-nanomon', { now: true });
    await host.removeFile(NANOMON_UNIT);
    await host.removeFile(NANOMON_BIN);
    await systemd.daemonReload();
  }
}

// Link measurement. No unit and no schedule: it saturates the connection, so it
// only ever runs from an explicit admin request.
class SpeedtestInstaller implements ComponentInstaller {
  readonly name = 'speedtest';

  constructor(private readonly ctx: InstallerContext) {}

  async install(): Promise<InstallOutcome> {
    const { host, artifacts, install } = this.ctx;
    if (install.speedtestUrl === undefined || install.speedtestSha256 === undefined) {
      return {
        state: 'skipped',
        reason: 'no speedtest binary pinned: add "speedtest" to pins.json, then re-run kobox install',
      };
    }
    const marker = await host.readFile(SPEEDTEST_MARKER);
    if (marker?.trim() === install.speedtestSha256) {
      return installed(install.speedtestSha256.slice(0, 12));
    }
    await artifacts.fetchVerified(
      install.speedtestUrl,
      install.speedtestSha256,
      SPEEDTEST_ARCHIVE,
    );
    await host.replaceTree(SPEEDTEST_DIR, SPEEDTEST_ARCHIVE, 'files-at-the-top', []);
    await host.ensureDir(SPEEDTEST_DIR, '0755');
    await host.setOwnership(SPEEDTEST_BIN, 'root', 'root', '0755');
    await host.ensureFile({
      path: SPEEDTEST_MARKER,
      content: `${install.speedtestSha256}\n`,
      mode: '0644',
      owner: 'root',
      group: 'root',
    });
    return installed(install.speedtestSha256.slice(0, 12));
  }

  async uninstall(): Promise<void> {
    const { host } = this.ctx;
    await host.removeFile(SPEEDTEST_BIN);
    await host.removeFile(SPEEDTEST_ARCHIVE);
    await host.removeFile(SPEEDTEST_MARKER);
  }
}

export function buildInstallers(ctx: InstallerContext): ReadonlyMap<string, ComponentInstaller> {
  const list: readonly ComponentInstaller[] = [
    new KoboxCoreInstaller(ctx),
    new AptSourcesInstaller(ctx),
    new SshdInstaller(ctx),
    new TweaksInstaller(ctx),
    new QuotaInstaller(ctx),
    new NginxInstaller(ctx),
    new RtorrentInstaller(ctx),
    new RutorrentInstaller(ctx),
    new BindInstaller(ctx),
    new DnscryptInstaller(ctx),
    new IpsetInstaller(ctx),
    new LetsencryptInstaller(ctx),
    new SchedulerInstaller(ctx),
    new UnattendedUpgradesInstaller(ctx),
    new Fail2banInstaller(ctx),
    new OpenVpnInstaller(ctx),
    new PostfixInstaller(ctx),
    new PortalInstaller(ctx),
    new NfsInstaller(ctx),
    new SambaInstaller(ctx),
    new ShellinaboxInstaller(ctx),
    new NanomonInstaller(ctx),
    new SpeedtestInstaller(ctx),
    new NextcloudInstaller(ctx),
  ];
  return new Map(list.map((entry) => [entry.name, entry]));
}
