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
]);

// What the operator asked to hear of and no admin has to act on: the updates
// Debian installed overnight. Their own channels only, never every admin's mail.
const FOR_THE_OPERATOR: ReadonlySet<string> = new Set<MaintenanceEvent['type']>([
  'SystemUpdatesInstalled',
]);

export function concernsTheOperatorAlone(event: { readonly type: string }): boolean {
  return FOR_THE_OPERATOR.has(event.type);
}

// Takes any event: one of a type not listed is simply not urgent. A firewall
// is urgent only when the new ruleset did not hold and was rolled back.
export function callsForAnAdmin(event: { readonly type: string; readonly outcome?: string }): boolean {
  if (event.type === 'FirewallApplied') {
    return event.outcome === 'rolled-back';
  }
  return NEEDS_AN_ADMIN.has(event.type);
}
