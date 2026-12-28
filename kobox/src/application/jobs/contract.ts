import { z } from 'zod';
import { ROLES } from '../../domain/portal/Role.js';
import { AUTOMATIC_CLEANUPS } from '../../domain/space/AutomaticCleanup.js';
import { CLEANUP_TRIGGERS } from '../../domain/space/CleanupReport.js';
import { CLEANUP_TIMINGS } from '../../domain/space/CleanupTiming.js';
import { SEED_RULE_LIMITS } from '../../domain/space/SeedRule.js';
import { HOST_KEY_TRUSTS } from '../../domain/sync/HostKeyTrust.js';
import { IPV4_PATTERN } from '../../domain/shared/IpAddress.js';
import { INFO_HASH_PATTERN } from '../../domain/torrent/InfoHash.js';
import { LABEL_PATTERN } from '../../domain/torrent/Label.js';
import { EMAIL_PATTERN } from '../../domain/user/EmailAddress.js';
import { USERNAME_PATTERN, Username } from '../../domain/user/Username.js';

// The privilege boundary: the unprivileged side enqueues one of these closed
// job types; the root worker re-parses (defense in depth) and reconstructs
// Value Objects, which stay authoritative over these wire-level checks.

export const JOB_TYPES = [
  'create-user',
  'delete-user',
  'change-password',
  'set-user-quota',
  'set-user-role',
  'sample-disk-usage',
  'apply-mail-relay',
  'set-ssh-key',
  'remove-ssh-key',
  'suspend-user',
  'resume-user',
  'provision-rtorrent',
  'restart-rtorrent',
  'deprovision-rtorrent',
  'render-rtorrent-config',
  'add-watch-dir',
  'remove-watch-dir',
  'rename-watch-dir',
  'set-category-sync-mode',
  'check-sync-destination',
  'send-pending-transfers',
  'queue-folder-backlog',
  'requeue-transfer',
  'set-sync-disabled',
  'set-allow-public-tracker',
  'set-recycling',
  'torrent-event',
  'run-finished-scripts',
  'discover-tracker',
  'fetch-tracker-cert',
  'renew-tracker-certs',
  'mark-tracker-dead',
  'import-blocklist-catalog',
  'update-blocklists',
  'render-whitelist',
  'render-blocklist-filters',
  'set-blocklist-enabled',
  'add-user-address',
  'remove-user-address',
  'apply-firewall',
  'render-fail2ban',
  'add-user-hostname',
  'remove-user-hostname',
  'resolve-dyndns',
  'render-openvpn',
  'provision-vpn-user',
  'deprovision-vpn-user',
  'evaluate-fair-use',
  'send-mails',
  'run-backup',
  'run-speedtest',
  'restart-service',
  'capture-service-log',
  'check-package-updates',
  'apply-package-updates',
  'report-nightly-upgrades',
  'announce-restart',
  'index-media',
  'restart-stalled-hash-checks',
  'pause-downloads-when-full',
  'apply-ipset',
  'set-fair-use-override',
  'render-rutorrent-users',
  'render-nfs-exports',
  'clean-up-space',
  'set-automatic-cleanup',
  'set-seed-rule',
  'set-own-seed-rule',
  'reserve-member-ports',
  'set-folder-seed-rule',
  'remove-folder-seed-rule',
  'render-rtorrent-configs',
] as const;

export type JobType = (typeof JOB_TYPES)[number];

// Jobs that last as long as a member's own script or connection makes them last.
// They run beside the queue, so nobody else's work waits for them.
export const MEMBER_PACED_JOBS = [
  'send-pending-transfers',
  'run-finished-scripts',
] as const satisfies readonly JobType[];

// Who takes a job: the box handles its own one by one, in order; the
// member-paced ones run beside, one at a time for each member.
export type JobLane = 'box' | 'member-paced';

const usernameField = z
  .string()
  .regex(USERNAME_PATTERN)
  .refine((raw) => !Username.RESERVED.includes(raw), { message: 'reserved username' });
// A member's password, sealed by the portal with the host public key (base64
// RSA-OAEP). The smallest block that key could produce, RSA-2048, is already 344
// characters, while a password is at most 100: a plaintext cannot pass for one.
// The queue erases it once the worker has claimed the job.
const SEALED_BLOCK_MIN_LENGTH = 344;
const sealedPasswordField = z
  .string()
  .min(SEALED_BLOCK_MIN_LENGTH)
  .max(4096)
  .regex(/^[A-Za-z0-9+/=]+$/);

