import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';
import { DEFAULT_TRANSFER_MAILS } from '../../domain/sync/TransferMails.js';
import { AUTOMATIC_CLEANUPS } from '../../domain/space/AutomaticCleanup.js';
import { CLEANUP_TRIGGERS } from '../../domain/space/CleanupReport.js';
import { CLEANUP_TIMINGS } from '../../domain/space/CleanupTiming.js';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  email: text('email').notNull(),
  quotaBytes: integer('quota_bytes').notNull(),
  scgiPort: integer('scgi_port').notNull().unique(),
  rtorrentPort: integer('rtorrent_port').notNull().unique(),
  proxyPort: integer('proxy_port').notNull(),
  status: text('status', { enum: ['active', 'suspended'] }).notNull(),
  // the member's host number in every VPN tunnel (VpnHost); set at insert
  vpnHost: integer('vpn_host').unique(),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(datetime('now'))`),
});

// Ledger keyed by port number: INSERT under a write transaction is the
// atomic claim (no read-then-write race, unlike the legacy max()+1).
export const allocatedPorts = sqliteTable('allocated_ports', {
  port: integer('port').primaryKey(),
  kind: text('kind', { enum: ['scgi', 'rtorrent'] }).notNull(),
});

// One rtorrent instance per user. The two prod file patches become
// first-class flags here: DB survives restarts, files never carry behavior.
export const torrentInstances = sqliteTable('torrent_instances', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  scgiPort: integer('scgi_port').notNull(),
  rtorrentPort: integer('rtorrent_port').notNull(),
  allowPublicTracker: integer('allow_public_tracker').notNull().default(0),
  // none | copy | hardlink: what to do when another member already has the
  // content. Defaults to none, the only mode with no consequence for quotas.
  recycling: text('recycling').notNull().default('none'),
  syncDisabled: integer('sync_disabled').notNull().default(0),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const watchDirs = sqliteTable(
  'watch_dirs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: integer('instance_id')
      .notNull()
      .references(() => torrentInstances.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    // what this category does with a finished download: off | scheduled | immediate
    syncMode: text('sync_mode').notNull().default('off'),
  },
  (table) => [unique().on(table.instanceId, table.label)],
);

export const torrents = sqliteTable(
  'torrents',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    infoHash: text('info_hash').notNull(),
    name: text('name').notNull(),
    label: text('label'),
    state: text('state', { enum: ['loaded', 'completed', 'rejected'] }).notNull(),
    tree: text('tree'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [unique().on(table.username, table.infoHash)],
);

// The tracker whitelist (legacy trackers_list). check_state replaces the
// magic to_check ∈ {0,1,3}; cert_expiration keeps the REAL notAfter date
// (the legacy stored it skewed by -2 days; the margin now lives in CertExpiry).
export const trackers = sqliteTable('trackers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  host: text('host').notNull().unique(),
  domain: text('domain').notNull(),
  proto: text('proto', { enum: ['http', 'https', 'udp'] }).notNull(),
  port: integer('port').notNull(),
  privacy: text('privacy', { enum: ['public', 'private'] }).notNull(),
  isActive: integer('is_active').notNull().default(1),
  isDead: integer('is_dead').notNull().default(0),
  isSsl: integer('is_ssl').notNull().default(0),
  checkState: text('check_state', { enum: ['none', 'pending', 'checking'] }).notNull(),
  certExpiration: text('cert_expiration'),
  lastCheck: text('last_check'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const trackerIpv4 = sqliteTable(
  'tracker_ipv4',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    trackerId: integer('tracker_id')
      .notNull()
      .references(() => trackers.id, { onDelete: 'cascade' }),
    ipv4: text('ipv4').notNull(),
  },
  (table) => [unique().on(table.trackerId, table.ipv4)],
);

export const blocklists = sqliteTable(
  'blocklists',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    source: text('source', { enum: ['iblocklist', 'personal'] }).notNull(),
    author: text('author').notNull(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    subscription: integer('subscription').notNull().default(0),
    enabled: integer('enabled').notNull().default(0),
    lastUpdateStatus: text('last_update_status', { enum: ['ok', 'failed'] }),
    lastUpdateAt: text('last_update_at'),
    // while the list fails: when the outage began, and whether an admin was told
    failingSince: text('failing_since'),
    failureReported: integer('failure_reported').notNull().default(0),
    sha256: text('sha256'),
  },
  (table) => [unique().on(table.source, table.author, table.name)],
);

// Per-user allow-list entries (legacy users_addresses). Two flavors: static
// IPv4 rows, and DynDNS hostname rows whose ipv4 holds the LAST RESOLVED
// address (null until the first successful resolution).
export const userAddresses = sqliteTable(
  'user_addresses',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    ipv4: text('ipv4'),
    checkBy: text('check_by', { enum: ['ipv4', 'hostname'] })
      .notNull()
      .default('ipv4'),
    hostname: text('hostname'),
  },
  (table) => [unique().on(table.username, table.ipv4), unique().on(table.username, table.hostname)],
);

// Graduated-response state machine per user (none -> alerted -> throttled);
// health transition tracking rides along to dedupe ServiceUnhealthy alerts.
export const fairUseState = sqliteTable('fair_use_state', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  level: text('level', { enum: ['none', 'alerted', 'throttled'] }).notNull(),
  signInState: text('sign_in_state', { enum: ['normal', 'flooding'] })
    .notNull()
    .default('normal'),
  healthState: text('health_state', { enum: ['healthy', 'unhealthy'] })
    .notNull()
    .default('healthy'),
  updatedAt: text('updated_at').notNull(),
});

// Append-only audit trail: every fair-use decision is traceable (locked
// decision 2026-07-23 — reversible AND audited).
export const fairUseEvents = sqliteTable(
  'fair_use_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    eventType: text('event_type').notNull(),
    detailJson: text('detail_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('fair_use_events_username_idx').on(table.username)],
);

// The component registry (KoBox successor of the legacy `services` table):
// what `kobox install` attempted, in which state it ended and why. `reason`
// carries skip/failure detail; a failed row re-enters the next plan.
export const components = sqliteTable('components', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  state: text('state', { enum: ['to_install', 'installed', 'failed', 'skipped'] }).notNull(),
  version: text('version'),
  reason: text('reason'),
  installedAt: text('installed_at'),
  updatedAt: text('updated_at').notNull(),
});

// Per-user overrides only; installation defaults live in composition.
export const fairUsePolicies = sqliteTable('fair_use_policies', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  egressLimitBps: integer('egress_limit_bps'),
  authRatePerHour: integer('auth_rate_per_hour'),
  throttleToBps: integer('throttle_to_bps'),
});

// Last cumulative meter reading per user — the delta basis for rates.
// What the disk held for a member the last time the privileged worker looked.
// One row per member, overwritten: this is a current reading, not a history.
// One row (id 1): the SMTP relay this box sends through. The password is
// sealed with the host public key, so this table never holds a usable secret.
// One row (id 1): the public FQDN and the contact address for certificates.
export const siteSettings = sqliteTable('site_settings', {
  id: integer('id').primaryKey(),
  domain: text('domain').notNull(),
  email: text('email').notNull(),
});

export const mailRelay = sqliteTable('mail_relay', {
  id: integer('id').primaryKey(),
  host: text('host').notNull(),
  port: integer('port').notNull(),
  user: text('user').notNull(),
  sealedPassword: text('sealed_password').notNull(),
});

// One public key per member: the credential a script on their own machine uses
// to drop torrent files in. Public by nature, so nothing here is sealed.
export const sshKeys = sqliteTable('ssh_keys', {
  username: text('username').primaryKey(),
  key: text('key').notNull(),
  addedAt: text('added_at').notNull(),
});

export const diskSamples = sqliteTable('disk_samples', {
  username: text('username').primaryKey(),
  usedBytes: integer('used_bytes').notNull(),
  sampledAt: text('sampled_at').notNull(),
});

// The last reading of the volume holding the members' homes: one row, replaced
// on every pass, since only the latest one is ever shown.
export const volumeSamples = sqliteTable('volume_samples', {
  id: integer('id').primaryKey(),
  freeBytes: integer('free_bytes').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  measuredAt: text('measured_at').notNull(),
});

export const usageSamples = sqliteTable('usage_samples', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  egressBytes: integer('egress_bytes').notNull(),
  ingressBytes: integer('ingress_bytes').notNull(),
  sampledAt: text('sampled_at').notNull(),
});

// Durable mail outbox (legacy `mails` queue): notifications land
// here and the scheduled send-mails job flushes them with typed backoff —
// a relay outage delays mail instead of losing it.
export const mails = sqliteTable(
  'mails',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    recipient: text('recipient').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    status: text('status', { enum: ['pending', 'sent', 'failed'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at').notNull(),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    sentAt: text('sent_at'),
  },
  (table) => [index('mails_status_next_attempt_idx').on(table.status, table.nextAttemptAt)],
);

// Upgrade ledger (§5.6 anti-GitHubRepoUpdate): every staged release leaves a
// truthful row; `current`/`previous` drive the rollback path.
export const releases = sqliteTable('releases', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ref: text('ref').notNull(),
  path: text('path').notNull().unique(),
  state: text('state', { enum: ['staged', 'current', 'previous', 'failed'] }).notNull(),
  createdAt: text('created_at').notNull(),
  switchedAt: text('switched_at'),
});

// The tokens members give to programs (Sonarr, Radarr, a script): one row per
// token, under the name the member chose. Only the sha256 is kept; the raw
// token exists on the page that issued it and nowhere else.
export const appTokens = sqliteTable(
  'app_tokens',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    issuedAt: text('issued_at').notNull(),
    lastUsedAt: text('last_used_at'),
  },
  (table) => [index('app_tokens_username').on(table.username)],
);

export const jobs = sqliteTable('jobs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type').notNull(),
  payloadJson: text('payload_json').notNull(),
  status: text('status', { enum: ['pending', 'running', 'done', 'failed'] })
    .notNull()
    .default('pending'),
  error: text('error'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(datetime('now'))`),
});

