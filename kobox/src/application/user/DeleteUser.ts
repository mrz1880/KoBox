import type {
  AppTokenRepository,
  PasswordLinkRepository,
  PortalCredentialsPort,
  SessionStorePort,
} from '../../domain/portal/ports.js';
import type { Username } from '../../domain/user/Username.js';
import type {
  MemberRecordsPort,
  NotificationPort,
  ServiceControlPort,
  ServiceLoginPort,
  SftpPort,
  SystemAccountPort,
  UserRepository,
} from '../../domain/user/ports.js';
import { UserNotFoundError } from './errors.js';

export interface DeleteUserCommand {
  readonly username: Username;
}

interface Deps {
  readonly repo: UserRepository;
  readonly accounts: SystemAccountPort;
  readonly sftp: SftpPort;
  readonly services: ServiceControlPort;
  readonly notifications: NotificationPort;
  readonly credentials: PortalCredentialsPort;
  readonly appTokens: Pick<AppTokenRepository, 'removeAllFor'>;
  readonly sessions: SessionStorePort;
  readonly logins: readonly ServiceLoginPort[];
  readonly links: PasswordLinkRepository;
  readonly records: MemberRecordsPort;
}

export class DeleteUser {
  constructor(private readonly deps: Deps) {}

  async execute(command: DeleteUserCommand): Promise<void> {
    const {
      repo, accounts, sftp, services, notifications, credentials, sessions, logins,
    } = this.deps;

    const user = await repo.findByUsername(command.username);
    if (!user) {
      throw new UserNotFoundError(command.username.value);
    }

    // closed in the records before anything else: a transfer or a script under
    // way starts nothing more in their name
    await repo.save(user.suspend().user);
    // access first, then the account: userdel refuses one with a process still
    // running, and a member must not keep their session by leaving one
    await services.stopUserService(user.username);
    await accounts.lockAccount(user.username);
    await accounts.terminateSessions(user.username);
    await sessions.deleteForUser(user.username);
    await credentials.delete(user.username);
    // a token of a member who is gone would open a username someone reuses
    await this.deps.appTokens.removeAllFor(user.username);
    // a link to choose the password of an account that is gone
    await this.deps.links.deleteForUser(user.username);
    await sftp.disableChrootAccess(user.username);
    // a login that outlives its member is one nobody is watching
    for (const login of logins) {
      await login.remove(user.username);
    }
    await accounts.deleteAccount(user.username);
    await this.deps.records.forget(user.username);
    await repo.delete(user.username);
    await notifications.notify({ type: 'UserDeleted', username: user.username.value });
  }
}
