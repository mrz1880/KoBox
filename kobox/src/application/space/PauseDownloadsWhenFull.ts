import { DownloadPause } from '../../domain/space/DownloadPause.js';
import type {
  MemberDownloadsPort,
  PausedDownloadRepository,
  SpaceNotificationPort,
} from '../../domain/space/ports.js';
import { messageOf } from '../../domain/shared/errorMessage.js';
import type { TorrentInstanceRepository } from '../../domain/torrent/ports.js';
import type { QuotaPort, UserRepository } from '../../domain/user/ports.js';
import type { Quota } from '../../domain/user/Quota.js';
import type { SeedboxUser } from '../../domain/user/SeedboxUser.js';
import type { ScgiPort } from '../../domain/user/Port.js';
import type { Username } from '../../domain/user/Username.js';

// Tells a member KoBox paused their downloads, and why.
export interface DownloadsPausedMailer {
  downloadsPaused(
    username: Username,
    facts: { readonly used: Quota; readonly allowance: Quota; readonly paused: number },
    at: string,
  ): Promise<void>;
}

interface Deps {
  readonly users: Pick<UserRepository, 'listAll'>;
  readonly instances: Pick<TorrentInstanceRepository, 'findByUsername'>;
  readonly quota: Pick<QuotaPort, 'getUsage'>;
  readonly downloads: MemberDownloadsPort;
  readonly paused: PausedDownloadRepository;
  readonly mailer: DownloadsPausedMailer;
  readonly notifications: SpaceNotificationPort;
  readonly clock: () => string;
}

// How many of a member's downloads a pass paused or started again.
export interface MovedDownloads {
  readonly username: Username;
  readonly downloads: number;
}

// A member whose space or rTorrent could not be read: they are looked at again
// at the next pass, and the operator is told why not this time.
export interface UnguardedMember {
  readonly username: Username;
  readonly error: string;
}

export interface FullSpacePass {
  readonly paused: readonly MovedDownloads[];
  readonly resumed: readonly MovedDownloads[];
  readonly unreadable: readonly UnguardedMember[];
}

// Pauses, every few minutes, the downloads of a member whose space is full,
// and starts them again once they made room (see DownloadPause). Without it,
// rTorrent writing past the allowance is killed, restarted by systemd and
// killed again. The member is mailed when their downloads first stop. One
// member whose rTorrent does not answer costs no other member their pass.
export class PauseDownloadsWhenFull {
  constructor(private readonly deps: Deps) {}

  async execute(): Promise<FullSpacePass> {
    const paused: MovedDownloads[] = [];
    const resumed: MovedDownloads[] = [];
    const unreadable: UnguardedMember[] = [];
    for (const user of await this.deps.users.listAll()) {
      const instance = await this.deps.instances.findByUsername(user.username);
      if (instance === undefined) {
        continue;
      }
      try {
        const moved = await this.guard(user, instance.scgiPort);
        if (moved.paused > 0) {
          paused.push({ username: user.username, downloads: moved.paused });
        }
        if (moved.resumed > 0) {
          resumed.push({ username: user.username, downloads: moved.resumed });
        }
      } catch (error) {
        unreadable.push({ username: user.username, error: messageOf(error) });
      }
    }
    return { paused, resumed, unreadable };
  }

  private async guard(
    user: SeedboxUser,
    scgiPort: ScgiPort,
  ): Promise<{ paused: number; resumed: number }> {
    const used = await this.deps.quota.getUsage(user.username);
    const pausedBefore = await this.deps.paused.find(user.username);
    const decision = DownloadPause.decide({
      downloads: await this.deps.downloads.listDownloads(scgiPort),
      pausedByKobox: pausedBefore,
      used,
      allowance: user.quota,
    });
    for (const infoHash of decision.pause) {
      await this.deps.downloads.pause(scgiPort, infoHash);
    }
    for (const infoHash of decision.resume) {
      await this.deps.downloads.resume(scgiPort, infoHash);
    }
    await this.deps.paused.replace(user.username, decision.pausedAfter);
    // one mail to the member and one notice to the admins when the downloads
    // first stop, not one per torrent dropped while the space is still full
    if (pausedBefore.length === 0 && decision.pause.length > 0) {
      await this.deps.mailer.downloadsPaused(
        user.username,
        { used, allowance: user.quota, paused: decision.pause.length },
        this.deps.clock(),
      );
      await this.deps.notifications.notify({
        type: 'DownloadsPausedForFullSpace',
        username: user.username.value,
        paused: decision.pause.length,
        usedBytes: used.toBytes(),
        allowanceBytes: user.quota.toBytes(),
      });
    }
    return { paused: decision.pause.length, resumed: decision.resume.length };
  }
}
