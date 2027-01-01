import { SYNC_GROUP } from '../../domain/installation/platform.js';
import type { CommandRunner } from './CommandRunner.js';

// undefined = not created yet: a rule naming it would be refused
export async function readSyncGid(runner: CommandRunner): Promise<number | undefined> {
  const result = await runner.run({
    command: 'getent',
    args: ['group', SYNC_GROUP],
    timeoutMs: 5_000,
  });
  // name:password:gid:members
  const gid = /^[^:]+:[^:]*:(\d+):/.exec(result.stdout)?.[1];
  return result.exitCode !== 0 || gid === undefined ? undefined : Number(gid);
}
