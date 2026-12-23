import { callsForAnAdmin, concernsTheOperatorAlone } from '../../domain/shared/attention.js';
import type { SecurityNotificationPort } from '../../domain/security/ports.js';
import type { SpaceNotificationPort } from '../../domain/space/ports.js';
import type { TrackerNotificationPort } from '../../domain/tracker/ports.js';
import type { NotificationPort } from '../../domain/user/ports.js';
import type { MaintenanceNotificationPort } from '../../application/maintenance/NightlyUpgradePorts.js';
import type { Logger } from '../logging/logger.js';
import type { AnyDomainEvent } from './formatEvent.js';

// Lets through to the channels only what an admin has to act on, and to the
// operator's own channels what they asked to hear of. The rest is written to
// the worker's log, so nothing that happened goes unrecorded.
export class OnlyWhatCallsForAnAdmin
  implements
    NotificationPort,
    TrackerNotificationPort,
    SecurityNotificationPort,
    SpaceNotificationPort,
    MaintenanceNotificationPort
{
  constructor(
    private readonly notifier: { notify(event: AnyDomainEvent): Promise<void> },
    private readonly logger: Logger,
    private readonly operator: { notify(event: AnyDomainEvent): Promise<void> },
  ) {}

  async notify(event: AnyDomainEvent): Promise<void> {
    if (concernsTheOperatorAlone(event)) {
      await this.operator.notify(event);
      return;
    }
    if (!callsForAnAdmin(event)) {
      this.logger.info({ event }, 'event left to the portal, not sent');
      return;
    }
    await this.notifier.notify(event);
  }
}
