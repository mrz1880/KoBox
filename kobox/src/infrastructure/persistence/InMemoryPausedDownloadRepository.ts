import type { InfoHash } from '../../domain/torrent/InfoHash.js';
import type { PausedDownloadRepository } from '../../domain/space/ports.js';
import type { Username } from '../../domain/user/Username.js';

export class InMemoryPausedDownloadRepository implements PausedDownloadRepository {
  private readonly paused = new Map<string, readonly InfoHash[]>();

  find(username: Username): Promise<readonly InfoHash[]> {
    return Promise.resolve(this.paused.get(username.value) ?? []);
  }

  replace(username: Username, paused: readonly InfoHash[]): Promise<void> {
    this.paused.set(username.value, [...paused]);
    return Promise.resolve();
  }
}
