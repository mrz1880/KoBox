import { ServiceRestarts } from '../../../domain/security/ServiceRestarts.js';
import type { ServiceRestartsPort } from '../../../domain/security/ports.js';
import type { Username } from '../../../domain/user/Username.js';

// Every member's rTorrent was started by hand long ago and never restarted on
// its own, until a test says it keeps crashing.
export class FakeServiceRestarts implements ServiceRestartsPort {
  private readonly histories = new Map<string, ServiceRestarts>();

  crashing(username: Username, history: { automatic: number; lastStartedAt: string }): void {
    this.histories.set(username.value, ServiceRestarts.of(history));
  }

  restartsOf(username: Username): Promise<ServiceRestarts> {
    return Promise.resolve(
      this.histories.get(username.value) ??
        ServiceRestarts.of({ automatic: 0, lastStartedAt: '2026-01-01 00:00:00' }),
    );
  }
}
