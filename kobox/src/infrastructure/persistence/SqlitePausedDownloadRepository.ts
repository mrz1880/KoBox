import { eq } from 'drizzle-orm';
import { InfoHash } from '../../domain/torrent/InfoHash.js';
import type { PausedDownloadRepository } from '../../domain/space/ports.js';
import type { Username } from '../../domain/user/Username.js';
import type { KoboxDatabase } from './db.js';
import { pausedDownloads } from './schema.js';

export class SqlitePausedDownloadRepository implements PausedDownloadRepository {
  constructor(private readonly db: KoboxDatabase) {}

  find(username: Username): Promise<readonly InfoHash[]> {
    const rows = this.db.orm
      .select({ infoHash: pausedDownloads.infoHash })
      .from(pausedDownloads)
      .where(eq(pausedDownloads.username, username.value))
      .all();
    return Promise.resolve(rows.map((row) => InfoHash.parse(row.infoHash)));
  }

  replace(username: Username, paused: readonly InfoHash[]): Promise<void> {
    this.db.orm.transaction((tx) => {
      tx.delete(pausedDownloads).where(eq(pausedDownloads.username, username.value)).run();
      if (paused.length > 0) {
        tx.insert(pausedDownloads)
          .values(paused.map((infoHash) => ({ username: username.value, infoHash: infoHash.value })))
          .run();
      }
    });
    return Promise.resolve();
  }
}
