import type { JobWorker } from './JobWorker.js';

export interface LaneClock {
  // true once the worker was asked to stop
  readonly isStopping: () => boolean;
  // waits a little before looking for work again
  readonly pause: () => Promise<void>;
}

/**
 * Runs the member-paced jobs beside the box's own: each starts as soon as its
 * member has none running, whatever the others' are doing. Asked to stop, it
 * takes nothing more and waits for what is under way.
 *
 * @param worker starts the jobs
 * @param clock when to look again, and when to stop
 */
export async function runMemberPacedLane(
  worker: Pick<JobWorker, 'startNext'>,
  clock: LaneClock,
): Promise<void> {
  const underWay = new Set<Promise<void>>();
  let failure: { readonly error: unknown } | undefined;
  while (!clock.isStopping()) {
    if (failure !== undefined) {
      throw failure.error;
    }
    const started = await worker.startNext('member-paced');
    if (started === undefined) {
      await clock.pause();
      continue;
    }
    // a job that fails is recorded by the worker: what comes out here is the
    // queue itself failing, which ends the worker like in the box's own lane
    const job = started.finished
      .catch((error: unknown) => {
        failure = { error };
      })
      .finally(() => underWay.delete(job));
    underWay.add(job);
  }
  await Promise.all(underWay);
}
