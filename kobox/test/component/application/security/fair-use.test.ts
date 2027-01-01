import { beforeEach, describe, expect, it } from 'vitest';
import { EvaluateFairUse, type FairUseReport } from '../../../../src/application/security/EvaluateFairUse.js';
import { Bandwidth } from '../../../../src/domain/security/Bandwidth.js';
import { FairUsePolicy } from '../../../../src/domain/security/FairUsePolicy.js';
import type { SecurityEvent } from '../../../../src/domain/security/events.js';
import type { FairUseState } from '../../../../src/domain/security/ports.js';
import { Quota } from '../../../../src/domain/user/Quota.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { InMemoryFairUseRepository } from '../../../../src/infrastructure/persistence/InMemoryFairUseRepository.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { FakeHealthProbe } from '../../../../src/infrastructure/system/fakes/FakeHealthProbe.js';
import { FakeQuota } from '../../../../src/infrastructure/system/fakes/FakeQuota.js';
import { FakeServiceRestarts } from '../../../../src/infrastructure/system/fakes/FakeServiceRestarts.js';
import { FakeShaping } from '../../../../src/infrastructure/system/fakes/FakeShaping.js';
import { FakeSshAuthLog } from '../../../../src/infrastructure/system/fakes/FakeSshAuthLog.js';
import { FakeUsageMeter } from '../../../../src/infrastructure/system/fakes/FakeUsageMeter.js';
import { FakeUserIdentity } from '../../../../src/infrastructure/system/fakes/FakeUserIdentity.js';
import { aUser } from '../../../builders/UserBuilder.js';

class RecordingSecurityNotifications {
  readonly published: SecurityEvent[] = [];

  notify(event: SecurityEvent): Promise<void> {
    this.published.push(event);
    return Promise.resolve();
  }
}

const policy = FairUsePolicy.of({
  sustainedEgress: Bandwidth.mbit(50),
  maxAuthPerHour: 30,
  throttleTo: Bandwidth.mbit(5),
});

const alice = Username.parse('alice');

let users: InMemoryUserRepository;
let fairUse: InMemoryFairUseRepository;
let meter: FakeUsageMeter;
let authLog: FakeSshAuthLog;
let identity: FakeUserIdentity;
let shaping: FakeShaping;
let health: FakeHealthProbe;
let restarts: FakeServiceRestarts;
let quota: FakeQuota;
let notifications: RecordingSecurityNotifications;
let useCase: EvaluateFairUse;

beforeEach(async () => {
  egressSoFar = 0;
  users = new InMemoryUserRepository();
  fairUse = new InMemoryFairUseRepository();
  meter = new FakeUsageMeter();
  authLog = new FakeSshAuthLog();
  identity = new FakeUserIdentity();
  shaping = new FakeShaping();
  health = new FakeHealthProbe();
  restarts = new FakeServiceRestarts();
  quota = new FakeQuota();
  notifications = new RecordingSecurityNotifications();
  useCase = new EvaluateFairUse({
    users,
    fairUse,
    meter,
    authLog,
    identity,
    shaping,
    health,
    restarts,
    quota,
    notifications,
    policy,
  });
  await users.save(aUser().withQuota(Quota.gib(400)).build());
  identity.setUid('alice', 1001);
});

// 80 Mbit/s since the previous pass, five minutes ago, over the 50 allowed
let egressSoFar = 0;
async function sustainEgressUntil(now: string): Promise<FairUseReport> {
  egressSoFar += 3_000_000_000;
  meter.setCounter('alice', egressSoFar, 0);
  return useCase.execute({ now });
}

