import { asc, eq, sql } from 'drizzle-orm';
import { CleanupCandidate } from '../../domain/space/CleanupCandidate.js';
import { SeedRule } from '../../domain/space/SeedRule.js';
import { SeedRules, type FolderFeed, type FolderSeedRule } from '../../domain/space/SeedRules.js';
import { Label } from '../../domain/torrent/Label.js';
import type { CleanupSnapshot, CleanupSnapshotRepository } from '../../domain/space/ports.js';
import { InfoHash } from '../../domain/torrent/InfoHash.js';
import { Quota } from '../../domain/user/Quota.js';
import type { Username } from '../../domain/user/Username.js';
import type { KoboxDatabase } from './db.js';
import { fromRatioMilli, toRatioMilli } from './ratioMilli.js';
import { cleanupCandidates, cleanupSnapshots } from './schema.js';

// A folder set apart, as the snapshot's JSON column keeps it.
interface StoredFolder {
  readonly label: string;
  readonly ratioMilli: number | null;
  readonly days: number;
  readonly atMostDays: number | null;
  readonly feed?: FolderFeed;
}

function ruleOf(ratioMilli: number | null, days: number, atMostDays: number | null): SeedRule {
  return SeedRule.of({
    ratio: ratioMilli === null ? undefined : fromRatioMilli(ratioMilli),
    days,
    atMostDays: atMostDays ?? undefined,
  });
}

function storedFolder({ label, rule, feed }: FolderSeedRule): StoredFolder {
  return {
    label: label.value,
    ratioMilli: rule.ratio === undefined ? null : toRatioMilli(rule.ratio),
    days: rule.days,
    atMostDays: rule.atMostDays ?? null,
    ...(feed === 'importer' && { feed }),
  };
}

// Written by this repository only: a value it cannot read back is a bug, and throws.
function foldersOf(json: string): FolderSeedRule[] {
  return (JSON.parse(json) as StoredFolder[]).map((folder) => ({
    label: Label.parse(folder.label),
    rule: ruleOf(folder.ratioMilli, folder.days, folder.atMostDays),
    // snapshots taken before folders had a feed carry none: byHand
    ...(folder.feed === 'importer' && { feed: folder.feed }),
  }));
}

export class SqliteCleanupSnapshotRepository implements CleanupSnapshotRepository {
  constructor(private readonly db: KoboxDatabase) {}

  // One transaction: the portal never reads a time with half its candidates.
  replace(
    username: Username,
    candidates: readonly CleanupCandidate[],
    takenAt: string,
    judgedBy: SeedRules,
  ): Promise<void> {
    const { usual } = judgedBy;
    const values = {
      takenAt,
      ruleRatioMilli: usual.ratio === undefined ? null : toRatioMilli(usual.ratio),
      ruleDays: usual.days,
      ruleAtMostDays: usual.atMostDays ?? null,
      ruleFolders: JSON.stringify(judgedBy.folders.map(storedFolder)),
    };
    this.db.orm.transaction((tx) => {
      tx.insert(cleanupSnapshots)
        .values({ username: username.value, ...values })
        .onConflictDoUpdate({ target: cleanupSnapshots.username, set: values })
        .run();
      tx.delete(cleanupCandidates).where(eq(cleanupCandidates.username, username.value)).run();
      if (candidates.length > 0) {
        tx.insert(cleanupCandidates)
          .values(
            candidates.map((candidate) => ({
              username: username.value,
              infoHash: candidate.infoHash.value,
              name: candidate.name,
              sizeBytes: candidate.size.toBytes(),
              ratioMilli: toRatioMilli(candidate.ratio),
              finishedAt: candidate.finishedAt,
              path: candidate.path,
              label: candidate.label?.value ?? null,
              reason: candidate.reason,
            })),
          )
          .run();
      }
    });
    return Promise.resolve();
  }

  find(username: Username): Promise<CleanupSnapshot | undefined> {
    const snapshot = this.db.orm
      .select()
      .from(cleanupSnapshots)
      .where(eq(cleanupSnapshots.username, username.value))
      .get();
    if (snapshot === undefined) {
      return Promise.resolve(undefined);
    }
    // rowid keeps the order the candidates were given in
    const rows = this.db.orm
      .select()
      .from(cleanupCandidates)
      .where(eq(cleanupCandidates.username, username.value))
      .orderBy(asc(sql`rowid`))
      .all();
    return Promise.resolve({
      candidates: rows.map((row) =>
        CleanupCandidate.restore({
          infoHash: InfoHash.parse(row.infoHash),
          name: row.name,
          size: Quota.bytes(row.sizeBytes),
          ratio: fromRatioMilli(row.ratioMilli),
          finishedAt: row.finishedAt,
          path: row.path,
          label: row.label === null ? undefined : Label.parse(row.label),
          reason: row.reason,
        }),
      ),
      takenAt: snapshot.takenAt,
      judgedBy: SeedRules.of(
        ruleOf(snapshot.ruleRatioMilli, snapshot.ruleDays, snapshot.ruleAtMostDays),
        foldersOf(snapshot.ruleFolders),
      ),
    });
  }
}
