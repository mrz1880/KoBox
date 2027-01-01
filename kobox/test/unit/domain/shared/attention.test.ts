import { describe, expect, it } from 'vitest';
import { callsForAnAdmin, concernsTheOperatorAlone } from '../../../../src/domain/shared/attention.js';

// The box mailed about ten messages a day, nearly all about something that
// went fine or mended itself: the admin stopped reading them, the urgent ones
// included. Only what an admin has to act on interrupts them now; the rest is
// in the portal and the worker's log.
describe('what calls for an admin', () => {
  it.each([
    'ServiceUnhealthy',
    'BlocklistsNotUpdating',
    'TrackerDied',
    'AbnormalAuthRate',
    'DownloadsPausedForFullSpace',
    'SystemUpdatesFailed',
    'SystemUpdatesStalled',
  ])(
    'should_interrupt_the_admin_for_%s',
    (type) => {
      expect(callsForAnAdmin({ type })).toBe(true);
    },
  );

  // a ruleset that did not hold was rolled back: the box runs on the old one
  it('should_interrupt_the_admin_for_a_firewall_rolled_back', () => {
    expect(callsForAnAdmin({ type: 'FirewallApplied', outcome: 'rolled-back' })).toBe(true);
  });

  it('should_leave_a_firewall_applied_as_planned_to_the_portal', () => {
    expect(callsForAnAdmin({ type: 'FirewallApplied', outcome: 'applied' })).toBe(false);
  });

  it.each([
    'UserCreated',
    'UserDeleted',
    'UserSuspended',
    'UserResumed',
    'PasswordChanged',
    'PasswordResetRequested',
    'TrackerDiscovered',
    'TrackerCertRenewed',
    'SystemUpdatesInstalled',
    'DynDnsAddressChanged',
    'FairUseBreached',
    'UserThrottled',
    'FairUseRecovered',
    'AuthRateRecovered',
  ])('should_leave_%s_to_the_portal', (type) => {
    expect(callsForAnAdmin({ type })).toBe(false);
  });
});

describe('the Tuesday window and the restart, by who has to hear of them', () => {
  it.each([
    { type: 'WeeklyMaintenanceStopped', step: 'install', detail: 'nginx -t failed' },
    { type: 'KoboxUpgradeRolledBack', from: 'aaa', to: 'bbb', problems: ['the portal does not answer'] },
    { type: 'KoboxUpgradeHeldBack', reason: 'not-enough-space', sha: 'bbb' },
    { type: 'BoxRestarted', problems: ['the portal does not answer'] },
  ])('should_interrupt_the_admin_for_$type', (event) => {
    expect(callsForAnAdmin(event)).toBe(true);
  });

  it.each([
    { type: 'KoboxUpgraded', from: 'aaa', to: 'bbb' },
    { type: 'KoboxUpgradeHeldBack', reason: 'ci-not-passed', sha: 'bbb' },
    { type: 'WeeklyMaintenanceSkipped', reason: 'a-job-was-running' },
    { type: 'BoxRestarted', problems: [] },
  ])('should_tell_the_operator_alone_of_$type', (event) => {
    expect(callsForAnAdmin(event)).toBe(false);
    expect(concernsTheOperatorAlone(event)).toBe(true);
  });
});