describe('EvaluateFairUse — the user-h scenario end-to-end', () => {
  it('should_take_a_baseline_on_the_first_run_without_judging_egress', async () => {
    meter.setCounter('alice', 10_000_000_000, 0);

    const report = await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect(report.evaluated).toBe(1);
    expect(notifications.published).toEqual([]);
    expect((await fairUse.lastSample(alice))?.egressBytes).toBe(10_000_000_000);
  });

  it('should_walk_the_full_ladder_alert_throttle_hold_recover_on_sustained_egress', async () => {
    await sustainEgressUntil('2026-07-24 10:00:00'); // baseline

    // run 1: alert
    await sustainEgressUntil('2026-07-24 10:05:00');
    expect((await fairUse.getState(alice)).level).toBe('alerted');
    expect(notifications.published.at(-1)?.type).toBe('FairUseBreached');
    expect(shaping.throttled.size).toBe(0); // never act on the first strike

    // run 2: still above the limit -> auto-throttle at the budget rate
    await sustainEgressUntil('2026-07-24 10:10:00');
    expect((await fairUse.getState(alice)).level).toBe('throttled');
    expect(shaping.throttled.get(1001)?.rate.bps).toBe(5_000_000);
    expect(notifications.published.at(-1)?.type).toBe('UserThrottled');

    // run 3: unchanged -> hold silently
    const before = notifications.published.length;
    await sustainEgressUntil('2026-07-24 10:15:00');
    expect(notifications.published).toHaveLength(before);

    // run 4: calm again -> unthrottle + recovery notice
    await useCase.execute({ now: '2026-07-24 10:20:00' });
    expect((await fairUse.getState(alice)).level).toBe('none');
    expect(shaping.throttled.size).toBe(0);
    expect(notifications.published.at(-1)?.type).toBe('FairUseRecovered');

    // every transition is on the audit trail
    expect((await fairUse.listEvents(alice)).map((e) => e.eventType)).toEqual([
      'FairUseBreached',
      'UserThrottled',
      'FairUseRecovered',
    ]);
  });

  it('should_report_an_auth_flood_once_and_never_slow_the_member_down', async () => {
    authLog.setCount('alice', 82); // the user-h vector
    await useCase.execute({ now: '2026-07-24 10:00:00' });
    await useCase.execute({ now: '2026-07-24 10:05:00' });
    await useCase.execute({ now: '2026-07-24 10:10:00' });

    expect(shaping.throttled.size).toBe(0);
    expect(await fairUse.getState(alice)).toMatchObject({ level: 'none', signInState: 'flooding' });

    authLog.setCount('alice', 2);
    await useCase.execute({ now: '2026-07-24 10:15:00' });

    expect((await fairUse.getState(alice)).signInState).toBe('normal');
    expect((await fairUse.listEvents(alice)).map((e) => e.eventType)).toEqual([
      'AbnormalAuthRate',
      'AuthRateRecovered',
    ]);
  });

  it('should_breach_on_sustained_egress_computed_from_counter_deltas', async () => {
    meter.setCounter('alice', 1_000_000_000, 0);
    await useCase.execute({ now: '2026-07-24 10:00:00' }); // baseline

    // +600 MB in 60 s = 80 Mbit/s > 50 Mbit/s
    meter.setCounter('alice', 1_600_000_000, 0);
    await useCase.execute({ now: '2026-07-24 10:01:00' });

    expect((await fairUse.getState(alice)).level).toBe('alerted');
    const breach = notifications.published.at(-1);
    expect(breach?.type).toBe('FairUseBreached');
    if (breach?.type === 'FairUseBreached') {
      expect(breach.observedBps).toBe(80_000_000);
    }
  });

  it('should_treat_a_counter_reset_as_a_new_baseline_never_a_breach', async () => {
    meter.setCounter('alice', 5_000_000_000, 0);
    await useCase.execute({ now: '2026-07-24 10:00:00' });

    // firewall re-apply zeroed the counters
    meter.setCounter('alice', 1_000, 0);
    await useCase.execute({ now: '2026-07-24 10:01:00' });

    expect(notifications.published).toEqual([]);
    expect((await fairUse.lastSample(alice))?.egressBytes).toBe(1_000);
  });

  it('should_skip_suspended_users_and_users_without_an_account', async () => {
    await users.save(aUser().withUsername('bob').withScgiPort(51102).withRtorrentPort(45001).suspended());
    authLog.setCount('bob', 500);

    const report = await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect(report.evaluated).toBe(1); // alice only
    expect(notifications.published).toEqual([]);
  });

  it('should_isolate_a_per_user_failure_and_keep_evaluating_the_rest', async () => {
    // one broken user (e.g. uid beyond the tc classid space) must not blind
    // the evaluator for everyone else
    await users.save(aUser().withUsername('bob').withScgiPort(51102).withRtorrentPort(45001).build());
    identity.setUid('bob', 1002);
    authLog.setCount('bob', 82); // bob breaches
    const failingAuthLog = {
      countAcceptedPublickey: (username: Username): Promise<number> => {
        if (username.value === 'alice') {
          return Promise.reject(new Error('journal exploded for alice'));
        }
        return authLog.countAcceptedPublickey(username, 60);
      },
    };
    const isolated = new EvaluateFairUse({
      users, fairUse, meter, authLog: failingAuthLog, identity, shaping, health, restarts, quota,
      notifications, policy,
    });

    const report = await isolated.execute({ now: '2026-07-24 10:00:00' });

    expect(report.evaluated).toBe(2);
    expect((await fairUse.getState(Username.parse('bob'))).signInState).toBe('flooding');
    const aliceAudit = await fairUse.listEvents(alice);
    expect(aliceAudit.some((e) => e.eventType === 'FairUseEvaluationError')).toBe(true);
  });

  it('should_release_the_tc_class_of_a_suspended_user_once', async () => {
    // Phase 3 review debt: a user throttled then manually suspended kept an
    // inert tc class — release it and reset the graduated level
    await users.save(aUser().withUsername('bob').withScgiPort(51102).withRtorrentPort(45001).suspended());
    identity.setUid('bob', 1002);
    const bob = Username.parse('bob');
    await shaping.throttle(bob, 1002, Bandwidth.mbit(5));
    await fairUse.saveState(bob, { level: 'throttled', signInState: 'normal', healthState: 'healthy' }, '2026-07-24 09:00:00');

    await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect(await shaping.isThrottled(1002)).toBe(false);
    expect((await fairUse.getState(bob)).level).toBe('none');
    const audit = await fairUse.listEvents(bob);
    expect(audit.some((entry) => entry.eventType === 'SuspendedUserUnthrottled')).toBe(true);

    // second run: nothing left to release, no duplicate audit row
    await useCase.execute({ now: '2026-07-24 10:05:00' });
    expect(
      (await fairUse.listEvents(bob)).filter((e) => e.eventType === 'SuspendedUserUnthrottled'),
    ).toHaveLength(1);
  });

  it('should_report_an_unhealthy_service_once_not_every_run', async () => {
    health.markSocketDown('127.0.0.1', aUser().build().scgiPort.value);

    await useCase.execute({ now: '2026-07-24 10:00:00' });
    await useCase.execute({ now: '2026-07-24 10:05:00' });

    const unhealthy = notifications.published.filter((e) => e.type === 'ServiceUnhealthy');
    expect(unhealthy).toHaveLength(1);
  });

  it('should_report_a_crash_loop_once_although_rtorrent_answers_between_two_crashes', async () => {
    restarts.crashing(alice, { automatic: 220, lastStartedAt: '2026-07-24 09:59:40' });
    await useCase.execute({ now: '2026-07-24 10:00:00' });
    restarts.crashing(alice, { automatic: 224, lastStartedAt: '2026-07-24 10:04:50' });
    await useCase.execute({ now: '2026-07-24 10:05:00' });

    expect(notifications.published).toEqual([
      { type: 'ServiceUnhealthy', username: 'alice', detail: 'rtorrent keeps crashing', restarts: 220 },
    ]);
  });

  it('should_name_the_full_space_an_unhealthy_rtorrent_ran_into', async () => {
    restarts.crashing(alice, { automatic: 3, lastStartedAt: '2026-07-24 09:59:40' });
    quota.setUsageForTest(alice, Quota.gib(400));

    await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect(notifications.published).toEqual([
      {
        type: 'ServiceUnhealthy',
        username: 'alice',
        detail: 'rtorrent keeps crashing',
        restarts: 3,
        fullSpace: { usedBytes: Quota.gib(400).toBytes(), allowanceBytes: Quota.gib(400).toBytes() },
      },
    ]);
  });

  it('should_honor_per_user_overrides', async () => {
    await fairUse.saveOverrides(alice, { maxAuthPerHour: 120 });
    authLog.setCount('alice', 82);

    await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect((await fairUse.getState(alice)).signInState).toBe('normal');
    expect(notifications.published).toEqual([]);
  });
});

