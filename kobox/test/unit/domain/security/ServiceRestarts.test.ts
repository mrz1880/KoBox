import { describe, expect, it } from 'vitest';
import { ServiceRestarts } from '../../../../src/domain/security/ServiceRestarts.js';

const now = '2026-12-14 16:20:00';

describe('ServiceRestarts', () => {
  it('should_call_a_service_restarted_on_its_own_minutes_ago_a_crash_loop', () => {
    const restarts = ServiceRestarts.of({ automatic: 224, lastStartedAt: '2026-12-14 16:19:40' });

    expect(restarts.loopingAt(now)).toBe(true);
  });
});

describe('ServiceRestarts, a service that is not crashing', () => {
  it.each([
    ['started by hand and never restarted on its own', 0, '2026-12-14 16:19:40'],
    ['restarted on its own long ago and steady since', 3, '2026-12-14 15:00:00'],
  ])('should_not_call_a_service_%s_a_crash_loop', (_case, automatic, lastStartedAt) => {
    expect(ServiceRestarts.of({ automatic, lastStartedAt }).loopingAt(now)).toBe(false);
  });

  it('should_not_call_a_service_that_never_started_a_crash_loop', () => {
    expect(ServiceRestarts.of({ automatic: 0 }).loopingAt(now)).toBe(false);
  });
});

describe('ServiceRestarts, what systemd may report', () => {
  it.each([-1, 1.5])('should_refuse_%s_automatic_restarts', (automatic) => {
    expect(() => ServiceRestarts.of({ automatic, lastStartedAt: now })).toThrow(/restart/);
  });

  it('should_refuse_a_start_time_that_is_not_a_stamp', () => {
    expect(() => ServiceRestarts.of({ automatic: 1, lastStartedAt: 'yesterday' })).toThrow(/start/);
  });
});
