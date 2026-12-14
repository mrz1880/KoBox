import type { InfoHash } from '../torrent/InfoHash.js';
import type { Quota } from '../user/Quota.js';
import { QuotaPressure } from './QuotaPressure.js';

// A download in a member's rTorrent, as the space guard sees it.
export interface DownloadState {
  readonly infoHash: InfoHash;
  readonly started: boolean;
  readonly complete: boolean;
}

// What to stop, what to start again, and what KoBox holds paused afterwards.
export interface DownloadPauseDecision {
  readonly pause: readonly InfoHash[];
  readonly resume: readonly InfoHash[];
  readonly pausedAfter: readonly InfoHash[];
}

function isDownloading(download: DownloadState): boolean {
  return download.started && !download.complete;
}

// A download KoBox paused that is still sitting stopped: one the member
// removed, started again or saw complete is no longer KoBox's to hold.
function stillPaused(
  downloads: readonly DownloadState[],
  pausedByKobox: readonly InfoHash[],
): InfoHash[] {
  return pausedByKobox.filter((infoHash) =>
    downloads.some(
      (download) => download.infoHash.equals(infoHash) && !download.started && !download.complete,
    ),
  );
}

// Keeps a member's rTorrent from writing past their allowance. In a full
// space every download still running is paused, while what is complete keeps
// seeding. Once the space is back under the critical line, what KoBox paused
// is started again, and only that: a download the member stopped stays
// stopped. In between nothing moves, so a space hovering around one line does
// not pause and resume the same downloads at every pass.
export const DownloadPause = {
  decide(input: {
    readonly downloads: readonly DownloadState[];
    readonly pausedByKobox: readonly InfoHash[];
    readonly used: Quota;
    readonly allowance: Quota;
  }): DownloadPauseDecision {
    const held = stillPaused(input.downloads, input.pausedByKobox);
    if (QuotaPressure.isFull(input.used, input.allowance)) {
      const pause = input.downloads.filter(isDownloading).map((download) => download.infoHash);
      return { pause, resume: [], pausedAfter: [...held, ...pause] };
    }
    if (QuotaPressure.of(input.used, input.allowance) !== 'critical') {
      return { pause: [], resume: held, pausedAfter: [] };
    }
    return { pause: [], resume: [], pausedAfter: held };
  },
};
