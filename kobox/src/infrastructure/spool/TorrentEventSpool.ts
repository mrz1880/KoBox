import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { CommandRunner } from '../system/CommandRunner.js';
import { readRegularFile } from '../system/regularFile.js';

// The unprivileged->root seam for rtorrent events. Users drop JSON files into
// a 1733 spool (write-only for others, sticky); the root worker sweeps them
// and derives the username from the FILE OWNER — a payload cannot impersonate
// another user (the legacy world-writable .check_annoncers hole, closed).

// An event is a few names and paths; a real one is under 20 kB.
const MAX_EVENT_BYTES = 64 * 1024;

export const DEFAULT_SPOOL_DIR = '/var/spool/kobox/events';

export function ensureSpoolDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o1733);
}

// Values are JSON: rTorrent's d.is_private arrives as a boolean, everything
// else as a string.
export type TorrentEventSubmission = Record<string, string | boolean>;

export class TorrentEventSpoolWriter {
  // Monotonic per-process sequence: two submissions in the same millisecond
  // must still sweep in submission order (the timestamp alone cannot).
  private sequence = 0;

  constructor(private readonly dir: string) {}

  submit(submission: TorrentEventSubmission): string {
    this.sequence += 1;
    const name =
      `${String(Date.now()).padStart(15, '0')}-${String(this.sequence).padStart(6, '0')}` +
      `-${randomBytes(4).toString('hex')}.json`;
    const path = join(this.dir, name);
    writeFileSync(`${path}.tmp`, JSON.stringify(submission));
    renameSync(`${path}.tmp`, path); // atomic: the sweeper never sees halves
    return path;
  }
}

export interface SpooledTorrentEvent {
  readonly username: string;
  readonly payload: Record<string, unknown>;
}

export type UsernameResolver = (uid: number) => Promise<string | undefined>;

export class TorrentEventSpoolSweeper {
  constructor(
    private readonly dir: string,
    private readonly resolveUsername: UsernameResolver,
  ) {}

  async sweep(): Promise<readonly SpooledTorrentEvent[]> {
    let names: string[];
    try {
      names = readdirSync(this.dir)
        .filter((name) => name.endsWith('.json'))
        .sort();
    } catch {
      return []; // spool dir not created yet: nothing to sweep
    }
    const events: SpooledTorrentEvent[] = [];
    for (const name of names) {
      const path = join(this.dir, name);
      const event = await this.consume(path);
      if (event) {
        events.push(event);
      }
    }
    return events;
  }

  // Anything that is not an event is removed (it will never parse); an owner that cannot
  // be resolved is left in place so a transient getent failure retries next
  // sweep instead of silently dropping a legitimate event.
  private async consume(path: string): Promise<SpooledTorrentEvent | undefined> {
    const file = readRegularFile(path, MAX_EVENT_BYTES);
    const raw = file === undefined ? undefined : parsedObject(file.content);
    if (file === undefined || raw === undefined) {
      discard(path);
      return undefined;
    }
    const username = await this.resolveUsername(file.ownerUid);
    if (username === undefined) {
      return undefined; // keep the file for a later sweep
    }
    rmSync(path, { force: true });
    // file owner is authoritative — any username in the payload is discarded
    return { username, payload: { ...raw, username } };
  }
}

function parsedObject(content: string): object | undefined {
  try {
    const value: unknown = JSON.parse(content);
    return typeof value === 'object' && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

// Removes the entry itself: a link, never what it leads to; a folder only when
// it is empty. One that cannot be removed stays, and is passed over again at the
// next sweep: it must not stop the events of everybody else.
function discard(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    try {
      rmdirSync(path);
    } catch {
      return;
    }
  }
}

// uid -> username through getent (argv only), asked each time: a deleted
// member's number is handed out again.
export class GetentUsernameResolver {
  constructor(private readonly runner: CommandRunner) {}

  resolve: UsernameResolver = async (uid) => {
    const result = await this.runner.run({ command: 'getent', args: ['passwd', String(uid)] });
    const username = result.exitCode === 0 ? result.stdout.split(':')[0]?.trim() : undefined;
    return username === '' ? undefined : username;
  };
}