// Portal login credentials (Phase 6): the same crypt sha512 hash the system
// account gets, written by the root worker on create-user/change-password.
// Replaces the shared nginx Basic Auth of the legacy portal.
export const portalCredentials = sqliteTable('portal_credentials', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  // null for an invited member who has not chosen a password yet
  passwordHash: text('password_hash'),
  role: text('role', { enum: ['admin', 'user'] })
    .notNull()
    .default('user'),
  // Phase 7: a migrated user starts with a temporary password and must set a
  // new one at first login before the portal grants any other access.
  mustChangePassword: integer('must_change_password').notNull().default(0),
  // Retired: app tokens live in app_tokens, one row each. Kept, emptied by the
  // migration, so the release before can still boot against this database.
  appTokenHash: text('app_token_hash'),
  // en | fr, null meaning the member never chose and gets English
  language: text('language'),
  // two-step sign-in: the confirmed secret and the step of the last code
  // accepted, and a secret shown but not yet confirmed
  twoStepSecret: text('two_step_secret'),
  twoStepLastStep: integer('two_step_last_step'),
  twoStepPending: text('two_step_pending'),
  updatedAt: text('updated_at').notNull(),
});

// Server-side sessions; `id` is the sha256 of the cookie token, never the
// token itself.
export const portalSessions = sqliteTable(
  'portal_sessions',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull(),
    csrfToken: text('csrf_token').notNull(),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    awaitingCode: integer('awaiting_code').notNull().default(0),
  },
  (table) => [index('portal_sessions_username_idx').on(table.username)],
);

