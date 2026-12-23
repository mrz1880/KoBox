import { messageOf } from '../../domain/shared/errorMessage.js';
import type { RunningJobsPort } from '../../application/maintenance/WeeklyMaintenancePorts.js';
import { asc, eq, sql } from 'drizzle-orm';
import { parseJob, payloadAfterClaim, type Job } from '../../application/jobs/contract.js';
import type { ClaimedJob, JobQueuePort } from '../../application/jobs/JobQueuePort.js';
import type { JobProgressPort, JobState } from '../../application/jobs/JobProgressPort.js';
import type { KoboxDatabase } from './db.js';
import { jobs } from './schema.js';

// A poisoned row is kept as it is: there is nothing to parse, so nothing to
// strip, and the quarantine below still needs to show what arrived.
function storedAfterClaim(payloadJson: string): string {
  try {
    return JSON.stringify(payloadAfterClaim(JSON.parse(payloadJson)));
  } catch {
    return payloadJson;
  }
}

export class SqliteJobQueue implements JobQueuePort, JobProgressPort, RunningJobsPort {
  constructor(private readonly db: KoboxDatabase) {}

  enqueue(job: Job): Promise<number> {
    const inserted = this.db.orm
      .insert(jobs)
      .values({ type: job.type, payloadJson: JSON.stringify(job.payload) })
      .returning({ id: jobs.id })
      .get();
    return Promise.resolve(inserted.id);
  }

  enqueueUnique(job: Job): Promise<number | undefined> {
    const payloadJson = JSON.stringify(job.payload);
    // check + insert inside one immediate write transaction: two concurrent
    // ticks cannot both pass the existence check
    const id = this.db.orm.transaction(
      (tx) => {
        const existing = tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(
            sql`${jobs.type} = ${job.type} AND ${jobs.payloadJson} = ${payloadJson} AND ${jobs.status} = 'pending'`,
          )
          .limit(1)
          .get();
        if (existing) {
          return undefined;
        }
        return tx
          .insert(jobs)
          .values({ type: job.type, payloadJson })
          .returning({ id: jobs.id })
          .get().id;
      },
      { behavior: 'immediate' },
    );
    return Promise.resolve(id);
  }

  // pending -> running flips inside one write transaction so two workers can
  // never claim the same job. Payload is re-parsed: the queue trusts nothing.
  claimNextPending(): Promise<ClaimedJob | undefined> {
    try {
      return Promise.resolve(this.claimSync());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private claimSync(): ClaimedJob | undefined {
    for (;;) {
      const claimed = this.db.orm.transaction(
        (tx) => {
          const row = tx
            .select()
            .from(jobs)
            .where(eq(jobs.status, 'pending'))
            .orderBy(asc(jobs.id))
            .limit(1)
            .get();
          if (!row) {
            return undefined;
          }
          tx.update(jobs)
            .set({
              status: 'running',
              payloadJson: storedAfterClaim(row.payloadJson),
              updatedAt: sql`(datetime('now'))`,
            })
            .where(eq(jobs.id, row.id))
            .run();
          return row;
        },
        { behavior: 'immediate' },
      );
      if (!claimed) {
        return undefined;
      }
      try {
        const job = parseJob(claimed.type, JSON.parse(claimed.payloadJson));
        return { id: claimed.id, job };
      } catch (error) {
        // Poisoned row (tampering, contract drift): quarantine it and move on —
        // a bad payload must never take the worker down.
        this.setStatus(
          claimed.id,
          'failed',
          messageOf(error),
        );
      }
    }
  }

  stateOf(id: number): Promise<JobState | undefined> {
    const row = this.db.orm.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, id)).get();
    return Promise.resolve(row?.status);
  }

  anyRunning(): Promise<boolean> {
    const row = this.db.orm.select({ id: jobs.id }).from(jobs).where(eq(jobs.status, 'running')).get();
    return Promise.resolve(row !== undefined);
  }

  recoverStale(): Promise<number> {
    const result = this.db.orm
      .update(jobs)
      .set({ status: 'failed', error: 'interrupted: worker restarted', updatedAt: sql`(datetime('now'))` })
      .where(eq(jobs.status, 'running'))
      .run();
    return Promise.resolve(result.changes);
  }

  markDone(id: number): Promise<void> {
    this.setStatus(id, 'done', null);
    return Promise.resolve();
  }

  markFailed(id: number, error: string): Promise<void> {
    this.setStatus(id, 'failed', error);
    return Promise.resolve();
  }

  private setStatus(id: number, status: 'done' | 'failed', error: string | null): void {
    this.db.orm
      .update(jobs)
      .set({ status, error, updatedAt: sql`(datetime('now'))` })
      .where(eq(jobs.id, id))
      .run();
  }
}
