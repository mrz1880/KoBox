import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FinishedScriptArgs, UserScriptRunnerPort } from '../../domain/torrent/ports.js';
import type { Username } from '../../domain/user/Username.js';
import { asMember } from './asMember.js';
import type { CommandRunner } from './CommandRunner.js';
import { homeOf } from '../../domain/user/homeDirectory.js';
import { FINISH_SCRIPTS_TREE } from '../../domain/torrent/memberTrees.js';

type HomeResolver = (username: Username) => string;

const defaultHome: HomeResolver = homeOf;

// Runs the user's ~/scripts/*.sh on torrent completion, AS the user (runuser,
// argv only — the legacy ran them via screen with no privilege drop rigor).
// Best-effort by contract: a broken user script must never fail the event.
export class UserScriptRunnerAdapter implements UserScriptRunnerPort {
  constructor(
    private readonly runner: CommandRunner,
    private readonly homeOf: HomeResolver = defaultHome,
  ) {}

  async runFinishedScripts(
    username: Username,
    args: FinishedScriptArgs,
    mayGoOn: () => Promise<boolean>,
  ): Promise<void> {
    const scriptsDir = join(this.homeOf(username), FINISH_SCRIPTS_TREE);
    let scripts: string[];
    try {
      scripts = readdirSync(scriptsDir)
        .filter((name) => name.endsWith('.sh'))
        .sort();
    } catch {
      return; // no scripts directory: nothing to do
    }
    for (const script of scripts) {
      if (!(await mayGoOn())) {
        return;
      }
      await this.runner
        .run(
          asMember(username, join(scriptsDir, script), [
            args.basePath,
            args.directory,
            args.label,
            args.name,
          ]),
        )
        .catch(() => undefined); // spawn failures are also best-effort
    }
  }
}