// Portal login throttle state (5 failures -> timed lock); fail2ban reads the
// journald log line, this table backs the in-app lockout.
export const loginAttempts = sqliteTable('login_attempts', {
  username: text('username').primaryKey(),
  failures: integer('failures').notNull().default(0),
  lockedUntil: text('locked_until'),
});

// What the worker last saw in each user's completed downloads. The portal reads
// this instead of the filesystem, which is what lets it keep ProtectHome=yes.
export const mediaFiles = sqliteTable(
  'media_files',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    path: text('path').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    indexedAt: text('indexed_at').notNull(),
  },
  (table) => [unique().on(table.username, table.path)],
);

// The last journal excerpt captured for a unit, one row per unit. Replaced on
// each capture: this is a diagnostic snapshot, not an archive.
export const serviceLogs = sqliteTable('service_logs', {
  unit: text('unit').primaryKey(),
  content: text('content').notNull(),
  capturedAt: text('captured_at').notNull(),
});

// What apt reports as upgradable, as a single replaced snapshot.
export const packageSnapshot = sqliteTable('package_snapshot', {
  id: integer('id').primaryKey(),
  listing: text('listing').notNull(),
  upgradableCount: integer('upgradable_count').notNull(),
  checkedAt: text('checked_at').notNull(),
});

