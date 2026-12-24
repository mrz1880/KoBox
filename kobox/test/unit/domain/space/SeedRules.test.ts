import { describe, expect, it } from 'vitest';
import { SeedRule } from '../../../../src/domain/space/SeedRule.js';
import { FolderSetApartTwiceError, SeedRules } from '../../../../src/domain/space/SeedRules.js';
import { Label } from '../../../../src/domain/torrent/Label.js';

describe('SeedRules', () => {
  const now = '2026-11-09T12:00:00.000Z';
  const fortyDaysAgo = '2026-09-30T12:00:00.000Z';
  const thirtyDays = SeedRule.of({ days: 30 });
  const ratioTwo = SeedRule.of({ ratio: 2, days: 1, atMostDays: 60 });

  it('should_judge_a_torrent_by_the_rule_of_its_folder', () => {
    const rules = SeedRules.of(ratioTwo, [{ label: Label.parse('Films'), rule: thirtyDays }]);

    expect(rules.isMetBy({ ratio: 0.2, finishedAt: fortyDaysAgo, label: Label.parse('Films') }, now)).toBe(true);
    expect(rules.isMetBy({ ratio: 0.2, finishedAt: fortyDaysAgo, label: Label.parse('Divers') }, now)).toBe(false);
  });

  it('should_judge_a_torrent_sonarr_or_radarr_imported_by_the_rule_of_its_folder', () => {
    const rules = SeedRules.of(ratioTwo, [{ label: Label.parse('series'), rule: thirtyDays }]);

    const imported = { ratio: 0.2, finishedAt: fortyDaysAgo, label: Label.parse('series-imported') };
    expect(rules.isMetBy(imported, now)).toBe(true);
  });

  it('should_keep_what_sonarr_or_radarr_has_not_imported_yet_in_a_folder_they_feed', () => {
    const rules = SeedRules.of(ratioTwo, [
      { label: Label.parse('series'), rule: thirtyDays, feed: 'importer' },
    ]);

    const waiting = { ratio: 0.2, finishedAt: fortyDaysAgo, label: Label.parse('series') };
    expect(rules.isMetBy(waiting, now)).toBe(false);
  });

  it('should_give_up_waiting_for_an_import_after_sixty_days', () => {
    const rules = SeedRules.of(ratioTwo, [
      { label: Label.parse('series'), rule: thirtyDays, feed: 'importer' },
    ]);
    const waiting = (finishedAt: string) => ({ ratio: 0, finishedAt, label: Label.parse('series') });

    expect(rules.isMetBy(waiting('2026-09-10T12:00:00.000Z'), now)).toBe(true); // 60 days
    expect(rules.isMetBy(waiting('2026-09-11T12:00:00.000Z'), now)).toBe(false); // 59 days
  });

  it('should_refuse_a_folder_set_apart_twice', () => {
    expect(() =>
      SeedRules.of(ratioTwo, [
        { label: Label.parse('Films'), rule: thirtyDays },
        { label: Label.parse('Films'), rule: ratioTwo },
      ]),
    ).toThrow(FolderSetApartTwiceError);
  });
});
