import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CleanupCandidate } from '../../../src/domain/space/CleanupCandidate.js';
import { SeedRule } from '../../../src/domain/space/SeedRule.js';
import { SeedRules } from '../../../src/domain/space/SeedRules.js';
import { Label } from '../../../src/domain/torrent/Label.js';
import { InfoHash } from '../../../src/domain/torrent/InfoHash.js';
import { Quota } from '../../../src/domain/user/Quota.js';
import { Username } from '../../../src/domain/user/Username.js';
import { KoboxDatabase } from '../../../src/infrastructure/persistence/db.js';
import { SqliteCleanupSnapshotRepository } from '../../../src/infrastructure/persistence/SqliteCleanupSnapshotRepository.js';

// the box's rule alone, no folder set apart
const DEFAULT_RULES = SeedRules.of(SeedRule.DEFAULT, []);

const alice = Username.parse('alice');
const bob = Username.parse('bob');

const film = CleanupCandidate.restore({
  infoHash: InfoHash.parse('A'.repeat(40)),
  name: 'Example Film',
  // above 4 GiB: the bytes must survive SQLite as an integer
  size: Quota.gib(12),
  ratio: 2.45,
  finishedAt: '2026-10-20T08:00:00.000Z',
  path: '/home/alice/rtorrent/complete/films/Example Film',
  reason: 'seeded',
});

const album = CleanupCandidate.restore({
  infoHash: InfoHash.parse('B'.repeat(40)),
  name: 'Example Album',
  size: Quota.bytes(2048),
  ratio: 0.5,
  finishedAt: '2026-10-31T21:00:00.000Z',
  path: '/home/alice/rtorrent/complete/Example Album',
  reason: 'alreadySent',
});

let dir: string;
let db: KoboxDatabase;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kobox-cleanup-snapshots-'));
  db = KoboxDatabase.open(join(dir, 'kobox.db'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('SqliteCleanupSnapshotRepository', () => {
  it('should_know_nothing_of_a_member_whose_snapshot_was_never_taken', async () => {
    expect(await new SqliteCleanupSnapshotRepository(db).find(alice)).toBeUndefined();
  });

  it('should_give_back_the_candidates_of_the_latest_snapshot_with_its_time', async () => {
    const repo = new SqliteCleanupSnapshotRepository(db);

    await repo.replace(alice, [film, album], '2026-11-02T09:00:00.000Z', DEFAULT_RULES);

    expect(await repo.find(alice)).toEqual({
      candidates: [film, album],
      takenAt: '2026-11-02T09:00:00.000Z',
      judgedBy: DEFAULT_RULES,
    });
  });

  it('should_drop_the_candidates_of_the_previous_snapshot_when_a_new_one_is_taken', async () => {
    const repo = new SqliteCleanupSnapshotRepository(db);
    await repo.replace(alice, [film, album], '2026-11-02T09:00:00.000Z', DEFAULT_RULES);

    await repo.replace(alice, [album], '2026-11-02T10:00:00.000Z', DEFAULT_RULES);

    expect(await repo.find(alice)).toEqual({
      candidates: [album],
      takenAt: '2026-11-02T10:00:00.000Z',
      judgedBy: DEFAULT_RULES,
    });
  });

  // "looked, nothing to clean" is not "never looked": the page says which
  it('should_keep_the_time_of_a_snapshot_that_found_nothing_to_clean', async () => {
    const repo = new SqliteCleanupSnapshotRepository(db);
    await repo.replace(alice, [film], '2026-11-02T09:00:00.000Z', DEFAULT_RULES);

    await repo.replace(alice, [], '2026-11-02T10:00:00.000Z', DEFAULT_RULES);

    expect(await repo.find(alice)).toEqual({
      candidates: [],
      takenAt: '2026-11-02T10:00:00.000Z',
      judgedBy: DEFAULT_RULES,
    });
  });

  it('should_keep_each_member_snapshot_apart', async () => {
    const repo = new SqliteCleanupSnapshotRepository(db);
    await repo.replace(alice, [film], '2026-11-02T09:00:00.000Z', DEFAULT_RULES);

    await repo.replace(bob, [], '2026-11-02T09:05:00.000Z', DEFAULT_RULES);

    expect(await repo.find(alice)).toEqual({
      candidates: [film],
      takenAt: '2026-11-02T09:00:00.000Z',
      judgedBy: DEFAULT_RULES,
    });
  });

  // a member's own rule may leave the ratio out: the page words it on days alone
  it('should_give_back_the_rule_the_snapshot_was_judged_by', async () => {
    const repo = new SqliteCleanupSnapshotRepository(db);
    await repo.replace(alice, [film], '2026-11-02T09:00:00.000Z', SeedRules.of(SeedRule.of({ days: 14 }), []));
    await repo.replace(bob, [], '2026-11-02T09:00:00.000Z', SeedRules.of(SeedRule.of({ ratio: 1.25, days: 3 }), []));

    expect((await repo.find(alice))?.judgedBy).toEqual(SeedRules.of(SeedRule.of({ days: 14 }), []));
    expect((await repo.find(bob))?.judgedBy).toEqual(SeedRules.of(SeedRule.of({ ratio: 1.25, days: 3 }), []));
  });

  // the page words a line after the rule of its folder, as it stood then
  it('should_give_back_the_folders_set_apart_and_the_folder_of_each_candidate', async () => {
    const films = Label.parse('Films');
    const rules = SeedRules.of(SeedRule.of({ ratio: 2, days: 1, atMostDays: 60 }), [
      { label: films, rule: SeedRule.of({ days: 30 }) },
    ]);
    const filed = CleanupCandidate.restore({
      infoHash: film.infoHash,
      name: film.name,
      size: film.size,
      ratio: film.ratio,
      finishedAt: film.finishedAt,
      path: film.path,
      label: films,
      reason: film.reason,
    });
    const repo = new SqliteCleanupSnapshotRepository(db);
    await repo.replace(alice, [filed], '2026-11-02T09:00:00.000Z', rules);

    const snapshot = await repo.find(alice);

    expect(snapshot?.judgedBy).toEqual(rules);
    expect(snapshot?.candidates[0]?.label).toEqual(films);
  });

  // the deletion checks again by the rules that judged: a folder Sonarr feeds
  // must still keep what it has not imported
  it('should_give_back_a_folder_sonarr_or_radarr_feeds', async () => {
    const rules = SeedRules.of(SeedRule.of({ days: 7 }), [
      { label: Label.parse('series'), rule: SeedRule.of({ days: 30 }), feed: 'importer' },
    ]);
    const repo = new SqliteCleanupSnapshotRepository(db);
    await repo.replace(alice, [], '2026-11-02T09:00:00.000Z', rules);

    expect((await repo.find(alice))?.judgedBy).toEqual(rules);
  });
});
