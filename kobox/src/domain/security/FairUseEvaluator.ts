import { QuotaPressure } from '../space/QuotaPressure.js';
import type { Quota } from '../user/Quota.js';
import type { Username } from '../user/Username.js';
import type { ResourceBudget } from './FairUsePolicy.js';
import type { ConnectionRate, EgressRate } from './Rates.js';
import type { SecurityEvent } from './events.js';
import type { FairUseLevel, UserHealthState } from './ports.js';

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
  readonly nextHealthState: UserHealthState;
  readonly events: readonly SecurityEvent[];
  readonly actions: readonly FairUseAction[];
}

// Pure decision table for the frozen graduated response:
//   none --breach--> alerted (notify only)
//   alerted --still breaching--> throttled (auto-throttle, notify)
//   throttled --still breaching--> throttled (hold, silent)
//   any --breach gone--> none (unthrottle if needed, notify recovery)
export const FairUseEvaluator = {
  evaluate(input: EvaluationInput): EvaluationDecision {
    const { username, budget } = input;
    const events: SecurityEvent[] = [];
    const actions: FairUseAction[] = [];

    const egress = input.egress;
    const egressBreach = egress !== undefined && budget.isEgressBreach(egress);
    const authBreach = budget.isAuthBreach(input.authRate);
    const breach = egressBreach || authBreach;

    let nextLevel: FairUseLevel = input.level;
    if (breach && input.level === 'none') {
      nextLevel = 'alerted';
      if (egressBreach) {
        events.push({
          type: 'FairUseBreached',
          username: username.value,
          metric: 'egress',
          observedBps: egress.bitsPerSecond,
          limitBps: budget.sustainedEgress.bps,
        });
      }
      if (authBreach) {
        events.push({
          type: 'AbnormalAuthRate',
          username: username.value,
          perHour: input.authRate.value,
          limitPerHour: budget.maxAuthPerHour,
        });
      }
    } else if (breach && input.level === 'alerted') {
      nextLevel = 'throttled';
      actions.push('throttle');
      events.push({
        type: 'UserThrottled',
        username: username.value,
        rateBps: budget.throttleTo.bps,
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

    return { nextLevel, nextHealthState, events, actions };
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