// Link measurements, kept as a series: one figure says little, a drift over
// weeks says the connection is degrading.
export const speedtests = sqliteTable('speedtests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  downloadBps: integer('download_bps').notNull(),
  uploadBps: integer('upload_bps').notNull(),
  latencyMs: integer('latency_ms').notNull(),
  server: text('server').notNull(),
  measuredAt: text('measured_at').notNull(),
});

// Where one member's finished downloads are copied to. One row per member —
// the legacy kept the same thing in a single-row `ident` table per user.
//
// The password is stored SEALED with the host RSA key and nothing here can open
// it: that takes the private half, which only the root worker reads.
export const syncDestinations = sqliteTable('sync_destinations', {
  username: text('username').primaryKey(),
  host: text('host').notNull(),
  port: integer('port').notNull(),
  account: text('account').notNull(),
  sealedPassword: text('sealed_password').notNull(),
  path: text('path').notNull(),
  // 0 means "everything waiting", as it did in the legacy
  batchSize: integer('batch_size').notNull().default(0),
  placement: text('placement').notNull().default('beside-the-others'),
  // the hour of day the "send it a bit later" folders go out
  sendHour: integer('send_hour').notNull().default(2),
  // when the member hears by mail about a transfer: never, failures, every
  transferMails: text('transfer_mails').notNull().default(DEFAULT_TRANSFER_MAILS),
  // what the last "test it now" concluded, so the page can show it back
  lastCheckOk: integer('last_check_ok'),
  lastCheckAt: text('last_check_at'),
  lastCheckDetail: text('last_check_detail'),
  // how many failed transfers that check put back in the queue, when any
  lastCheckRequeued: integer('last_check_requeued'),
  // the identity the machine presented on the last contact, a check or a
  // transfer: a copy, for the page, of what the member's known_hosts file
  // (authoritative, see KnownHosts) recorded
  knownHostFingerprint: text('known_host_fingerprint'),
  // when the hourly scheduled pass last took the member on, on the box's own
  // clock: "YYYY-MM-DD HH" (see WallClockHour)
  lastScheduledPass: text('last_scheduled_pass'),
});

// One finished download on its way to a member's own machine. The legacy kept
// the same thing in a per-user `list` table, driven from bash.
export const syncTransfers = sqliteTable(
  'sync_transfers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    label: text('label').notNull(),
    source: text('source').notNull(),
    state: text('state', { enum: ['waiting', 'sending', 'sent', 'failed'] }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    queuedAt: text('queued_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    // the same download must not queue twice: rTorrent can fire finished more
    // than once for one torrent, and the legacy happily stacked duplicates
    unique().on(table.username, table.source),
    index('sync_transfers_state_idx').on(table.username, table.state),
  ],
);

// A member's single-use links to choose their password (invitation or reset).
// Only the sha256 of the token is kept: a database read yields no usable link.
export const passwordLinks = sqliteTable('password_links', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull(),
  purpose: text('purpose', { enum: ['invitation', 'reset'] }).notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: text('expires_at').notNull(),
  usedAt: text('used_at'),
  issuedAt: text('issued_at').notNull(),
});


// What a torrent must have given back before a member may clean it away: one
// rule for the whole box, one row once an admin set it. No row means the
// domain default applies. The ratio is kept in thousandths, as an integer.
export const seedRule = sqliteTable('seed_rule', {
  id: integer('id').primaryKey(),
  ratioMilli: integer('ratio_milli').notNull(),
  days: integer('days').notNull(),
});

