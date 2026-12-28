import { countFailure } from '../../domain/portal/policy.js';
import type { LoginAttempt, LoginAttemptsPort } from '../../domain/portal/ports.js';
import type { Username } from '../../domain/user/Username.js';

export class InMemoryLoginAttemptsRepository implements LoginAttemptsPort {
  private readonly rows = new Map<string, LoginAttempt>();

  get(username: Username): Promise<LoginAttempt | undefined> {
    return Promise.resolve(this.rows.get(username.value));
  }

  recordFailure(username: Username, now: string): Promise<void> {
    const soFar = this.rows.get(username.value)?.failures ?? 0;
    this.rows.set(username.value, { username, ...countFailure(soFar, now) });
    return Promise.resolve();
  }

  clear(username: Username): Promise<void> {
    this.rows.delete(username.value);
    return Promise.resolve();
  }
}
