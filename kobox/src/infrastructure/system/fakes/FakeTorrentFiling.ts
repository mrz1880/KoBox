import type { TorrentFilingPort } from '../../../domain/torrent/ports.js';
import type { Username } from '../../../domain/user/Username.js';

export class FakeTorrentFiling implements TorrentFilingPort {
  readonly filed: { file: string; folder: string }[] = [];

  file(_username: Username, torrentFile: string, folder: string): Promise<void> {
    this.filed.push({ file: torrentFile, folder });
    return Promise.resolve();
  }
}
