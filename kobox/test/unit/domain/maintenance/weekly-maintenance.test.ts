import { describe, expect, it } from 'vitest';
import { dayAfter, mayRestart, decideUpgrade } from '../../../../src/domain/maintenance/weeklyMaintenance.js';

const GIB = 1024 ** 3;

describe('whether the Tuesday window moves KoBox to a new release', () => {
  it('should_move_to_the_newest_release_its_ci_passed', () => {
    expect(decideUpgrade({ current: 'aaa', latest: { sha: 'bbb', green: true }, freeBytes: 80 * GIB })).toEqual({
      kind: 'upgrade',
      to: 'bbb',
    });
  });

  it('should_stay_on_a_release_already_running', () => {
    expect(decideUpgrade({ current: 'bbb', latest: { sha: 'bbb', green: true }, freeBytes: 80 * GIB })).toEqual({
      kind: 'up-to-date',
    });
  });

  // a commit whose checks failed, or are still running, waits for next week
  it('should_wait_for_a_release_its_ci_did_not_pass', () => {
    expect(decideUpgrade({ current: 'aaa', latest: { sha: 'bbb', green: false }, freeBytes: 80 * GIB })).toEqual({
      kind: 'wait-for-ci',
      sha: 'bbb',
    });
  });

  // a build on a full disk fails halfway, and a full disk stops everything else
  it('should_refuse_to_build_with_less_than_30_gib_free', () => {
    expect(decideUpgrade({ current: 'aaa', latest: { sha: 'bbb', green: true }, freeBytes: 29 * GIB })).toEqual({
      kind: 'not-enough-space',
      sha: 'bbb',
      freeBytes: 29 * GIB,
    });
  });
});

describe('whether the Tuesday window restarts the box', () => {
  it('should_restart_when_debian_awaits_it_and_the_members_were_told_for_today', () => {
    expect(mayRestart({ rebootRequired: true, announcedFor: '2026-12-29', today: '2026-12-29' })).toBe(true);
  });

  // the need appeared after Monday's mail: nobody was told, it waits a week
  it('should_not_restart_on_a_day_the_members_were_not_told_of', () => {
    expect(mayRestart({ rebootRequired: true, announcedFor: '2026-12-22', today: '2026-12-29' })).toBe(false);
    expect(mayRestart({ rebootRequired: true, announcedFor: undefined, today: '2026-12-29' })).toBe(false);
  });

  it('should_not_restart_a_box_nothing_waits_on', () => {
    expect(mayRestart({ rebootRequired: false, announcedFor: '2026-12-29', today: '2026-12-29' })).toBe(false);
  });
});

describe('the day a Monday evening announces', () => {
  it('should_be_the_next_day_across_a_month_and_a_year', () => {
    expect(dayAfter('2026-12-28')).toBe('2026-12-29');
    expect(dayAfter('2026-12-31')).toBe('2027-01-01');
  });
});

