import type { SecurityEvent, ServiceUnhealthy } from '../../domain/security/events.js';
import type { DownloadsPausedForFullSpace, SpaceEvent } from '../../domain/space/events.js';
import { QuotaPressure } from '../../domain/space/QuotaPressure.js';
import type { TrackerEvent } from '../../domain/tracker/events.js';
import type { UserEvent } from '../../domain/user/events.js';
import type { KoboxUpgradeHeldBack, MaintenanceEvent } from '../../domain/maintenance/events.js';

export type AnyDomainEvent =
  | UserEvent
  | TrackerEvent
  | SecurityEvent
  | SpaceEvent
  | MaintenanceEvent;

export interface FormattedEvent {
  readonly title: string;
  readonly body: string;
  readonly priority: 'default' | 'high';
}

export interface NotificationChannel {
  send(message: FormattedEvent): Promise<void>;
}

// Where and when it happened, for a message read hours later on a phone: which
// box, the page to open, and the time in UTC ('YYYY-MM-DD HH:MM:SS').
export interface NotificationContext {
  readonly box: string;
  readonly portalUrl: string;
  readonly at: string;
}

interface Notice {
  readonly title: string;
  // what happened and what it changed, one fact per line
  readonly facts: readonly string[];
  // what an admin may want to do about it, when anything
  readonly todo?: string;
  // the portal page that shows it, from the portal root
  readonly page: string;
  readonly priority: 'default' | 'high';
}

function mbit(bps: number): string {
  return `${String(Math.round(bps / 1_000_000))} Mbit/s`;
}

function member(username: string): string {
  return `/admin/users/${username}`;
}

// a commit as a person reads it: the first eight characters of its sha
function short(sha: string): string {
  return sha.slice(0, 8);
}

function gib(bytes: number): string {
  return `${String(Math.round(bytes / 1024 ** 3))} GiB`;
}

// What stopped a member's rTorrent, and so what an admin can do about it: a
// full space and a crash loop are both beyond a restart.
function serviceUnhealthyNotice(event: ServiceUnhealthy): Notice {
  const { username, restarts, fullSpace } = event;
  const facts = [
    restarts === undefined
      ? event.detail
      : `rTorrent for ${username} keeps crashing: systemd restarted it on its own ${String(restarts)} times.`,
    ...(fullSpace === undefined
      ? []
      : [
          `Their space is full: ${gib(fullSpace.usedBytes)} used of ${gib(fullSpace.allowanceBytes)}.`,
          'rTorrent is killed each time it writes past their allowance.',
        ]),
  ];
  if (fullSpace !== undefined) {
    return {
      title: `rTorrent keeps crashing for ${username}`,
      facts,
      todo: 'Restarting it will not help. Free some of their space, or raise their allowance on their page.',
      page: member(username),
      priority: 'high',
    };
  }
  if (restarts !== undefined) {
    return {
      title: `rTorrent keeps crashing for ${username}`,
      facts,
      todo: 'Read its log on the health page: restarting it by hand will not stop a crash it keeps running into.',
      page: '/admin/health',
      priority: 'high',
    };
  }
  return {
    title: `Service unhealthy for ${username}`,
    facts,
    todo: 'Restart it from the health page or the member page; the service log is there too.',
    page: '/admin/health',
    priority: 'high',
  };
}

// KoBox stopped a full member's downloads before rTorrent got killed for
// writing past the allowance: nothing is broken, so it waits for the admin
// rather than paging them.
function downloadsPausedNotice(event: DownloadsPausedForFullSpace): Notice {
  const { username, paused } = event;
  const downloads = paused === 1 ? '1 download' : `${String(paused)} downloads`;
  return {
    title: `Downloads paused for ${username}: space full`,
    facts: [
      `KoBox paused ${downloads} of ${username}; their finished torrents keep seeding.`,
      `Their space is full: ${gib(event.usedBytes)} used of ${gib(event.allowanceBytes)}.`,
      'They were mailed, with the link to their cleanup page.',
    ],
    todo: `Nothing if they clean up: their downloads start again once they are back under ${String(QuotaPressure.criticalPercent())} %. Raise their allowance on their page if they need more room.`,
    page: member(username),
    priority: 'default',
  };
}

