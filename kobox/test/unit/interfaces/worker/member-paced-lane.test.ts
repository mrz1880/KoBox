import { describe, expect, it } from 'vitest';
import { runMemberPacedLane } from '../../../../src/interfaces/worker/memberPacedLane.js';

// jobs handed out in order, each ending when the test says so
function laneOf(jobs: number) {
  const ends: { finish: () => void; fail: (error: Error) => void }[] = [];
  const state = { stopping: false, pauses: 0 };
  const worker = {
    startNext: () => {
      if (ends.length === jobs) {
        return Promise.resolve(undefined);
      }
      const finished = new Promise<void>((resolve, reject) => {
        ends.push({ finish: resolve, fail: reject });
      });
      return Promise.resolve({ finished });
    },
  };
  const lane = runMemberPacedLane(worker, {
    isStopping: () => state.stopping,
    pause: () => {
      state.pauses += 1;
      return new Promise((resolve) => setImmediate(resolve));
    },
  });
  const idle = async (): Promise<void> => {
    const seen = state.pauses;
    while (state.pauses < seen + 2) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { ends, state, lane, idle };
}

describe('the lane of the jobs members set the pace of', () => {
  it('should_start_the_next_job_while_the_first_one_lasts', async () => {
    const { ends, state, lane, idle } = laneOf(3);

    await idle();

    expect(ends).toHaveLength(3);
    state.stopping = true;
    ends.forEach((end) => {
      end.finish();
    });
    await lane;
  });

  it('should_wait_for_what_is_under_way_once_asked_to_stop', async () => {
    const { ends, state, lane, idle } = laneOf(1);
    await idle();
    let ended = false;
    const end = lane.then(() => {
      ended = true;
    });

    state.stopping = true;
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);
    ends[0]?.finish();

    await end;
    expect(ended).toBe(true);
  });

  it('should_end_the_worker_when_the_queue_itself_fails', async () => {
    const { ends, lane, idle } = laneOf(1);
    await idle();

    ends[0]?.fail(new Error('the database is gone'));

    await expect(lane).rejects.toThrow('the database is gone');
  });
});
