import { and, asc, eq } from 'drizzle-orm';
import { parseAutomaticCleanup, type AutomaticCleanup } from '../../domain/space/AutomaticCleanup.js';
import { parseCleanupTiming, type CleanupTiming } from '../../domain/space/CleanupTiming.js';
import type { SpacePreferenceRepository, SpacePreferences } from '../../domain/space/ports.js';
import { SeedRule } from '../../domain/space/SeedRule.js';
import type { SeedRuleChoice } from '../../domain/space/SeedRuleChoice.js';
import type { FolderSeedRule } from '../../domain/space/SeedRules.js';
import { Label } from '../../domain/torrent/Label.js';
import type { Username } from '../../domain/user/Username.js';
import type { KoboxDatabase } from './db.js';
import { fromRatioMilli, toRatioMilli } from './ratioMilli.js';
import { folderSeedRules, spacePreferences } from './schema.js';

// A member with no row yet: the column defaults say the same.
const UNTOUCHED: SpacePreferences = {
  automatic: 'off',
  timing: 'whenSpaceRunsShort',
  warned: false,
};

// The own-rule columns as the choice reads them: no days is the box's rule.
interface OwnRuleColumns {
  readonly ownRuleRatioMilli: number | null;
  readonly ownRuleDays: number | null;
  readonly ownRuleAtMostDays: number | null;
}

// A rule as its columns store it: no ratio is null, no most days is null.
function ruleOf(ratioMilli: number | null, days: number, atMostDays: number | null): SeedRule {
  return SeedRule.of({
    ratio: ratioMilli === null ? undefined : fromRatioMilli(ratioMilli),
    days,
    atMostDays: atMostDays ?? undefined,
  });
}

function choiceOf(columns: OwnRuleColumns): SeedRuleChoice {
  const { ownRuleRatioMilli, ownRuleDays, ownRuleAtMostDays } = columns;
  if (ownRuleDays === null) {
    return { kind: 'box' };
  }
  return { kind: 'own', rule: ruleOf(ownRuleRatioMilli, ownRuleDays, ownRuleAtMostDays) };
}

function columnsOf(choice: SeedRuleChoice): OwnRuleColumns {
  if (choice.kind === 'box') {
    return { ownRuleRatioMilli: null, ownRuleDays: null, ownRuleAtMostDays: null };
  }
  const { ratio, days, atMostDays } = choice.rule;
  return {
    ownRuleRatioMilli: ratio === undefined ? null : toRatioMilli(ratio),
    ownRuleDays: days,
    ownRuleAtMostDays: atMostDays ?? null,
  };
}

export class SqliteSpacePreferenceRepository implements SpacePreferenceRepository {
  constructor(private readonly db: KoboxDatabase) {}

  find(username: Username): Promise<SpacePreferences> {
    const row = this.db.orm
      .select()
      .from(spacePreferences)
      .where(eq(spacePreferences.username, username.value))
      .get();
    return Promise.resolve(
      row === undefined
        ? UNTOUCHED
        : {
            automatic: parseAutomaticCleanup(row.automatic),
            timing: parseCleanupTiming(row.automaticTiming),
            warned: row.warned === 1,
          },
    );
  }

  chooseAutomatic(username: Username, automatic: AutomaticCleanup): Promise<void> {
    return this.upsert(username, { automatic });
  }

  chooseTiming(username: Username, timing: CleanupTiming): Promise<void> {
    return this.upsert(username, { automaticTiming: timing });
  }

  recordWarned(username: Username, warned: boolean): Promise<void> {
    return this.upsert(username, { warned: warned ? 1 : 0 });
  }

  findSeedRule(username: Username): Promise<SeedRuleChoice> {
    const row = this.db.orm
      .select({
        ownRuleRatioMilli: spacePreferences.ownRuleRatioMilli,
        ownRuleDays: spacePreferences.ownRuleDays,
        ownRuleAtMostDays: spacePreferences.ownRuleAtMostDays,
      })
      .from(spacePreferences)
      .where(eq(spacePreferences.username, username.value))
      .get();
    return Promise.resolve(row === undefined ? { kind: 'box' } : choiceOf(row));
  }

  chooseSeedRule(username: Username, choice: SeedRuleChoice): Promise<void> {
    return this.upsert(username, columnsOf(choice));
  }

  findFolderSeedRules(username: Username): Promise<readonly FolderSeedRule[]> {
    const rows = this.db.orm
      .select()
      .from(folderSeedRules)
      .where(eq(folderSeedRules.username, username.value))
      .orderBy(asc(folderSeedRules.label))
      .all();
    return Promise.resolve(
      rows.map((row) => ({
        label: Label.parse(row.label),
        rule: ruleOf(row.ratioMilli, row.days, row.atMostDays),
        // absent means byHand, as FolderSeedRule reads it
        ...(row.feed === 'importer' && { feed: row.feed }),
      })),
    );
  }

  setFolderSeedRule(username: Username, folder: FolderSeedRule): Promise<void> {
    const { ratio, days, atMostDays } = folder.rule;
    const set = {
      ratioMilli: ratio === undefined ? null : toRatioMilli(ratio),
      days,
      atMostDays: atMostDays ?? null,
      feed: folder.feed ?? 'byHand',
    };
    this.db.orm
      .insert(folderSeedRules)
      .values({ username: username.value, label: folder.label.value, ...set })
      .onConflictDoUpdate({ target: [folderSeedRules.username, folderSeedRules.label], set })
      .run();
    return Promise.resolve();
  }

  removeFolderSeedRule(username: Username, label: Label): Promise<boolean> {
    const result = this.db.orm
      .delete(folderSeedRules)
      .where(and(eq(folderSeedRules.username, username.value), eq(folderSeedRules.label, label.value)))
      .run();
    return Promise.resolve(result.changes > 0);
  }

  // writes one choice, leaving the others as they were (or at their default)
  private upsert(
    username: Username,
    set:
      | { readonly automatic: AutomaticCleanup }
      | { readonly automaticTiming: CleanupTiming }
      | { readonly warned: number }
      | OwnRuleColumns,
  ): Promise<void> {
    this.db.orm
      .insert(spacePreferences)
      .values({ username: username.value, ...set })
      .onConflictDoUpdate({ target: spacePreferences.username, set })
      .run();
    return Promise.resolve();
  }
}
