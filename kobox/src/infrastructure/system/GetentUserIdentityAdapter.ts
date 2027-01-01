import { PORTAL_ACCOUNT } from '../../domain/security/vpn.js';
import type { AccountIds, UserIdentityPort } from '../../domain/security/ports.js';
import type { Username } from '../../domain/user/Username.js';
import type { CommandRunner } from './CommandRunner.js';
import { readSyncGid } from './syncGroup.js';

export class GetentUserIdentityAdapter implements UserIdentityPort {
  constructor(private readonly runner: CommandRunner) {}

  async uidOf(username: Username): Promise<number | undefined> {
    return (await this.idsOf(username))?.uid;
  }

  idsOf(username: Username): Promise<AccountIds | undefined> {
    return this.idsOfAccount(username.value);
  }

  async portalUid(): Promise<number | undefined> {
    return (await this.idsOfAccount(PORTAL_ACCOUNT))?.uid;
  }

  syncGid(): Promise<number | undefined> {
    return readSyncGid(this.runner);
  }

  private async idsOfAccount(account: string): Promise<AccountIds | undefined> {
    const result = await this.runner.run({
      command: 'getent',
      args: ['passwd', account],
      timeoutMs: 5_000,
    });
    if (result.exitCode !== 0) {
      return undefined;
    }
    // name:password:uid:gid:gecos:home:shell
    const [, , uidField, gidField] = result.stdout.trim().split(':');
    const uid = Number(uidField);
    const gid = Number(gidField);
    return Number.isInteger(uid) && Number.isInteger(gid) ? { uid, gid } : undefined;
  }
}
