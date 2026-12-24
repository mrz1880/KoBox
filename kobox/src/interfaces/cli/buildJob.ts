import { parseJob, type Job } from '../../application/jobs/contract.js';
import type { Password } from '../../domain/user/Password.js';
import type { PasswordSealerPort } from '../../domain/user/ports.js';

const BYTES_PER_GIB = 1024 ** 3;

export interface CreateUserInput {
  readonly username: string;
  readonly email: string;
  readonly quotaGib: number;
  readonly proxyPort: number;
  readonly role?: string;
}

// The unprivileged side of the seam: plaintext is sealed here for the root
// worker and dies here; parseJob validates the payload before it ever reaches
// the queue.
export const buildJob = {
  async createUser(
    input: CreateUserInput,
    password: Password,
    sealer: PasswordSealerPort,
  ): Promise<Job> {
    const sealedPassword = await sealer.seal(password);
    return parseJob('create-user', {
      username: input.username,
      email: input.email,
      quotaBytes: Math.round(input.quotaGib * BYTES_PER_GIB),
      proxyPort: input.proxyPort,
      sealedPassword,
      ...(input.role !== undefined && { role: input.role }),
    });
  },

  async changePassword(
    input: { username: string },
    password: Password,
    sealer: PasswordSealerPort,
  ): Promise<Job> {
    const sealedPassword = await sealer.seal(password);
    return parseJob('change-password', { username: input.username, sealedPassword });
  },

  deleteUser(input: { username: string }): Job {
    return parseJob('delete-user', { username: input.username });
  },

  suspendUser(input: { username: string }): Job {
    return parseJob('suspend-user', { username: input.username });
  },

  resumeUser(input: { username: string }): Job {
    return parseJob('resume-user', { username: input.username });
  },

  restartRtorrent(input: { username: string }): Job {
    return parseJob('restart-rtorrent', input);
  },
  provisionRtorrent(input: { username: string }): Job {
    return parseJob('provision-rtorrent', { username: input.username });
  },

  renderRtorrentConfig(input: { username: string }): Job {
    return parseJob('render-rtorrent-config', { username: input.username });
  },

  sendPendingTransfers(input: { username?: string } = {}): Job {
    return parseJob('send-pending-transfers', input);
  },
  requeueTransfer(input: { username: string; id: number }): Job {
    return parseJob('requeue-transfer', input);
  },
  // the torrents a member checked on their cleanup page
  cleanUpSpace(input: { username: string; infoHashes: readonly string[] }): Job {
    return parseJob('clean-up-space', input);
  },
  // what a member lets KoBox delete on its own past 90 %
  setAutomaticCleanup(input: { username: string; scope: string; timing: string }): Job {
    return parseJob('set-automatic-cleanup', input);
  },
  // what a torrent must give back before it may go, for the whole box
  setSeedRule(input: { ratio: number; days: number }): Job {
    return parseJob('set-seed-rule', input);
  },
  // the rule a member set for their own torrents, or null for the box's
  setOwnSeedRule(input: {
    username: string;
    rule: { ratio: number | null; days: number; atMostDays?: number } | null;
  }): Job {
    return parseJob('set-own-seed-rule', input);
  },
  // a folder a member set apart from their usual rule, with its own
  setFolderSeedRule(input: {
    username: string;
    label: string;
    rule: { ratio: number | null; days: number; atMostDays?: number };
  }): Job {
    return parseJob('set-folder-seed-rule', input);
  },
  // a folder put back under the member's usual rule
  removeFolderSeedRule(input: { username: string; label: string }): Job {
    return parseJob('remove-folder-seed-rule', input);
  },
  checkSyncDestination(input: { username: string; trust?: string }): Job {
    return parseJob('check-sync-destination', input);
  },
  setCategorySyncMode(input: { username: string; label: string; mode: string }): Job {
    return parseJob('set-category-sync-mode', input);
  },
  addWatchDir(input: { username: string; label: string }): Job {
    return parseJob('add-watch-dir', input);
  },
  queueFolderBacklog(input: { username: string; label: string }): Job {
    return parseJob('queue-folder-backlog', input);
  },
  removeWatchDir(input: { username: string; label: string }): Job {
    return parseJob('remove-watch-dir', input);
  },
  renameWatchDir(input: { username: string; label: string; to: string }): Job {
    return parseJob('rename-watch-dir', input);
  },

  applyMailRelay(): Job {
    return parseJob('apply-mail-relay', {});
  },

  setSshKey(input: { username: string; key: string }): Job {
    return parseJob('set-ssh-key', input);
  },

  removeSshKey(input: { username: string }): Job {
    return parseJob('remove-ssh-key', input);
  },

  setUserQuota(input: { username: string; quotaGib: number }): Job {
    return parseJob('set-user-quota', input);
  },

  setUserRole(input: { username: string; role: string }): Job {
    return parseJob('set-user-role', input);
  },

  setSyncDisabled(input: { username: string; disabled: boolean }): Job {
    return parseJob('set-sync-disabled', input);
  },

  setRecycling(input: { username: string; mode: string }): Job {
    return parseJob('set-recycling', input);
  },

  setAllowPublicTracker(input: { username: string; allowed: boolean }): Job {
    return parseJob('set-allow-public-tracker', input);
  },

  discoverTracker(input: { url: string; privacy: string }): Job {
    return parseJob('discover-tracker', input);
  },

  fetchTrackerCert(input: { host: string }): Job {
    return parseJob('fetch-tracker-cert', input);
  },

  renewTrackerCerts(input: { today: string }): Job {
    return parseJob('renew-tracker-certs', input);
  },

  markTrackerDead(input: { host: string }): Job {
    return parseJob('mark-tracker-dead', input);
  },

  importBlocklistCatalog(): Job {
    return parseJob('import-blocklist-catalog', {});
  },

  updateBlocklists(): Job {
    return parseJob('update-blocklists', {});
  },

  renderWhitelist(): Job {
    return parseJob('render-whitelist', {});
  },

  setBlocklistEnabled(input: {
    source: string;
    author: string;
    name: string;
    enabled: boolean;
  }): Job {
    return parseJob('set-blocklist-enabled', input);
  },

  renderBlocklistFilters(input: { username?: string }): Job {
    return parseJob('render-blocklist-filters', input);
  },

  addUserAddress(input: { username: string; ipv4: string }): Job {
    return parseJob('add-user-address', input);
  },

  removeUserAddress(input: { username: string; ipv4: string }): Job {
    return parseJob('remove-user-address', input);
  },

  applyFirewall(): Job {
    return parseJob('apply-firewall', {});
  },

  renderFail2ban(): Job {
    return parseJob('render-fail2ban', {});
  },

  addUserHostname(input: { username: string; hostname: string }): Job {
    return parseJob('add-user-hostname', input);
  },

  removeUserHostname(input: { username: string; hostname: string }): Job {
    return parseJob('remove-user-hostname', input);
  },

  resolveDynDns(): Job {
    return parseJob('resolve-dyndns', {});
  },

  renderOpenVpn(): Job {
    return parseJob('render-openvpn', {});
  },

  evaluateFairUse(): Job {
    return parseJob('evaluate-fair-use', {});
  },

  sendMails(): Job {
    return parseJob('send-mails', {});
  },

  indexMedia(): Job {
    return parseJob('index-media', {});
  },

  restartStalledHashChecks(): Job {
    return parseJob('restart-stalled-hash-checks', {});
  },

  pauseDownloadsWhenFull(): Job {
    return parseJob('pause-downloads-when-full', {});
  },
  captureServiceLog(input: { service: string }): Job {
    return parseJob('capture-service-log', input);
  },
  checkPackageUpdates(): Job {
    return parseJob('check-package-updates', {});
  },
  reportNightlyUpgrades(): Job {
    return parseJob('report-nightly-upgrades', {});
  },
  announceRestart(): Job {
    return parseJob('announce-restart', {});
  },
  applyPackageUpdates(): Job {
    return parseJob('apply-package-updates', {});
  },
  restartService(input: { service: string }): Job {
    return parseJob('restart-service', input);
  },
  runSpeedtest(): Job {
    return parseJob('run-speedtest', {});
  },
  runBackup(): Job {
    return parseJob('run-backup', {});
  },

  applyIpset(): Job {
    return parseJob('apply-ipset', {});
  },

  setFairUseOverride(input: {
    username: string;
    egressLimitBps?: number | null;
    authRatePerHour?: number | null;
    throttleToBps?: number | null;
  }): Job {
    return parseJob('set-fair-use-override', input);
  },

  renderRutorrentUsers(): Job {
    return parseJob('render-rutorrent-users', {});
  },

  renderNfsExports(): Job {
    return parseJob('render-nfs-exports', {});
  },
};
