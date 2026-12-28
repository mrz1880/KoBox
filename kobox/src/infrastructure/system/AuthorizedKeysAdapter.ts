import type { AuthorizedKeysPort } from '../../domain/user/ports.js';
import type { Username } from '../../domain/user/Username.js';
import { asMember } from './asMember.js';
import { runOrThrow, type CommandRunner } from './CommandRunner.js';
import { homeOf } from '../../domain/user/homeDirectory.js';

// sshd refuses to read authorized_keys unless the file and its directory belong
// to the member and are not group- or world-writable. Every step runs as the
// member: they own ~/.ssh, and root writing there would follow any link of theirs.
export class AuthorizedKeysAdapter implements AuthorizedKeysPort {
  constructor(private readonly runner: CommandRunner) {}

  async write(username: Username, line: string): Promise<void> {
    await this.replace(username, `${line}\n`);
  }

  async clear(username: Username): Promise<void> {
    // an empty file rather than a missing one: sshd treats both the same, and
    // a file that exists says the feature was used and then turned off
    await this.replace(username, '');
  }

  private async replace(username: Username, content: string): Promise<void> {
    const dir = `${homeOf(username)}/.ssh`;
    const file = `${dir}/authorized_keys`;
    const temp = `${file}.kobox-tmp`;
    await runOrThrow(this.runner, asMember(username, 'install', ['-d', '-m', '0700', dir]));
    await runOrThrow(this.runner, { ...asMember(username, 'tee', [temp]), stdin: content });
    await runOrThrow(this.runner, asMember(username, 'chmod', ['0600', temp]));
    // -T: a folder sitting under that name is refused, never moved into
    await runOrThrow(this.runner, asMember(username, 'mv', ['-fT', temp, file]));
  }
}
