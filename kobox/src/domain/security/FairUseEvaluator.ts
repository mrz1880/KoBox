import { QuotaPressure } from '../space/QuotaPressure.js';
import type { Quota } from '../user/Quota.js';
import type { Username } from '../user/Username.js';
import type { ResourceBudget } from './FairUsePolicy.js';
import type { ConnectionRate, EgressRate } from './Rates.js';
import type { SecurityEvent } from './events.js';
import type { FairUseLevel, SignInState, UserHealthState } from './ports.js';

// The automated ladder ends at throttle — suspension stays a human act
// (locked decision 2026-07-23) and is not expressible here.
export const FAIR_USE_ACTIONS = ['throttle', 'unthrottle'] as const;
export type FairUseAction = (typeof FAIR_USE_ACTIONS)[number];

export interface EvaluationInput {
  readonly username: Username;
  // undefined = no baseline yet (first run, or counters reset) — no judgment
  readonly egress?: EgressRate;
  readonly authRate: ConnectionRate;
  readonly budget: ResourceBudget;
  readonly level: FairUseLevel;
  readonly signInState: SignInState;
  readonly healthState: UserHealthState;
  readonly service: ServiceCondition;
}

// What the pass saw of a member's rTorrent. Between two crashes it answers
// for a few seconds, so an answering socket alone does not make it healthy.
export interface ServiceCondition {
  readonly socketAnswers: boolean;
  // the restarts systemd made on its own, when it is still restarting it
  readonly crashLoopRestarts?: number;
  // what the member's space held, when the pass read it
  readonly space?: { readonly used: Quota; readonly allowance: Quota };
}

export interface EvaluationDecision {
  readonly nextLevel: FairUseLevel;
  readonly nextSignInState: SignInState;
  readonly nextHealthState: UserHealthState;
  readonly events: readonly SecurityEvent[];
  readonly actions: readonly FairUseAction[];
}

// Pure decision table for the graduated response to egress:
//   none --breach--> alerted (notify only)
//   alerted --still breaching--> throttled (auto-throttle, notify)
//   throttled --still breaching--> throttled (hold, silent)
//   any --breach gone--> none (unthrottle if needed, notify recovery)
// A sign-in flood is reported once and stays off that ladder: slowing a member
// down stops no stolen key, and a script sending many files trips it too.
export const FairUseEvaluator = {
  evaluate(input: EvaluationInput): EvaluationDecision {
    const { username, budget } = input;
    const events: SecurityEvent[] = [];
    const actions: FairUseAction[] = [];

    const egress = input.egress;
    const breach = egress !== undefined && budget.isEgressBreach(egress);

    let nextLevel: FairUseLevel = input.level;
    if (breach && input.level === 'none') {
      nextLevel = 'alerted';
      events.push({
        type: 'FairUseBreached',
        username: username.value,
        metric: 'egress',
        observedBps: egress.bitsPerSecond,
        limitBps: budget.sustainedEgress.bps,
      });
    } else if (breach && input.level === 'alerted') {
      nextLevel = 'throttled';
      actions.push('throttle');
      events.push({
        type: 'UserThrottled',
        username: username.value,
        rateBps: budget.throttleTo.bps,
        observedBps: egress.bitsPerSecond,
        limitBps: budget.sustainedEgress.bps,
      });
    } else if (breach && input.level === 'throttled') {
      // hold silently but RE-ASSERT through the idempotent shaper: tc state
      // lost to a reboot gets repaired while the DB still says throttled
      actions.push('throttle');
    } else if (!breach && input.level !== 'none') {
      nextLevel = 'none';
      if (input.level === 'throttled') {
        actions.push('unthrottle');
      }
      events.push({ type: 'FairUseRecovered', username: username.value });
    }

    const nextSignInState: SignInState = budget.isAuthBreach(input.authRate) ? 'flooding' : 'normal';
    if (nextSignInState !== input.signInState) {
      events.push(
        nextSignInState === 'flooding'
          ? {
              type: 'AbnormalAuthRate',
              username: username.value,
              perHour: input.authRate.value,
              limitPerHour: budget.maxAuthPerHour,
            }
          : { type: 'AuthRateRecovered', username: username.value },
      );
    }

    const { service } = input;
    const crashing = service.crashLoopRestarts !== undefined;
    const healthy = service.socketAnswers && !crashing;
    const nextHealthState: UserHealthState = healthy ? 'healthy' : 'unhealthy';
    if (!healthy && input.healthState === 'healthy') {
      events.push({
        type: 'ServiceUnhealthy',
        username: username.value,
        detail: crashing ? 'rtorrent keeps crashing' : 'rtorrent socket unreachable',
        ...(crashing && { restarts: service.crashLoopRestarts }),
        ...fullSpaceOf(service.space),
      });
    }

    return { nextLevel, nextSignInState, nextHealthState, events, actions };
  },
};

// A full space is named in the alert: it is what kills rTorrent, and what a
// restart cannot mend. A space with room left says nothing about the failure.
function fullSpaceOf(
  space: ServiceCondition['space'],
): { fullSpace: { usedBytes: number; allowanceBytes: number } } | Record<string, never> {
  if (space === undefined || !QuotaPressure.isFull(space.used, space.allowance)) {
    return {};
  }
  return { fullSpace: { usedBytes: space.used.toBytes(), allowanceBytes: space.allowance.toBytes() } };
}