class StateWriteRecordingRepository extends InMemoryFairUseRepository {
  readonly stateWrites: string[] = [];

  override saveState(username: Username, state: FairUseState, now: string): Promise<void> {
    this.stateWrites.push(`${username.value}:${state.level}@${now}`);
    return super.saveState(username, state, now);
  }
}

describe('EvaluateFairUse report and audit trail', () => {
  it('should_count_a_breach_on_the_first_strike_and_a_throttle_on_the_second', async () => {
    await sustainEgressUntil('2026-07-24 10:00:00'); // baseline

    const first = await sustainEgressUntil('2026-07-24 10:05:00');
    const second = await sustainEgressUntil('2026-07-24 10:10:00');

    expect(first).toEqual({ evaluated: 1, breaches: 1, throttled: 0 });
    // the throttle run notifies UserThrottled, which is a consequence, not a new breach
    expect(second).toEqual({ evaluated: 1, breaches: 0, throttled: 1 });
  });

  it('should_report_a_quiet_user_as_evaluated_without_breach_or_throttle', async () => {
    const report = await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect(report).toEqual({ evaluated: 1, breaches: 0, throttled: 0 });
  });

  it('should_count_a_breach_once_when_it_comes_with_an_unrelated_event', async () => {
    authLog.setCount('alice', 82);
    health.markSocketDown('127.0.0.1', aUser().build().scgiPort.value);

    const report = await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect(notifications.published.map((event) => event.type).sort()).toEqual([
      'AbnormalAuthRate',
      'ServiceUnhealthy',
    ]);
    expect(report.breaches).toBe(1);
  });

  it('should_count_sustained_egress_as_a_breach', async () => {
    meter.setCounter('alice', 1_000_000_000, 0);
    await useCase.execute({ now: '2026-07-24 10:00:00' });
    meter.setCounter('alice', 1_600_000_000, 0);

    const report = await useCase.execute({ now: '2026-07-24 10:01:00' });

    expect(report.breaches).toBe(1);
  });

  it('should_not_count_an_unhealthy_service_as_a_breach', async () => {
    health.markSocketDown('127.0.0.1', aUser().build().scgiPort.value);

    const report = await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect(notifications.published.map((event) => event.type)).toEqual(['ServiceUnhealthy']);
    expect(report.breaches).toBe(0);
  });

  it('should_take_no_rate_from_two_samples_taken_at_the_same_instant', async () => {
    // a zero-length window has no rate: it must not turn into an evaluation error
    meter.setCounter('alice', 1_000_000_000, 0);
    await useCase.execute({ now: '2026-07-24 10:00:00' });
    meter.setCounter('alice', 1_600_000_000, 0);

    await useCase.execute({ now: '2026-07-24 10:00:00' });

    expect((await fairUse.listEvents(alice)).map((entry) => entry.eventType)).toEqual([]);
  });

  it('should_take_no_rate_when_the_clock_went_backwards', async () => {
    meter.setCounter('alice', 1_000_000_000, 0);
    await useCase.execute({ now: '2026-07-24 10:00:00' });
    meter.setCounter('alice', 1_600_000_000, 0);

    await useCase.execute({ now: '2026-07-24 09:59:00' });

    expect((await fairUse.listEvents(alice)).map((entry) => entry.eventType)).toEqual([]);
  });

  it('should_record_why_the_evaluation_of_a_user_failed', async () => {
    const brokenAuthLog = {
      countAcceptedPublickey: (): Promise<number> =>
        Promise.reject(new Error('journal unreadable')),
    };
    const broken = new EvaluateFairUse({
      users, fairUse, meter, authLog: brokenAuthLog, identity, shaping, health, restarts, quota,
      notifications, policy,
    });

    await broken.execute({ now: '2026-07-24 10:00:00' });

    expect(await fairUse.listEvents(alice)).toMatchObject([
      {
        eventType: 'FairUseEvaluationError',
        detailJson: JSON.stringify({ message: 'journal unreadable' }),
        createdAt: '2026-07-24 10:00:00',
      },
    ]);
  });

  it('should_name_the_suspended_user_whose_throttle_it_released', async () => {
    await users.save(aUser().withUsername('bob').withScgiPort(51102).withRtorrentPort(45001).suspended());
    identity.setUid('bob', 1002);
    const bob = Username.parse('bob');
    await fairUse.saveState(bob, { level: 'throttled', signInState: 'normal', healthState: 'healthy' }, '2026-07-24 09:00:00');

    await useCase.execute({ now: '2026-07-24 10:00:00' });

    const [released] = await fairUse.listEvents(bob);
    expect(released?.detailJson).toBe(JSON.stringify({ username: 'bob' }));
  });

  it('should_leave_the_stored_state_alone_while_nothing_changes', async () => {
    // the state row carries the time of the last transition: rewriting it on
    // every quiet run would make that time a lie
    const recording = new StateWriteRecordingRepository();
    const quiet = new EvaluateFairUse({
      users, fairUse: recording, meter, authLog, identity, shaping, health, restarts, quota,
      notifications, policy,
    });

    await quiet.execute({ now: '2026-07-24 10:00:00' });

    expect(recording.stateWrites).toEqual([]);
  });
});
