import type { DownloadState } from '../../../domain/space/DownloadPause.js';
import type { MemberDownloadsPort } from '../../../domain/space/ports.js';
import type { InfoHash } from '../../../domain/torrent/InfoHash.js';
import type { ScgiPort } from '../../../domain/user/Port.js';

export interface DownloadCall {
  readonly scgiPort: number;
  readonly infoHash: string;
}

// Each member's downloads as a test sets them; an rTorrent never set holds
// none. A pause stops the download and a resume starts it, as rTorrent would.
export class FakeMemberDownloads implements MemberDownloadsPort {
  readonly paused: DownloadCall[] = [];
  readonly resumed: DownloadCall[] = [];
  private readonly downloads = new Map<number, DownloadState[]>();
  private readonly failures = new Map<number, Error>();

  holds(scgiPort: number, downloads: readonly DownloadState[]): void {
    this.downloads.set(scgiPort, [...downloads]);
  }

  silent(scgiPort: number, error: Error): void {
    this.failures.set(scgiPort, error);
  }

  listDownloads(scgiPort: ScgiPort): Promise<readonly DownloadState[]> {
    const failure = this.failures.get(scgiPort.value);
    if (failure !== undefined) {
      return Promise.reject(failure);
    }
    return Promise.resolve(this.downloads.get(scgiPort.value) ?? []);
  }

  pause(scgiPort: ScgiPort, infoHash: InfoHash): Promise<void> {
    this.paused.push({ scgiPort: scgiPort.value, infoHash: infoHash.value });
    this.setStarted(scgiPort.value, infoHash, false);
    return Promise.resolve();
  }

  resume(scgiPort: ScgiPort, infoHash: InfoHash): Promise<void> {
    this.resumed.push({ scgiPort: scgiPort.value, infoHash: infoHash.value });
    this.setStarted(scgiPort.value, infoHash, true);
    return Promise.resolve();
  }

  private setStarted(scgiPort: number, infoHash: InfoHash, started: boolean): void {
    const downloads = this.downloads.get(scgiPort) ?? [];
    this.downloads.set(
      scgiPort,
      downloads.map((download) =>
        download.infoHash.equals(infoHash) ? { ...download, started } : download,
      ),
    );
  }
}