const usernameOnly = z.strictObject({ username: usernameField });
const labelField = z.string().regex(LABEL_PATTERN);
const infoHashField = z.string().regex(INFO_HASH_PATTERN);
// One cleanup job carries at most this many torrents: enough for a member who
// picks a whole page, small enough to keep a queued row readable.
export const CLEANUP_MAX_TORRENTS = 500;
// A seed rule's bounds, the box's and a member's alike, mirror the domain's.
const seedRuleRatio = z.number().min(SEED_RULE_LIMITS.ratio.min).max(SEED_RULE_LIMITS.ratio.max);
const seedRuleDays = z
  .number()
  .int()
  .min(SEED_RULE_LIMITS.days.min)
  .max(SEED_RULE_LIMITS.days.max);
// a rule a member sets: the ratio null when only the days count, the most
// days kept absent when a torrent may stay as long as the rule is not met
const memberSeedRule = z.strictObject({
  ratio: seedRuleRatio.nullable(),
  days: seedRuleDays,
  atMostDays: seedRuleDays.optional(),
});
// Paths from rtorrent hooks: absolute, no traversal. The worker enforces the
// stronger invariant (must live under the owning user's home) in
// HandleTorrentEvent before any path is read or stored.
const absolutePathField = z
  .string()
  .min(1)
  .refine((raw) => raw.startsWith('/') && !raw.split('/').includes('..'), {
    message: 'path must be absolute without ..',
  });

// Wire-level mirror of TrackerHost (the VO stays authoritative in the
// worker): ≥2 labels, label charset, no leading dash — the §5.1 shape cannot
// even be enqueued.
const TRACKER_HOST_LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
const trackerHostField = z
  .string()
  .max(253)
  .regex(new RegExp(`^${TRACKER_HOST_LABEL}(\\.${TRACKER_HOST_LABEL})+$`, 'i'));
const announceUrlField = z
  .string()
  .max(2048)
  .regex(/^(https?|udp):\/\/\S+$/i);
const isoDateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ipv4Field = z.string().regex(IPV4_PATTERN);
const userAddressPayload = z.strictObject({ username: usernameField, ipv4: ipv4Field });
// Wire-level mirror of DynDnsHost (the VO stays authoritative in the worker):
// same shell-safe FQDN shape as trackers, minus IPv4 literals.
const dynDnsHostField = z
  .string()
  .max(253)
  .regex(new RegExp(`^${TRACKER_HOST_LABEL}(\\.${TRACKER_HOST_LABEL})+$`, 'i'))
  .refine((raw) => !/^\d+\.\d+\.\d+\.\d+$/.test(raw), {
    message: 'IPv4 literal, use add-user-address instead',
  });
const userHostnamePayload = z.strictObject({ username: usernameField, hostname: dynDnsHostField });

// A create-user job queued before the account type was retired still carries
// `accountType` in its stored payload. The key meant nothing to provisioning,
// so it is dropped before the strict check rather than quarantining the job.
function withoutRetiredAccountType(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !('accountType' in raw)) {
    return raw;
  }
  const payload: Record<string, unknown> = { ...raw };
  delete payload.accountType;
  return payload;
}

// A sealed password is needed exactly once, by the worker that claims the job.
// The row that stays in the jobs table afterwards, and every backup of it, must
// not keep it: the queue stores this instead once the job is claimed.
export function payloadAfterClaim(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null || !('sealedPassword' in payload)) {
    return payload;
  }
  const kept: Record<string, unknown> = { ...payload };
  delete kept.sealedPassword;
  return kept;
}

