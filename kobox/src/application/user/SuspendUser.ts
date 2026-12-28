import type { SessionStorePort } from '../../domain/portal/ports.js';
import type { Username } from '../../domain/user/Username.js';
import type {
  NotificationPort,
  ServiceControlPort,
  ServiceLoginPort,
  SftpPort,
  SystemAccountPort,
  UserRepository,
} from '../../domain/user/ports.js';
import { UserNotFoundError } from './errors.js';

export interface SuspendUserCommand {
  readonly username: Username;
}

interface Deps {
  readonly repo: UserRepository;
  readonly accounts: SystemAccountPort;
  readonly sftp: SftpPort;
  readonly services: ServiceControlPort;
  readonly notifications: NotificationPort;
  readonly sessions: SessionStorePort;
  readonly logins: readonly ServiceLoginPort[];
}

// Reversible suspension (issue #39): cut all access, keep account and data.
// Effects are re-applied even when already suspended so a partially failed
// earlier run converges; only the state transition emits an event.
export class SuspendUser {
  constructor(private readonly deps: Deps) {}

  async execute(command: SuspendUserCommand): Promise<void> {
    const { repo, accounts, sftp, services, notifications, sessions, logins } = this.deps;

    const user = await repo.findByUsername(command.username);
    if (!user) {
      throw new UserNotFoundError(command.username.value);
    }

    const { user: suspended, event } = user.suspend();
    await accounts.lockAccount(suspended.username);
    // recorded before anything is stopped: a transfer or a script under way
    // starts nothing more in their name
    await repo.save(suspended);
    await accounts.terminateSessions(suspended.username);
    await sftp.disableChrootAccess(suspended.username);
    await services.stopUserService(suspended.username);
    // live portal sessions die with the SSH ones
    await sessions.deleteForUser(suspended.username);
    if (event) {
      await notifications.notify(event);
    }
    // last: a service that does not answer fails the job, with everything
    // KoBox decides alone already closed
    for (const login of logins) {
      await login.suspend(suspended.username);
    }
  }
}
