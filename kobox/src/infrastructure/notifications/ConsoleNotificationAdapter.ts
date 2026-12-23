import type { MaintenanceEvent } from '../../domain/maintenance/events.js';
import type { SecurityEvent } from '../../domain/security/events.js';
import type { SpaceEvent } from '../../domain/space/events.js';
import type { SecurityNotificationPort } from '../../domain/security/ports.js';
import type { TrackerEvent } from '../../domain/tracker/events.js';
import type { TrackerNotificationPort } from '../../domain/tracker/ports.js';
import type { NotificationPort } from '../../domain/user/ports.js';
import type { UserEvent } from '../../domain/user/events.js';
import type { Logger } from '../logging/logger.js';

// every event the composition root hands it when no channel is configured
type AnyEvent = UserEvent | TrackerEvent | SecurityEvent | SpaceEvent | MaintenanceEvent;

// what the event is about, when it carries one of the usual subjects
function subjectOf(event: AnyEvent): string {
  if ('username' in event) {
    return event.username;
  }
  if ('host' in event) {
    return event.host;
  }
  if ('outcome' in event) {
    return event.outcome;
  }
  if ('lists' in event) {
    return event.lists.map((list) => `${list.author}/${list.name}`).join(', ');
  }
  return '';
}

// Phase 0 stub, widened per phase: real channels (ntfy/email/discord) arrive
// with the fair-use work; the ports are the seam they plug into.
export class ConsoleNotificationAdapter
  implements NotificationPort, TrackerNotificationPort, SecurityNotificationPort
{
  constructor(private readonly logger: Logger) {}

  notify(event: AnyEvent): Promise<void> {
    this.logger.info({ event }, `domain event: ${event.type} ${subjectOf(event)}`.trimEnd());
    return Promise.resolve();
  }
}
