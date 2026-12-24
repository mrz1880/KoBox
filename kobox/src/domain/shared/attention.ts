import type { SecurityEvent } from '../security/events.js';
import type { SpaceEvent } from '../space/events.js';
import type { TrackerEvent } from '../tracker/events.js';
import type { MaintenanceEvent } from '../maintenance/events.js';

// What an admin has to act on: a service down, a blocklist that stopped
// updating, a tracker gone, sign-ins at a rate no person types, a member whose
// full space stopped their downloads, a firewall rolled back. Everything else
// went fine or mends itself (a firewall applied, a member who joined, a
// throttle that lifted): it stays in the portal and the worker's log rather
// than in the admin's mailbox, where it buried these.
const NEEDS_AN_ADMIN: ReadonlySet<string> = new Set<
  SecurityEvent['type'] | TrackerEvent['type'] | SpaceEvent['type'] | MaintenanceEvent['type']
>([
  'ServiceUnhealthy',
  'BlocklistsNotUpdating',
  'TrackerDied',
  'AbnormalAuthRate',
  'DownloadsPausedForFullSpace',
  'SystemUpdatesFailed',
  'SystemUpdatesStalled',
  'WeeklyMaintenanceStopped',
  'KoboxUpgradeRolledBack',
]);

// for the operator alone whatever they carry
const FOR_THE_OPERATOR: ReadonlySet<string> = new Set<MaintenanceEvent['type']>([
  'SystemUpdatesInstalled',
  'KoboxUpgraded',
  'WeeklyMaintenanceSkipped',
]);

// the fields some events are judged by, beyond their type
interface JudgedEvent {
  readonly type: string;
  readonly outcome?: string;
  readonly reason?: string;
  readonly problems?: readonly string[];
}

// Events whose urgency depends on what they carry: true calls for an admin,
// false is for the operator alone, undefined is not one of them.
function urgencyOf(event: JudgedEvent): boolean | undefined {
  switch (event.type) {
    // only a held-back upgrade the operator has to make room for
    case 'KoboxUpgradeHeldBack':
      return event.reason === 'not-enough-space';
    case 'BoxRestarted':
      return (event.problems ?? []).length > 0;
    default:
      return undefined;
  }
}

// What the operator asked to hear of and no admin has to act on: what the
// nights and the Tuesday window did. Their own channels only.
export function concernsTheOperatorAlone(event: JudgedEvent): boolean {
  return urgencyOf(event) === false || FOR_THE_OPERATOR.has(event.type);
}

// Takes any event: one of a type not listed is simply not urgent. A firewall
// is urgent only when the new ruleset did not hold and was rolled back.
export function callsForAnAdmin(event: JudgedEvent): boolean {
  if (event.type === 'FirewallApplied') {
    return event.outcome === 'rolled-back';
  }
  return urgencyOf(event) ?? NEEDS_AN_ADMIN.has(event.type);
}
