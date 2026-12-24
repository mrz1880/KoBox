import { describe, expect, it } from 'vitest';
import { InvalidSeedRuleError, SeedRule } from '../../../../src/domain/space/SeedRule.js';

describe('SeedRule', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'should_refuse_a_ratio_that_is_not_above_zero_%s',
    (ratio) => {
      expect(() => SeedRule.of({ ratio, days: 7 })).toThrow(InvalidSeedRuleError);
    },
  );

  it.each([0, -1, 1.5, Number.NaN])('should_refuse_fewer_than_one_whole_day_%s', (days) => {
    expect(() => SeedRule.of({ ratio: 2, days })).toThrow(InvalidSeedRuleError);
  });

  // what an admin may set: below a tenth nothing seeds, past a year nothing goes
  it.each([
    { ratio: 0.09, days: 7 },
    { ratio: 100.5, days: 7 },
    { ratio: 2, days: 366 },
  ])('should_refuse_a_rule_out_of_what_an_admin_may_set_%o', (raw) => {
    expect(() => SeedRule.of(raw)).toThrow(InvalidSeedRuleError);
  });

  it.each([
    { ratio: 0.1, days: 1 },
    { ratio: 100, days: 365 },
  ])('should_accept_the_limits_an_admin_may_set_%o', (raw) => {
    expect(SeedRule.of(raw)).toMatchObject(raw);
  });

  // the most days kept are whole days within the limits, and never fewer than
  // the days a torrent must seed first: that rule would contradict itself
  it.each([
    { ratio: 2, days: 7, atMostDays: 6 },
    { ratio: 2, days: 7, atMostDays: 7.5 },
    { ratio: 2, days: 7, atMostDays: 366 },
  ])('should_refuse_most_days_kept_that_are_not_whole_days_from_the_days_asked_%o', (raw) => {
    expect(() => SeedRule.of(raw)).toThrow(InvalidSeedRuleError);
  });

  // a member may ask only for days, whatever was given back
  it('should_accept_a_rule_without_a_minimum_ratio', () => {
    expect(SeedRule.of({ days: 14 }).ratio).toBeUndefined();
  });

  it('should_ask_a_ratio_of_two_over_a_week_by_default', () => {
    expect(SeedRule.DEFAULT.ratio).toBe(2);
    expect(SeedRule.DEFAULT.days).toBe(7);
  });

  describe('isMetBy', () => {
    const now = '2026-11-09T12:00:00.000Z';
    const rule = SeedRule.of({ ratio: 2, days: 7 });

    it('should_be_met_by_the_ratio_asked_reached_exactly_the_days_asked_ago', () => {
      expect(rule.isMetBy({ ratio: 2, finishedAt: '2026-11-02T12:00:00.000Z' }, now)).toBe(true);
    });

    it('should_not_be_met_just_below_the_ratio_asked', () => {
      expect(rule.isMetBy({ ratio: 1.99, finishedAt: '2026-11-02T12:00:00.000Z' }, now)).toBe(
        false,
      );
    });

    it('should_not_be_met_an_hour_before_the_days_asked_have_passed', () => {
      expect(rule.isMetBy({ ratio: 5, finishedAt: '2026-11-02T13:00:00.000Z' }, now)).toBe(false);
    });

    describe('without a minimum ratio', () => {
      const daysOnly = SeedRule.of({ days: 7 });

      it('should_be_met_whatever_was_given_back_once_the_days_asked_have_passed', () => {
        expect(daysOnly.isMetBy({ ratio: 0, finishedAt: '2026-11-02T12:00:00.000Z' }, now)).toBe(
          true,
        );
      });

      it('should_not_be_met_an_hour_before_the_days_asked_have_passed', () => {
        expect(daysOnly.isMetBy({ ratio: 5, finishedAt: '2026-11-02T13:00:00.000Z' }, now)).toBe(
          false,
        );
      });
    });

    describe('with a most days kept', () => {
      const capped = SeedRule.of({ ratio: 2, days: 1, atMostDays: 60 });

      it('should_be_met_below_the_ratio_once_the_most_days_have_passed', () => {
        expect(capped.isMetBy({ ratio: 0.3, finishedAt: '2026-09-10T12:00:00.000Z' }, now)).toBe(
          true,
        );
      });
    });
  });
});
