import { messageOf } from '../../domain/shared/errorMessage.js';
import type { RunningJobsPort } from '../../application/maintenance/WeeklyMaintenancePorts.js';
import { and, asc, count, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm';
import {
  MEMBER_PACED_JOBS,
  parseJob,
  payloadAfterClaim,
  type Job,
  type JobLane,
  type JobType,
} from '../../application/jobs/contract.js';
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

// the member a job names; none for a payload that cannot be read
function memberIn(payload: SQL): SQL {
  return sql`CASE WHEN json_valid(${payload}) THEN json_extract(${payload}, '$.username') END`;
}

// A poisoned payload names no member: it is claimed like any other, and
// quarantined there.
function inLane(lane: JobLane): SQL | undefined {
  if (lane === 'box') {
    return notInArray(jobs.type, [...MEMBER_PACED_JOBS]);
  }
  const types = sql.join(MEMBER_PACED_JOBS.map((type) => sql`${type}`), sql`, `);
  return and(
    inArray(jobs.type, [...MEMBER_PACED_JOBS]),
    sql`NOT EXISTS (
      SELECT 1 FROM jobs AS busy
      WHERE busy.status = 'running' AND busy.type IN (${types})
        AND ${memberIn(sql`busy.payload_json`)} = ${memberIn(sql`jobs.payload_json`)}
    )`,
  );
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
  claimNextPending(lane?: JobLane): Promise<ClaimedJob | undefined> {
    try {
      return Promise.resolve(this.claimSync(lane));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private claimSync(lane?: JobLane): ClaimedJob | undefined {
    for (;;) {
      const claimed = this.db.orm.transaction(
        (tx) => {
          const row = tx
            .select()
            .from(jobs)
            .where(and(eq(jobs.status, 'pending'), lane === undefined ? undefined : inLane(lane)))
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

  // how many jobs of that type wait for that member
  countPending(type: JobType, username: string): Promise<number> {
    const row = this.db.orm
      .select({ waiting: count() })
      .from(jobs)
      .where(
        and(
          eq(jobs.status, 'pending'),
          eq(jobs.type, type),
          sql`${memberIn(sql`jobs.payload_json`)} = ${username}`,
        ),
      )
      .get();
    return Promise.resolve(row?.waiting ?? 0);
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
