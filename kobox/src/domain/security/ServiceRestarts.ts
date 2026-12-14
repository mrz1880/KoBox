import { DomainError } from '../shared/DomainError.js';
import { millisecondsOf } from '../shared/stamp.js';

export class InvalidServiceRestartsError extends DomainError {
  constructor(problem: string) {
    super(`invalid service restarts: ${problem}`);
  }
}

// A service systemd restarted on its own within this long is still crashing.
// It is twice the five minutes between two health passes, so a loop that
// restarts every few seconds is never missed, and a lone crash stops counting
// once the service has held for a while.
const CRASH_LOOP_WINDOW_MS = 10 * 60 * 1000;

// How often systemd restarted a member's rTorrent on its own since it was last
// started by hand, and when it last started it. Between two crashes rTorrent
// answers for a few seconds, so its socket alone cannot tell a crash loop.
export class ServiceRestarts {
  private constructor(
    readonly automatic: number,
    private readonly lastStartedAt: string | undefined,
  ) {}

  // `lastStartedAt` is a stamp (see shared/stamp), absent for a service that
  // never started.
  static of(history: { readonly automatic: number; readonly lastStartedAt?: string }): ServiceRestarts {
    if (!Number.isInteger(history.automatic) || history.automatic < 0) {
      throw new InvalidServiceRestartsError(
        `restart count ${String(history.automatic)}, expected a non-negative integer`,
      );
    }
    if (history.lastStartedAt !== undefined && Number.isNaN(millisecondsOf(history.lastStartedAt))) {
      throw new InvalidServiceRestartsError(`start time '${history.lastStartedAt}' is not a stamp`);
    }
    return new ServiceRestarts(history.automatic, history.lastStartedAt);
  }

  loopingAt(now: string): boolean {
    if (this.lastStartedAt === undefined) {
      return false;
    }
    const startedAgoMs = millisecondsOf(now) - millisecondsOf(this.lastStartedAt);
    return this.automatic > 0 && startedAgoMs < CRASH_LOOP_WINDOW_MS;
  }
}