// One message per event type, and no default: a new event that arrives here
// without its own words fails to compile instead of mailing its bare name.
function heldBackNotice(event: KoboxUpgradeHeldBack): Notice {
  switch (event.reason) {
    case 'ci-not-passed':
      return {
        title: `KoBox ${short(event.sha)} waits for its CI`,
        facts: [
          `The newest release, ${short(event.sha)}, has not passed every CI check yet: KoBox stays where it is this week.`,
        ],
        page: '/admin/health',
        priority: 'default',
      };
    case 'not-enough-space':
      return {
        title: `KoBox ${short(event.sha)} not installed: the disk is too full`,
        facts: [
          `A release is built beside the running one, and less than 30 GiB is free: ${short(event.sha)} was not built.`,
        ],
        todo: 'Free some space on the box; the next Tuesday window tries again.',
        page: '/admin/health',
        priority: 'high',
      };
    case 'rolled-back':
      return {
        title: `KoBox ${short(event.sha)} not installed again`,
        facts: [
          `An earlier Tuesday window installed ${short(event.sha)}, found the box broken and went back: KoBox waits for a newer release.`,
        ],
        page: '/admin/health',
        priority: 'default',
      };
    case 'release-unknown':
      return {
        title: 'KoBox could not look up its newest release',
        facts: [
          'GitHub did not say which release is the newest, so KoBox stays where it is this week:',
          event.detail,
        ],
        page: '/admin/health',
        priority: 'default',
      };
  }
}

