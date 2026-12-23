import { CronSchedule } from './CronSchedule.js';

export interface ScheduledJob {
  readonly schedule: CronSchedule;
  readonly command: string;
}

const SUBCOMMAND_PATTERN = /^[a-z0-9-]+$/;

function entry(schedule: string, command: string): ScheduledJob {
  // Stryker disable next-line BlockStatement: every entry of the constant table passes the guard, so no test can reach the throw
  if (!SUBCOMMAND_PATTERN.test(command)) {
    // Stryker disable next-line StringLiteral: unreachable with the constant table, as above
    throw new Error(`unsafe scheduler subcommand ${JSON.stringify(command)}`);
  }
  return { schedule: CronSchedule.parse(schedule), command };
}

// Functional parity with the legacy 26-line root cron.
// Every entry but weekly-maintenance ENQUEUES a typed job (kobox <subcommand>);
// the root worker stays the privileged executor. Entries the legacy needed but KoBox
// does not: per-user rtorrent status + dnscrypt check (systemd Restart=),
// PeerGuardian (retired for ipset), LetsEncrypt renew (certbot.timer),
// GitHubRepoUpdate/UpgradeMe (the Tuesday weekly-maintenance window),
// PaymentReminder (billing out of v1), jobs-check watchdog (systemd).
export const SCHEDULED_JOBS: readonly ScheduledJob[] = [
  entry('*/5 * * * *', 'resolve-dyndns'),
  entry('*/5 * * * *', 'send-mails'),
  entry('*/5 * * * *', 'evaluate-fair-use'),
  entry('0 */6 * * *', 'update-blocklists'),
  entry('10 0 * * *', 'renew-tracker-certs'),
  entry('30 5 * * *', 'run-backup'),
  // files also appear and vanish over SFTP, outside any KoBox event
  entry('*/15 * * * *', 'index-media'),
  // the portal runs non-root and cannot read another account's quota, so the
  // privileged worker looks and writes the answer down for it
  entry('20 * * * *', 'sample-disk-usage'),
  // what apt still considers upgradable once the night is over. Debian's own
  // unattended-upgrades installs them at 04:30 (component unattended-upgrades);
  // the portal's button stays for anything it held back.
  entry('40 5 * * *', 'check-package-updates'),
  // hourly, so a long night is reported once it has ended, whatever its hour
  entry('15 * * * *', 'report-nightly-upgrades'),
  // Monday evening: when Debian awaits a restart, the members hear it comes
  // the next morning. Tuesday 05:00 the window (run inline, not enqueued: it
  // restarts the worker) moves KoBox to its newest green release and
  // restarts the box if the members were told.
  entry('0 18 * * 1', 'announce-restart'),
  entry('0 5 * * 2', 'weekly-maintenance'),
  // hourly, and each pass takes on only the members whose chosen hour has come.
  // MySB wrote a cron line into every member's own crontab to give them that
  // choice; the choice survives, the crontab writing does not.
  entry('5 * * * *', 'send-pending-transfers'),
  // rTorrent 0.9.8 can leave a download waiting in a hash queue where nothing
  // is checked; the second pass that still sees it there restarts it
  entry('*/10 * * * *', 'restart-stalled-hash-checks'),
  // rTorrent writing past a member's allowance is killed within seconds and
  // restarted only to be killed again: a full space has its downloads paused
  entry('*/2 * * * *', 'pause-downloads-when-full'),
];

// What changes the box on its own once a week, and goes with the nightly
// updates when an operator switches automatic updates off.
export const WEEKLY_WINDOW: ReadonlySet<string> = new Set(['announce-restart', 'weekly-maintenance']);

// When a subcommand runs, as the table above has it.
export function scheduleOf(command: string): CronSchedule | undefined {
  return SCHEDULED_JOBS.find((job) => job.command === command)?.schedule;
}
