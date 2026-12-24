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

  it('should_refuse_a_folder_set_apart_twice', () => {
    expect(() =>
      SeedRules.of(ratioTwo, [
        { label: Label.parse('Films'), rule: thirtyDays },
        { label: Label.parse('Films'), rule: ratioTwo },
      ]),
    ).toThrow(FolderSetApartTwiceError);
  });
});
