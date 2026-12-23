import type { SecurityEvent } from '../../../domain/security/events.js';
import type { SpaceEvent } from '../../../domain/space/events.js';
import type { SpaceNotificationPort } from '../../../domain/space/ports.js';
import type { SecurityNotificationPort } from '../../../domain/security/ports.js';
import type { TrackerEvent } from '../../../domain/tracker/events.js';
import type { TrackerNotificationPort } from '../../../domain/tracker/ports.js';
import type { NotificationPort } from '../../../domain/user/ports.js';
import type { UserEvent } from '../../../domain/user/events.js';
import type { MaintenanceEvent } from '../../../domain/maintenance/events.js';
import type { MaintenanceNotificationPort } from '../../../application/maintenance/NightlyUpgradePorts.js';

// One fake for all five notification ports: composition wires a single
// adapter (console today, ntfy/email/discord in Phase 3) behind them.
export class FakeNotifications
  implements
    NotificationPort,
    TrackerNotificationPort,
    SecurityNotificationPort,
    SpaceNotificationPort,
    MaintenanceNotificationPort
{
  readonly published: (UserEvent | TrackerEvent | SecurityEvent | SpaceEvent | MaintenanceEvent)[] = [];

  notify(event: UserEvent | TrackerEvent | SecurityEvent | SpaceEvent | MaintenanceEvent): Promise<void> {
    this.published.push(event);
    return Promise.resolve();
  }
}
