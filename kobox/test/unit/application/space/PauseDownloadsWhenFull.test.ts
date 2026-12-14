import { beforeEach, describe, expect, it } from 'vitest';
import { PauseDownloadsWhenFull } from '../../../../src/application/space/PauseDownloadsWhenFull.js';
import { InfoHash } from '../../../../src/domain/torrent/InfoHash.js';
import { TorrentInstance } from '../../../../src/domain/torrent/TorrentInstance.js';
import { RtorrentPort, ScgiPort } from '../../../../src/domain/user/Port.js';
import { Quota } from '../../../../src/domain/user/Quota.js';
import type { SeedboxUser } from '../../../../src/domain/user/SeedboxUser.js';
import type { Username } from '../../../../src/domain/user/Username.js';
import { InMemoryPausedDownloadRepository } from '../../../../src/infrastructure/persistence/InMemoryPausedDownloadRepository.js';
import { InMemoryTorrentInstanceRepository } from '../../../../src/infrastructure/persistence/InMemoryTorrentInstanceRepository.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { FakeNotifications } from '../../../../src/infrastructure/system/fakes/FakeNotifications.js';
import { FakeMemberDownloads } from '../../../../src/infrastructure/system/fakes/FakeMemberDownloads.js';
import { FakeQuota } from '../../../../src/infrastructure/system/fakes/FakeQuota.js';
import { aUser } from '../../../builders/UserBuilder.js';

const A = InfoHash.parse('A'.repeat(40));
const B = InfoHash.parse('B'.repeat(40));
const SEEDING = InfoHash.parse('C'.repeat(40));
const ALICE_SCGI = 51101;
const BOB_SCGI = 51102;
const AT = '2026-12-14 15:10:00';

class RecordingMailer {
  readonly mailed: { username: string; paused: number }[] = [];

  downloadsPaused(
    username: Username,
    facts: { readonly used: Quota; readonly allowance: Quota; readonly paused: number },
  ): Promise<void> {
    this.mailed.push({ username: username.value, paused: facts.paused });
    return Promise.resolve();
  }
}

let alice: SeedboxUser;
let bob: SeedboxUser;
let quota: FakeQuota;
let downloads: FakeMemberDownloads;
let mailer: RecordingMailer;
let notifications: FakeNotifications;
let guard: PauseDownloadsWhenFull;

async function withRtorrent(
  users: InMemoryUserRepository,
  instances: InMemoryTorrentInstanceRepository,
  user: SeedboxUser,
  scgiPort: number,
): Promise<void> {
  await users.save(user);
  await instances.save(
    TorrentInstance.provision({
      username: user.username,
      scgiPort: ScgiPort.parse(scgiPort),
      rtorrentPort: RtorrentPort.parse(45000 + scgiPort - ALICE_SCGI),
    }).instance,
  );
}

beforeEach(async () => {
  alice = aUser().withUsername('alice').withQuota(Quota.gib(100)).build();
  bob = aUser().withUsername('bob').withQuota(Quota.gib(100)).build();
  const users = new InMemoryUserRepository();
  const instances = new InMemoryTorrentInstanceRepository();
  await withRtorrent(users, instances, alice, ALICE_SCGI);
  await withRtorrent(users, instances, bob, BOB_SCGI);
  quota = new FakeQuota();
  downloads = new FakeMemberDownloads();
  mailer = new RecordingMailer();
  notifications = new FakeNotifications();
  guard = new PauseDownloadsWhenFull({
    users,
    instances,
    quota,
    downloads,
    paused: new InMemoryPausedDownloadRepository(),
    mailer,
    notifications,
    clock: () => AT,
  });
});

describe('PauseDownloadsWhenFull', () => {
  // seen on 2026-12-14: seven seasons added at once filled a member's space,
  // and their rTorrent was killed for writing past it every twenty seconds
  it('should_pause_what_a_full_member_is_downloading_and_leave_a_member_with_room_alone', async () => {
    quota.setUsageForTest(alice.username, Quota.gib(96));
    quota.setUsageForTest(bob.username, Quota.gib(40));
    downloads.holds(ALICE_SCGI, [
      { infoHash: A, started: true, complete: false },
      { infoHash: SEEDING, started: true, complete: true },
    ]);
    downloads.holds(BOB_SCGI, [{ infoHash: B, started: true, complete: false }]);

    const pass = await guard.execute();

    expect(downloads.paused).toEqual([{ scgiPort: ALICE_SCGI, infoHash: A.value }]);
    expect(pass.paused).toEqual([{ username: alice.username, downloads: 1 }]);
  });

  it('should_start_again_what_it_paused_once_the_member_made_room', async () => {
    quota.setUsageForTest(alice.username, Quota.gib(96));
    downloads.holds(ALICE_SCGI, [{ infoHash: A, started: true, complete: false }]);
    await guard.execute();
    quota.setUsageForTest(alice.username, Quota.gib(70));

    const pass = await guard.execute();

    expect(downloads.resumed).toEqual([{ scgiPort: ALICE_SCGI, infoHash: A.value }]);
    expect(pass.resumed).toEqual([{ username: alice.username, downloads: 1 }]);
  });

  it('should_mail_a_member_when_their_downloads_are_first_paused_and_not_at_every_pass', async () => {
    quota.setUsageForTest(alice.username, Quota.gib(96));
    downloads.holds(ALICE_SCGI, [{ infoHash: A, started: true, complete: false }]);
    await guard.execute();
    // a torrent dropped while the space is still full is paused without a mail
    downloads.holds(ALICE_SCGI, [
      { infoHash: A, started: false, complete: false },
      { infoHash: B, started: true, complete: false },
    ]);

    await guard.execute();

    expect(downloads.paused.map((call) => call.infoHash)).toEqual([A.value, B.value]);
    expect(mailer.mailed).toEqual([{ username: 'alice', paused: 1 }]);
  });

  it('should_tell_the_admins_once_when_a_member_downloads_are_first_paused', async () => {
    quota.setUsageForTest(alice.username, Quota.gib(96));
    downloads.holds(ALICE_SCGI, [{ infoHash: A, started: true, complete: false }]);
    await guard.execute();
    downloads.holds(ALICE_SCGI, [
      { infoHash: A, started: false, complete: false },
      { infoHash: B, started: true, complete: false },
    ]);

    await guard.execute();

    expect(notifications.published).toEqual([
      {
        type: 'DownloadsPausedForFullSpace',
        username: 'alice',
        paused: 1,
        usedBytes: Quota.gib(96).toBytes(),
        allowanceBytes: Quota.gib(100).toBytes(),
      },
    ]);
  });

  it('should_go_on_with_the_others_when_a_member_rtorrent_does_not_answer', async () => {
    quota.setUsageForTest(alice.username, Quota.gib(96));
    quota.setUsageForTest(bob.username, Quota.gib(96));
    downloads.silent(ALICE_SCGI, new Error('connect ECONNREFUSED 127.0.0.1:51101'));
    downloads.holds(BOB_SCGI, [{ infoHash: B, started: true, complete: false }]);

    const pass = await guard.execute();

    expect(pass.unreadable).toEqual([
      { username: alice.username, error: 'connect ECONNREFUSED 127.0.0.1:51101' },
    ]);
    expect(downloads.paused).toEqual([{ scgiPort: BOB_SCGI, infoHash: B.value }]);
  });
});
