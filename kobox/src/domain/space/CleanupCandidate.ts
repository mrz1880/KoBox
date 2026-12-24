import type { FinishedTorrent } from './FinishedTorrent.js';
import { wholeDaysSeeded } from './SeedRule.js';
import type { SeedRules } from './SeedRules.js';
import type { InfoHash } from '../torrent/InfoHash.js';
import type { Label } from '../torrent/Label.js';
import type { Quota } from '../user/Quota.js';

// Why a torrent may go: it gave back enough, or KoBox sync already put a copy
// on the member's own machine.
export type CleanupReason = 'seeded' | 'alreadySent';

type CompleteTorrent = FinishedTorrent & { readonly finishedAt: string };

// A finished torrent a member could delete to free space, with the reason the
// page shows them. Only `judge` builds a new one, so a candidate always has a
// reason that held when it was judged; `restore` reads one back from storage.
export class CleanupCandidate {
  readonly infoHash: InfoHash;
  readonly name: string;
  readonly size: Quota;
  readonly ratio: number;
  readonly finishedAt: string;
  readonly path: string;
  readonly label: Label | undefined;
  readonly reason: CleanupReason;

  private constructor(torrent: CompleteTorrent, reason: CleanupReason) {
    this.infoHash = torrent.infoHash;
    this.name = torrent.name;
    this.size = torrent.size;
    this.ratio = torrent.ratio;
    this.finishedAt = torrent.finishedAt;
    this.path = torrent.path;
    this.label = torrent.label;
    this.reason = reason;
  }

  // How many whole days it had seeded at `now`, an ISO instant.
  daysSeeded(now: string): number {
    return wholeDaysSeeded(this.finishedAt, now);
  }

  // Brings back a candidate judged earlier, as stored with its reason.
  static restore(
    judged: CompleteTorrent & { readonly reason: CleanupReason },
  ): CleanupCandidate {
    return new CleanupCandidate(judged, judged.reason);
  }

  // A torrent still downloading is never proposed, even if a partial copy was
  // sent. Neither is one KoBox sync is still sending or failed to send: its
  // copy on the member's machine is missing or incomplete, whatever it seeded.
  // Having been sent wins over having seeded: a copy on the member's machine
  // is the stronger reassurance before deleting.
  static judge(
    torrent: FinishedTorrent,
    context: {
      // a single rule judges a torrent the same way, whatever its folder
      readonly rule: Pick<SeedRules, 'isMetBy'>;
      readonly sentPaths: ReadonlySet<string>;
      readonly unsettledPaths: ReadonlySet<string>;
      readonly now: string;
    },
  ): CleanupCandidate | undefined {
    const { finishedAt } = torrent;
    if (finishedAt === undefined || context.unsettledPaths.has(torrent.path)) {
      return undefined;
    }
    const complete = { ...torrent, finishedAt };
    if (context.sentPaths.has(complete.path)) {
      return new CleanupCandidate(complete, 'alreadySent');
    }
    return context.rule.isMetBy(complete, context.now)
      ? new CleanupCandidate(complete, 'seeded')
      : undefined;
  }
}
