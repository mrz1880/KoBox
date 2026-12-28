import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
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

// How many events of one member wait in the queue at once. The queue is served
// in order: more would put everybody else's work behind them.
export const MAX_PENDING_EVENTS_PER_MEMBER = 50;

// How many files one account may leave in the folder, far past what a torrent
// client produces while the worker is stopped. The rest is dropped.
export const MAX_HELD_EVENTS_PER_ACCOUNT = 5_000;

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

// how many events of that member the queue already holds, not started yet
export type PendingEventsCount = (username: string) => Promise<number>;

export class TorrentEventSpoolSweeper {
  constructor(
    private readonly dir: string,
    private readonly resolveUsername: UsernameResolver,
    private readonly pendingEventsOf: PendingEventsCount,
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
    const accounts = new Map<number, SweptAccount>();
    for (const name of names) {
      const path = join(this.dir, name);
      const uid = ownerOf(path);
      if (uid === undefined) {
        continue;
      }
      const account = accounts.get(uid) ?? (await this.accountOf(uid));
      accounts.set(uid, account);
      account.held += 1;
      if (account.held > MAX_HELD_EVENTS_PER_ACCOUNT) {
        discard(path);
        continue;
      }
      if (account.room === 0) {
        continue; // waits here until their earlier events are handled
      }
      const event = this.consume(path, uid, account.username);
      if (event) {
        account.room -= 1;
        events.push(event);
      }
    }
    return events;
  }

  private async accountOf(uid: number): Promise<SweptAccount> {
    const username = await this.resolveUsername(uid);
    const pending = username === undefined ? 0 : await this.pendingEventsOf(username);
    return { username, room: Math.max(0, MAX_PENDING_EVENTS_PER_MEMBER - pending), held: 0 };
  }

  // Anything that is not an event is removed (it will never parse); an owner that cannot
  // be resolved is left in place so a transient getent failure retries next
  // sweep instead of silently dropping a legitimate event.
  private consume(
    path: string,
    uid: number,
    username: string | undefined,
  ): SpooledTorrentEvent | undefined {
    const file = readRegularFile(path, MAX_EVENT_BYTES);
    const raw = file === undefined ? undefined : parsedObject(file.content);
    if (file === undefined || raw === undefined) {
      discard(path);
      return undefined;
    }
    // the account is the one that owns the file really read: another one put
    // there since is looked at next time
    if (username === undefined || file.ownerUid !== uid) {
      return undefined; // keep the file for a later sweep
    }
    rmSync(path, { force: true });
    // file owner is authoritative — any username in the payload is discarded
    return { username, payload: { ...raw, username } };
  }
}

// what one sweep knows of an account that left files in the folder
interface SweptAccount {
  readonly username: string | undefined;
  // how many more of its events the queue takes
  room: number;
  held: number;
}

function ownerOf(path: string): number | undefined {
  try {
    return lstatSync(path).uid;
  } catch {
    return undefined; // gone since the folder was listed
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
