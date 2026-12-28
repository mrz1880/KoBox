import { eq } from 'drizzle-orm';
import { countFailure } from '../../domain/portal/policy.js';
import type { LoginAttempt, LoginAttemptsPort } from '../../domain/portal/ports.js';
import { Username } from '../../domain/user/Username.js';
import type { KoboxDatabase } from './db.js';
import { loginAttempts } from './schema.js';

export class SqliteLoginAttemptsRepository implements LoginAttemptsPort {
  constructor(private readonly db: KoboxDatabase) {}

  get(username: Username): Promise<LoginAttempt | undefined> {
    const row = this.db.orm
      .select()
      .from(loginAttempts)
      .where(eq(loginAttempts.username, username.value))
      .get();
    if (row === undefined) {
      return Promise.resolve(undefined);
    }
    return Promise.resolve({
      username: Username.parse(row.username),
      failures: row.failures,
      ...(row.lockedUntil !== null && { lockedUntil: row.lockedUntil }),
    });
  }

  // the write lock is taken before the count is read, so no other process
  // counts from the same one
  recordFailure(username: Username, now: string): Promise<void> {
    this.db.orm.transaction(
      (tx) => {
        const row = tx
          .select({ failures: loginAttempts.failures })
          .from(loginAttempts)
          .where(eq(loginAttempts.username, username.value))
          .get();
        const { failures, lockedUntil = null } = countFailure(row?.failures ?? 0, now);
        tx.insert(loginAttempts)
          .values({ username: username.value, failures, lockedUntil })
          .onConflictDoUpdate({ target: loginAttempts.username, set: { failures, lockedUntil } })
          .run();
      },
      { behavior: 'immediate' },
    );
    return Promise.resolve();
  }

  clear(username: Username): Promise<void> {
    this.db.orm.delete(loginAttempts).where(eq(loginAttempts.username, username.value)).run();
    return Promise.resolve();
  }
}