export const jobPayloadSchemas = {
  'create-user': z.preprocess(
    withoutRetiredAccountType,
    z.strictObject({
      username: usernameField,
      // case-insensitive on the wire; EmailAddress normalizes to lowercase
      email: z.string().regex(new RegExp(EMAIL_PATTERN.source, 'i')),
      quotaBytes: z.number().int().nonnegative(),
      proxyPort: z.number().int().min(1).max(65535),
      // absent for an invited member, who chooses it through their link
      sealedPassword: sealedPasswordField.optional(),
      // portal capability level; provisioning is identical either way
      role: z.enum(ROLES).default('user'),
    }),
  ),
  'delete-user': usernameOnly,
  'change-password': z.strictObject({
    username: usernameField,
    sealedPassword: sealedPasswordField,
  }),
  // GiB, the unit the operator types and the one the form shows. The domain
  // turns it into a Quota; the payload stays a plain number so a queued job is
  // readable months later.
  'set-user-quota': z.strictObject({ username: usernameField, quotaGib: z.number().int().positive() }),
  'set-user-role': z.strictObject({ username: usernameField, role: z.enum(ROLES) }),
  'sample-disk-usage': z.strictObject({}),
  // deliberately empty: the relay password never transits the jobs table
  'apply-mail-relay': z.strictObject({}),
  // the key is public by nature: nothing here is a secret, and the domain
  // refuses anything that is not a bare key line
  'set-ssh-key': z.strictObject({ username: usernameField, key: z.string().min(32).max(1024) }),
  'remove-ssh-key': usernameOnly,
  'suspend-user': usernameOnly,
  'resume-user': usernameOnly,
  'provision-rtorrent': usernameOnly,
  'deprovision-rtorrent': usernameOnly,
  'render-rtorrent-config': usernameOnly,
  'add-watch-dir': z.strictObject({ username: usernameField, label: labelField }),
  'remove-watch-dir': z.strictObject({ username: usernameField, label: labelField }),
  'queue-folder-backlog': z.strictObject({ username: usernameField, label: labelField }),
  'rename-watch-dir': z.strictObject({
    username: usernameField,
    label: labelField,
    to: labelField,
  }),
  // a check that does not say may not accept a changed identity (see HostKeyTrust)
  'check-sync-destination': z.strictObject({
    username: usernameField,
    trust: z.enum(HOST_KEY_TRUSTS).default('keep-recorded'),
  }),
  // no username: the scheduled pass takes on whoever's hour has come. With one,
  // it is the "send it straight away" folders of that member.
  'send-pending-transfers': z.strictObject({ username: usernameField.optional() }),
  'requeue-transfer': z.strictObject({ username: usernameField, id: z.number().int().positive() }),
  'set-category-sync-mode': z.strictObject({
    username: usernameField,
    label: labelField,
    mode: z.enum(['off', 'scheduled', 'immediate']),
  }),
  'set-sync-disabled': z.strictObject({ username: usernameField, disabled: z.boolean() }),
  'set-allow-public-tracker': z.strictObject({ username: usernameField, allowed: z.boolean() }),
  'set-recycling': z.strictObject({
    username: usernameField,
    mode: z.enum(['none', 'copy', 'hardlink']),
  }),
  'torrent-event': z.strictObject({
    username: usernameField,
    event: z.enum(['inserted_new', 'finished', 'erased']),
    isPrivate: z.boolean().optional(),
    infoHash: infoHashField,
    name: z.string().min(1).optional(),
    directory: absolutePathField.optional(),
    basePath: absolutePathField.optional(),
    torrentFile: absolutePathField.optional(),
    label: labelField.optional(),
  }),
  // what the member's own scripts are told about a finished download; empty when
  // rTorrent did not say
  'run-finished-scripts': z.strictObject({
    username: usernameField,
    basePath: z.string(),
    directory: z.string(),
    label: z.string(),
    name: z.string(),
  }),
  'discover-tracker': z.strictObject({
    url: announceUrlField,
    privacy: z.enum(['public', 'private']),
  }),
  'fetch-tracker-cert': z.strictObject({ host: trackerHostField }),
  'renew-tracker-certs': z.strictObject({ today: isoDateField }),
  'mark-tracker-dead': z.strictObject({ host: trackerHostField }),
  'import-blocklist-catalog': z.strictObject({}),
  'update-blocklists': z.strictObject({}),
  'render-whitelist': z.strictObject({}),
  'render-blocklist-filters': z.strictObject({ username: usernameField.optional() }),
  'set-blocklist-enabled': z.strictObject({
    source: z.enum(['iblocklist', 'personal']),
    author: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    enabled: z.boolean(),
  }),
  'add-user-address': userAddressPayload,
  'remove-user-address': userAddressPayload,
  'apply-firewall': z.strictObject({}),
  'render-fail2ban': z.strictObject({}),
  'add-user-hostname': userHostnamePayload,
  'remove-user-hostname': userHostnamePayload,
  'resolve-dyndns': z.strictObject({}),
  'render-openvpn': z.strictObject({}),
  'provision-vpn-user': usernameOnly,
  'deprovision-vpn-user': usernameOnly,
  'evaluate-fair-use': z.strictObject({}),
  'send-mails': z.strictObject({}),
  'run-backup': z.strictObject({}),
  // operator-triggered only: it saturates the link, so nothing schedules it
  'run-speedtest': z.strictObject({}),
  // the unit name is re-validated against the closed set in the worker
  'restart-service': z.strictObject({ service: z.string().min(1).max(64) }),
  'capture-service-log': z.strictObject({ service: z.string().min(1).max(64) }),
  'check-package-updates': z.strictObject({}),
  // deliberately separate from the check: applying is the action with consequences
  'apply-package-updates': z.strictObject({}),
  // tells the operator what Debian's unattended upgrades did overnight
  'report-nightly-upgrades': z.strictObject({}),
  'announce-restart': z.strictObject({}),
  // refresh what each user has in their completed downloads
  'index-media': z.strictObject({}),
  // restart what each member's rTorrent left in a stalled hash queue
  'restart-stalled-hash-checks': z.strictObject({}),
  // pause the downloads of each member whose space is full, resume them once
  // there is room again
  'pause-downloads-when-full': z.strictObject({}),
  'apply-ipset': z.strictObject({}),
  // per-user fair-use budget override: absent = untouched, null = clear,
  // number = set (bits/s for the bandwidth fields)
  'set-fair-use-override': z.strictObject({
    username: usernameField,
    egressLimitBps: z.number().int().positive().nullable().optional(),
    authRatePerHour: z.number().int().positive().nullable().optional(),
    throttleToBps: z.number().int().positive().nullable().optional(),
  }),
  // self-service restart (replaces the legacy setuid helper)
  'restart-rtorrent': usernameOnly,
  'render-rutorrent-users': z.strictObject({}),
  'render-nfs-exports': z.strictObject({}),
  // the kernel's reserved ports, re-rendered from the ports ledger
  'reserve-member-ports': z.strictObject({}),
  // every member's rTorrent rendered again, for the build this release pins
  'render-rtorrent-configs': z.strictObject({}),
  // the torrents a member checked: the worker judges each one again before
  // deleting it, so the list is a wish, not an order
  'clean-up-space': z.strictObject({
    username: usernameField,
    infoHashes: z.array(infoHashField).min(1).max(CLEANUP_MAX_TORRENTS),
    // absent from a job queued before automatic cleanup: the member asked
    trigger: z.enum(CLEANUP_TRIGGERS).default('member'),
  }),
  // what KoBox may delete on its own, and when: once the member passes 90 %,
  // or as soon as their rule allows
  'set-automatic-cleanup': z.strictObject({
    username: usernameField,
    scope: z.enum(AUTOMATIC_CLEANUPS),
    // absent from a job queued before the member could choose when
    timing: z.enum(CLEANUP_TIMINGS).default('whenSpaceRunsShort'),
  }),
  // the box-wide rule an admin set: what a torrent gives back, over how long
  'set-seed-rule': z.strictObject({ ratio: seedRuleRatio, days: seedRuleDays }),
  // the rule a member set for their own torrents, the ratio null when only
  // the days count; no rule at all takes them back to the box's
  'set-own-seed-rule': z.strictObject({
    username: usernameField,
    rule: memberSeedRule.nullable(),
  }),
  // a folder a member set apart from their usual rule, with its own
  'set-folder-seed-rule': z.strictObject({
    username: usernameField,
    label: labelField,
    rule: memberSeedRule,
    // who empties it (FolderFeed); absent: the member, by hand
    feed: z.enum(['byHand', 'importer']).optional(),
  }),
  // a folder put back under the member's usual rule
  'remove-folder-seed-rule': z.strictObject({ username: usernameField, label: labelField }),
} satisfies Record<JobType, z.ZodType>;

export type JobPayload<T extends JobType> = z.infer<(typeof jobPayloadSchemas)[T]>;

export type Job = {
  [T in JobType]: { readonly type: T; readonly payload: JobPayload<T> };
}[JobType];

export class UnknownJobTypeError extends Error {
  constructor(raw: string) {
    super(`unknown job type ${JSON.stringify(raw)}`);
    this.name = 'UnknownJobTypeError';
  }
}

function isJobType(raw: string): raw is JobType {
  return (JOB_TYPES as readonly string[]).includes(raw);
}

export function parseJob(rawType: string, rawPayload: unknown): Job {
  if (!isJobType(rawType)) {
    throw new UnknownJobTypeError(rawType);
  }
  const payload = jobPayloadSchemas[rawType].parse(rawPayload);
  return { type: rawType, payload } as Job;
}
