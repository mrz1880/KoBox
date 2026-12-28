import type { FinishedScriptArgs, UserScriptRunnerPort } from '../../domain/torrent/ports.js';
import type { UserRepository } from '../../domain/user/ports.js';
import type { Username } from '../../domain/user/Username.js';
import { isActiveMember } from '../user/isActiveMember.js';

interface Deps {
  readonly users: Pick<UserRepository, 'findByUsername'>;
  readonly runner: UserScriptRunnerPort;
}

// The member's own scripts, told about a finished download. None starts once
// their account is closed: userdel refuses an account with a process running.
export class RunFinishedScripts {
  constructor(private readonly deps: Deps) {}

  async execute(username: Username, args: FinishedScriptArgs): Promise<void> {
    await this.deps.runner.runFinishedScripts(username, args, () =>
      isActiveMember(this.deps.users, username),
    );
  }
}
