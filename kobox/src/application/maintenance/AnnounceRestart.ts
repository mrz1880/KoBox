import { dayAfter } from '../../domain/maintenance/weeklyMaintenance.js';
import type { PortalCredentialsPort } from '../../domain/portal/ports.js';
import type { UserRepository } from '../../domain/user/ports.js';
import type { MailOutboxPort } from './MailOutboxPort.js';
import type { RebootRequiredPort } from './NightlyUpgradePorts.js';
import { restartMail } from './restartMail.js';

// the day the members were last told the box would restart
export interface RestartAnnouncementsPort {
  announcedFor(): Promise<string | undefined>;
  record(day: string): Promise<void>;
}

interface Deps {
  readonly reboot: RebootRequiredPort;
  readonly users: UserRepository;
  readonly credentials: PortalCredentialsPort;
  readonly outbox: MailOutboxPort;
  readonly announcements: RestartAnnouncementsPort;
  // the box's calendar day, 'YYYY-MM-DD'
  readonly today: () => string;
  readonly clock: () => string;
}

// Monday evening: when Debian awaits a restart, every active member hears that
// the box restarts the next morning. The Tuesday window restarts only a box
// whose members were told (see mayRestart).
export class AnnounceRestart {
  constructor(private readonly deps: Deps) {}

  async execute(): Promise<void> {
    const { reboot, users, credentials, outbox, announcements, today, clock } = this.deps;
    if (!(await reboot.required())) {
      return;
    }
    const day = dayAfter(today());
    for (const user of await users.listAll()) {
      if (user.status.isSuspended()) {
        continue;
      }
      const login = await credentials.find(user.username);
      await outbox.enqueue(
        restartMail({
          recipient: user.email.value,
          username: user.username.value,
          language: login?.language,
          day,
        }),
        clock(),
      );
    }
    await announcements.record(day);
  }
}