// When each member's cleanup snapshot was last taken, one row per member. It is
// kept apart from the candidates so that "taken, nothing to clean" (a row here,
// no candidate) differs from "never taken" (no row at all). The hourly pass
// writes it as root; the portal only reads it. The rule the pass judged by is
// kept with it, the ratio in thousandths: no ratio means only the days counted.
export const cleanupSnapshots = sqliteTable('cleanup_snapshots', {
  username: text('username').primaryKey(),
  takenAt: text('taken_at').notNull(),
  ruleRatioMilli: integer('rule_ratio_milli'),
  ruleDays: integer('rule_days').notNull(),
  ruleAtMostDays: integer('rule_at_most_days'),
  // the folders set apart when it was taken, as JSON: the snapshot is a cache
  // replaced as a whole every hour, never queried by folder
  ruleFolders: text('rule_folders').notNull().default('[]'),
});

// The torrents a member could delete in their latest snapshot, replaced as a
// whole each time the snapshot is taken.
export const cleanupCandidates = sqliteTable(
  'cleanup_candidates',
  {
    username: text('username')
      .notNull()
      .references(() => cleanupSnapshots.username, { onDelete: 'cascade' }),
    infoHash: text('info_hash').notNull(),
    name: text('name').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    ratioMilli: integer('ratio_milli').notNull(),
    finishedAt: text('finished_at').notNull(),
    path: text('path').notNull(),
    // the folder it sat in, which picked the rule that judged it
    label: text('label'),
    reason: text('reason', { enum: ['seeded', 'alreadySent'] }).notNull(),
  },
  (table) => [unique().on(table.username, table.infoHash)],
);

// The latest cleanup report of each member for each trigger: one they asked
// for, one the automatic run did, so a cleanup by hand does not hide from the
// home what KoBox deleted on its own.
export const cleanupReports = sqliteTable(
  'cleanup_reports',
  {
    username: text('username').notNull(),
    trigger: text('trigger', { enum: CLEANUP_TRIGGERS }).notNull(),
    reportJson: text('report_json').notNull(),
    at: text('at').notNull(),
  },
  (table) => [unique().on(table.username, table.trigger)],
);

// What each member chose for their space, and whether the hourly pass already
// warned them during the climb they are in. No row reads as automatic cleanup
// off, never warned and the box's seed rule. The root worker writes it; the
// portal only reads it.
export const spacePreferences = sqliteTable('space_preferences', {
  username: text('username').primaryKey(),
  automatic: text('automatic', { enum: AUTOMATIC_CLEANUPS }).notNull().default('off'),
  automaticTiming: text('automatic_timing', { enum: CLEANUP_TIMINGS })
    .notNull()
    .default('whenSpaceRunsShort'),
  warned: integer('warned').notNull().default(0),
  // the member's own seed rule: no days means the box's rule, no ratio with
  // days means only the days count
  ownRuleRatioMilli: integer('own_rule_ratio_milli'),
  ownRuleDays: integer('own_rule_days'),
  // the most days their own rule keeps a torrent, ratio reached or not
  ownRuleAtMostDays: integer('own_rule_at_most_days'),
});

// The folders a member set apart from their usual seed rule, each with its own.
export const folderSeedRules = sqliteTable(
  'folder_seed_rules',
  {
    username: text('username').notNull(),
    label: text('label').notNull(),
    ratioMilli: integer('ratio_milli'),
    days: integer('days').notNull(),
    atMostDays: integer('at_most_days'),
    // who empties it: the member by hand, or Sonarr and Radarr (FolderFeed)
    feed: text('feed', { enum: ['byHand', 'importer'] }).notNull().default('byHand'),
  },
  (table) => [primaryKey({ columns: [table.username, table.label] })],
);

// The downloads each member's hash queue held stalled at the last pass,
// replaced as a whole by every pass: one seen stalled twice is restarted.
export const stalledHashChecks = sqliteTable(
  'stalled_hash_checks',
  {
    username: text('username').notNull(),
    infoHash: text('info_hash').notNull(),
  },
  (table) => [unique().on(table.username, table.infoHash)],
);

// The downloads KoBox paused because their member's space was full, replaced
// as a whole by every pass: only these are started again once there is room.
export const pausedDownloads = sqliteTable(
  'paused_downloads',
  {
    username: text('username').notNull(),
    infoHash: text('info_hash').notNull(),
  },
  (table) => [unique().on(table.username, table.infoHash)],
);
