import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_HELD_EVENTS_PER_ACCOUNT,
  MAX_PENDING_EVENTS_PER_MEMBER,
  TorrentEventSpoolSweeper,
  TorrentEventSpoolWriter,
  ensureSpoolDir,
} from '../../../src/infrastructure/spool/TorrentEventSpool.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kobox-spool-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const myUid = process.getuid?.() ?? 0;

function sweeperResolvingTo(username: string | undefined): TorrentEventSpoolSweeper {
  return new TorrentEventSpoolSweeper(
    dir,
    (uid) => Promise.resolve(uid === myUid ? username : undefined),
    () => Promise.resolve(0),
  );
}

const submission = {
  event: 'finished',
  infoHash: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0',
  name: 'x',
  basePath: '/home/alice/rtorrent/complete/x',
};

describe('torrent event spool', () => {
  it('should_roundtrip_a_submission_stamping_the_file_owner_as_username', async () => {
    new TorrentEventSpoolWriter(dir).submit(submission);

    const events = await sweeperResolvingTo('alice').sweep();

    expect(events).toHaveLength(1);
    expect(events[0]?.username).toBe('alice');
    expect(events[0]?.payload).toMatchObject({ ...submission, username: 'alice' });
    expect(readdirSync(dir)).toHaveLength(0); // consumed
  });

  it('should_override_a_spoofed_username_with_the_file_owner', async () => {
    new TorrentEventSpoolWriter(dir).submit({ ...submission, username: 'root' });

    const events = await sweeperResolvingTo('alice').sweep();

    expect(events[0]?.payload.username).toBe('alice'); // identity = file ownership
  });

  it('should_keep_events_whose_owner_cannot_be_resolved_for_a_later_retry', async () => {
    // A transient getent failure must not silently drop a legitimate event;
    // leave the file so the next sweep can resolve and process it.
    new TorrentEventSpoolWriter(dir).submit(submission);

    const events = await sweeperResolvingTo(undefined).sweep();

    expect(events).toHaveLength(0);
    expect(readdirSync(dir)).toHaveLength(1); // preserved, not consumed
  });

  it('should_quarantine_malformed_json_without_blocking_the_rest', async () => {
    writeFileSync(join(dir, '0000000000-bad.json'), '{not json');
    new TorrentEventSpoolWriter(dir).submit(submission);

    const events = await sweeperResolvingTo('alice').sweep();

    expect(events).toHaveLength(1);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('should_ignore_half_written_tmp_files', async () => {
    writeFileSync(join(dir, '123.json.tmp'), '{"partial":');

    const events = await sweeperResolvingTo('alice').sweep();

    expect(events).toHaveLength(0);
    expect(readdirSync(dir)).toEqual(['123.json.tmp']); // left for its writer
  });

  it('should_sweep_in_submission_order', async () => {
    const writer = new TorrentEventSpoolWriter(dir);
    writer.submit({ ...submission, name: 'first' });
    writer.submit({ ...submission, name: 'second' });

    const events = await sweeperResolvingTo('alice').sweep();

    expect(events.map((event) => event.payload.name)).toEqual(['first', 'second']);
  });

  it('should_create_the_spool_dir_write_only_for_others', () => {
    const spool = join(dir, 'events');
    ensureSpoolDir(spool);
    ensureSpoolDir(spool); // idempotent

    const mode = statSync(spool).mode & 0o7777;
    expect(mode).toBe(0o1733); // sticky, others may write but not list
  });

  // one member's flood must not push everybody's work behind it: what goes
  // over waits in the folder until their earlier events are handled
  it('should_queue_no_more_than_a_members_share_of_events', async () => {
    const writer = new TorrentEventSpoolWriter(dir);
    for (let count = 0; count < MAX_PENDING_EVENTS_PER_MEMBER + 5; count += 1) {
      writer.submit(submission);
    }
    const sweepWith = (pending: number) =>
      new TorrentEventSpoolSweeper(
        dir,
        () => Promise.resolve('alice'),
        () => Promise.resolve(pending),
      ).sweep();

    expect(await sweepWith(MAX_PENDING_EVENTS_PER_MEMBER)).toHaveLength(0);
    expect(await sweepWith(MAX_PENDING_EVENTS_PER_MEMBER - 2)).toHaveLength(2);
    expect(await sweepWith(0)).toHaveLength(MAX_PENDING_EVENTS_PER_MEMBER);
    expect(readdirSync(dir)).toHaveLength(3);
  });

  it('should_drop_what_one_account_piles_up_past_any_real_use', async () => {
    for (let count = 0; count < MAX_HELD_EVENTS_PER_ACCOUNT + 3; count += 1) {
      writeFileSync(join(dir, `${String(count).padStart(6, '0')}.json`), '');
    }

    await new TorrentEventSpoolSweeper(
      dir,
      () => Promise.resolve('alice'),
      () => Promise.resolve(MAX_PENDING_EVENTS_PER_MEMBER),
    ).sweep();

    expect(readdirSync(dir)).toHaveLength(MAX_HELD_EVENTS_PER_ACCOUNT);
  });
});