function noticeOf(event: AnyDomainEvent): Notice {
  switch (event.type) {
    case 'UserCreated':
      return {
        title: `New member: ${event.username}`,
        facts: [
          `An account was created for ${event.username}: system account, rTorrent instance, home with its quota, and a VPN profile.`,
          'An invited member chooses their password through the link they were mailed; until then nobody can sign in as them.',
        ],
        page: member(event.username),
        priority: 'default',
      };
    case 'UserDeleted':
      return {
        title: `Member deleted: ${event.username}`,
        facts: [
          `The account of ${event.username} is gone, with their home and every file in it.`,
          'Also removed: their rTorrent instance, their VPN certificate (revoked), their Samba and Nextcloud logins and their password links.',
        ],
        page: '/admin/users',
        priority: 'default',
      };
    case 'PasswordChanged':
      return {
        title: `Password changed: ${event.username}`,
        facts: [
          `The password of ${event.username} changed; it applies to the portal, SFTP, Samba and Nextcloud.`,
          'Their open portal sessions were signed out and their app tokens revoked: programs using them (Sonarr, Radarr) need new ones.',
        ],
        todo: 'If neither they nor an admin did this, suspend the account from their page.',
        page: member(event.username),
        priority: 'default',
      };
    case 'PasswordResetRequested':
      return {
        title: `New password asked: ${event.username}`,
        facts: [
          `Someone asked for a new password for ${event.username} from the sign-in page; a link went to the address on their account.`,
          'Their current password keeps working until they choose a new one through that link.',
        ],
        todo: 'If they did not ask, nothing happens unless the link is used: suspend the account from their page if their mailbox may be in other hands.',
        page: member(event.username),
        priority: 'default',
      };
    case 'UserSuspended':
      return {
        title: `Member suspended: ${event.username}`,
        facts: [
          `${event.username} can no longer sign in anywhere: the account is locked, their sessions were ended and SFTP access closed.`,
          'Their rTorrent instance is stopped. Nothing was deleted.',
        ],
        todo: 'Resume them from their page when the reason is settled.',
        page: member(event.username),
        priority: 'default',
      };
    case 'UserResumed':
      return {
        title: `Member resumed: ${event.username}`,
        facts: [
          `${event.username} has full access again: account unlocked, SFTP open, rTorrent running.`,
        ],
        page: member(event.username),
        priority: 'default',
      };
    case 'TrackerDiscovered':
      return {
        title: `New tracker: ${event.host}`,
        facts: [
          `A torrent announced to ${event.host}, which this box did not know yet.`,
          'It is now registered and its certificate will be checked.',
        ],
        page: '/admin/trackers',
        priority: 'default',
      };
    case 'TrackerDied':
      return {
        title: `Tracker marked dead: ${event.host}`,
        facts: [
          `${event.host} is marked dead: it left the whitelist and its stored certificate was dropped.`,
          'Torrents that announce only to it no longer reach their peers through it.',
        ],
        todo: 'If it is back, it is picked up again the next time a torrent announces to it.',
        page: '/admin/trackers',
        priority: 'default',
      };
    case 'TrackerCertRenewed':
      return {
        title: `Tracker certificate renewed: ${event.host}`,
        facts: [`The certificate of ${event.host} was renewed; it is valid until ${event.expiresOn}.`],
        page: '/admin/trackers',
        priority: 'default',
      };
    case 'BlocklistsNotUpdating':
      return {
        title:
          event.lists.length === 1
            ? '1 blocklist has not updated for a day'
            : `${String(event.lists.length)} blocklists have not updated for a day`,
        facts: [
          ...event.lists.map(
            (list) =>
              `${list.author}/${list.name}: failing since ${list.since.slice(0, 16)} UTC (${list.reason})`,
          ),
          'Their last good ranges stay in force, so nothing is let through meanwhile.',
        ],
        todo: 'A list failing this long is usually an expired subscription or a list withdrawn at the source: check it on the blocklists page. It is still retried every six hours, and this is not sent again for the same outage.',
        page: '/admin/blocklists',
        priority: 'default',
      };
    case 'FairUseBreached':
      return {
        title: `Fair-use breach by ${event.username}`,
        facts: [
          `${event.username} sustained ${mbit(event.observedBps)} of egress, above the ${mbit(event.limitBps)} limit.`,
          'If it persists, their egress is throttled automatically; suspension stays a manual decision.',
        ],
        page: '/admin/fair-use',
        priority: 'high',
      };
    case 'AbnormalAuthRate':
      return {
        title: `Abnormal SSH sign-in rate for ${event.username}`,
        facts: [
          `${event.username} logged ${String(Math.round(event.perHour))} accepted public-key sign-ins in an hour (limit ${String(event.limitPerHour)}).`,
          'A leaked key or a runaway script both look like this. Their bandwidth is left alone.',
        ],
        todo: 'Check their SSH key and, if in doubt, remove it from their page.',
        page: member(event.username),
        priority: 'high',
      };
    case 'AuthRateRecovered':
      return {
        title: `SSH sign-in rate back to normal for ${event.username}`,
        facts: [`${event.username} is back under their hourly limit of SSH sign-ins.`],
        page: '/admin/fair-use',
        priority: 'default',
      };
    case 'ServiceUnhealthy':
      return serviceUnhealthyNotice(event);
    case 'DownloadsPausedForFullSpace':
      return downloadsPausedNotice(event);
    case 'UserThrottled':
      return {
        title: `${event.username} auto-throttled`,
        facts: [
          `${event.username} kept sending ${mbit(event.observedBps)}, above the ${mbit(event.limitBps)} limit: their egress is now shaped to ${mbit(event.rateBps)}.`,
          'It is lifted automatically once they are back within fair use. Suspension stays manual.',
        ],
        page: '/admin/fair-use',
        priority: 'high',
      };
    case 'FairUseRecovered':
      return {
        title: `${event.username} back within fair use`,
        facts: [`The breach by ${event.username} ended; the throttle was lifted if one was active.`],
        page: '/admin/fair-use',
        priority: 'default',
      };
    case 'DynDnsAddressChanged':
      return {
        title: `Dynamic address updated for ${event.username}`,
        facts: [
          `${event.host} now points to ${event.newIp} (was ${event.oldIp ?? 'unknown'}).`,
          'The whitelist, the firewall and fail2ban were refreshed for the new address.',
        ],
        page: '/admin/addresses',
        priority: 'default',
      };
    case 'FirewallApplied':
      return event.outcome === 'rolled-back'
        ? {
            title: 'Firewall change rolled back',
            facts: [
              'The new ruleset broke the SSH lifeline probe, so the previous rules were restored.',
              'The box is reachable as before; the change that caused it is not in force.',
            ],
            todo: 'Look at what changed (an address, a port) before applying it again.',
            page: '/admin/health',
            priority: 'high',
          }
        : {
            title: 'Firewall applied',
            facts: ['The declarative ruleset was applied, and the SSH lifeline answered.'],
            page: '/admin/health',
            priority: 'default',
          };
    case 'SystemUpdatesInstalled':
      return {
        title:
          event.packages.length === 1
            ? '1 system update installed overnight'
            : `${String(event.packages.length)} system updates installed overnight`,
        facts: [
          `Debian's unattended upgrades installed: ${event.packages.join(', ')}.`,
          ...(event.rebootRequired
            ? ['A restart is needed for all of it to run: it waits for the Tuesday 05:00 window.']
            : []),
        ],
        page: '/admin/packages',
        priority: 'default',
      };
    case 'SystemUpdatesFailed':
      return {
        title: 'The system updates failed overnight',
        facts: [
          "Debian's unattended upgrades stopped on an error:",
          ...event.errors,
          'Nothing is retried before the next night.',
        ],
        todo: 'Read /var/log/unattended-upgrades/ on the box, or apply the updates from the packages page.',
        page: '/admin/packages',
        priority: 'high',
      };
    case 'SystemUpdatesStalled':
      return {
        title: 'No system updates for two days',
        facts: [
          `Debian's unattended upgrades last ran at ${event.lastRunAt} (box time).`,
          'They run every night at 04:30: the timer stopped, or they were switched off.',
        ],
        todo: 'Check systemctl list-timers apt-daily-upgrade.timer on the box. This is not sent again until a night runs.',
        page: '/admin/packages',
        priority: 'high',
      };
    case 'KoboxUpgraded':
      return {
        title: `KoBox upgraded to ${short(event.to)}`,
        facts: [
          `The Tuesday window moved KoBox from ${event.from === undefined ? 'an unrecorded release' : short(event.from)} to ${short(event.to)}, whose CI had passed, and installed it.`,
          'The previous release stays beside it: kobox upgrade --rollback brings it back.',
        ],
        page: '/admin/health',
        priority: 'default',
      };
    case 'KoboxUpgradeRolledBack':
      return {
        title: `KoBox went back to ${event.from === undefined ? 'its previous release' : short(event.from)}`,
        facts: [
          `The Tuesday window installed ${short(event.to)}, whose CI had passed, then watched the box and found it broken:`,
          ...event.problems,
          'KoBox went back to the release it ran before and installed it again. The box was not restarted.',
        ],
        todo: `Find what ${short(event.to)} broke before the next Tuesday: the window installs the newest release again if it is still ${short(event.to)}.`,
        page: '/admin/health',
        priority: 'high',
      };
    case 'KoboxUpgradeHeldBack':
      return heldBackNotice(event);
    case 'WeeklyMaintenanceStopped':
      return {
        title: `The Tuesday maintenance stopped at the ${event.step}`,
        facts: [
          event.step === 'upgrade'
            ? 'KoBox could not move to its new release and stays on the one it ran:'
            : 'KoBox moved to its new release, but installing it failed:',
          event.detail,
          'The box was not restarted.',
        ],
        todo:
          event.step === 'upgrade'
            ? 'Read journalctl -t kobox-cron on the box; the next Tuesday window tries again.'
            : 'Run kobox install on the box and read what fails, or kobox upgrade --rollback.',
        page: '/admin/health',
        priority: 'high',
      };
    case 'WeeklyMaintenanceSkipped':
      return {
        title: 'The Tuesday maintenance skipped this week',
        facts: [
          'The worker was in the middle of a job at 05:00, and an upgrade or a restart would have cut it short.',
          'Nothing was upgraded or restarted; next Tuesday tries again.',
        ],
        page: '/admin/health',
        priority: 'default',
      };
    case 'BoxRestarted':
      return event.problems.length === 0
        ? {
            title: 'The box restarted, everything came back',
            facts: ['Services, firewall, every member\'s rTorrent and the portal are up.'],
            page: '/admin/health',
            priority: 'default',
          }
        : {
            title:
              event.problems.length === 1
                ? 'The box restarted with 1 problem'
                : `The box restarted with ${String(event.problems.length)} problems`,
            facts: [...event.problems],
            todo: 'Look at them on the health page before the members do.',
            page: '/admin/health',
            priority: 'high',
          };
  }
}

export function formatEvent(event: AnyDomainEvent, context: NotificationContext): FormattedEvent {
  const notice = noticeOf(event);
  const body = [
    ...notice.facts,
    ...(notice.todo === undefined ? [] : ['', `What to do: ${notice.todo}`]),
    '',
    `Open: ${context.portalUrl}${notice.page}`,
    `When: ${context.at} UTC`,
    `Box: ${context.box}`,
  ].join('\n');
  return { title: `[${context.box}] ${notice.title}`, body, priority: notice.priority };
}
