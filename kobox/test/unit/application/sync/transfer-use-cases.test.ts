import { describe, expect, it } from 'vitest';
import { TransferFailure } from '../../../../src/domain/sync/TransferFailure.js';
import { QueueFinishedDownload } from '../../../../src/application/sync/QueueFinishedDownload.js';
import { QueueFolderBacklog } from '../../../../src/application/sync/QueueFolderBacklog.js';
import { InfoHash } from '../../../../src/domain/torrent/InfoHash.js';
import { Torrent } from '../../../../src/domain/torrent/Torrent.js';
import { InMemoryTorrentRepository } from '../../../../src/infrastructure/persistence/InMemoryTorrentRepository.js';
import { RequeueTransfer } from '../../../../src/application/sync/RequeueTransfer.js';
import { ResumeInterruptedTransfers } from '../../../../src/application/sync/ResumeInterruptedTransfers.js';
import { SendPendingTransfers } from '../../../../src/application/sync/SendPendingTransfers.js';
import { immediatePassFor, SCHEDULED_PASS } from '../../../../src/domain/sync/SendPass.js';
import { LocalPath } from '../../../../src/domain/sync/LocalPath.js';
import { SyncTransfer } from '../../../../src/domain/sync/SyncTransfer.js';
import { LoneFilePlacement } from '../../../../src/domain/sync/LoneFilePlacement.js';
import { RemoteAccount } from '../../../../src/domain/sync/RemoteAccount.js';
import { RemoteHost } from '../../../../src/domain/sync/RemoteHost.js';
import { RemotePassword } from '../../../../src/domain/sync/RemotePassword.js';
import { RemotePath } from '../../../../src/domain/sync/RemotePath.js';
import { RemotePort } from '../../../../src/domain/sync/RemotePort.js';
import { SendHour } from '../../../../src/domain/sync/SendHour.js';
import { SyncDestination } from '../../../../src/domain/sync/SyncDestination.js';
import type { TransferMails } from '../../../../src/domain/sync/TransferMails.js';
import { InMemoryJobQueue } from '../../../../src/infrastructure/persistence/InMemoryJobQueue.js';
import { InMemoryMailOutbox } from '../../../../src/infrastructure/persistence/InMemoryMailOutbox.js';
import { TransferBatchSize } from '../../../../src/domain/sync/TransferBatchSize.js';
import type {
  FileTransferPort,
  LocalFileFactsPort,
  TransferOutcome,
} from '../../../../src/domain/sync/ports.js';
import { Label } from '../../../../src/domain/torrent/Label.js';
import { SyncMode } from '../../../../src/domain/torrent/SyncMode.js';
import { TorrentInstance } from '../../../../src/domain/torrent/TorrentInstance.js';
import { InMemorySyncDestinationRepository } from '../../../../src/infrastructure/persistence/InMemorySyncDestinationRepository.js';
import { InMemorySyncTransferRepository } from '../../../../src/infrastructure/persistence/InMemorySyncTransferRepository.js';
import { InMemoryTorrentInstanceRepository } from '../../../../src/infrastructure/persistence/InMemoryTorrentInstanceRepository.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { RtorrentPort, ScgiPort } from '../../../../src/domain/user/Port.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { UserBuilder } from '../../../builders/UserBuilder.js';
import { WallClockHour } from '../../../../src/domain/sync/WallClockHour.js';
import { Language } from '../../../../src/domain/portal/Language.js';
import type { PortalCredentialsPort } from '../../../../src/domain/portal/ports.js';

const NOW = '2026-08-15 10:00:00';
const alice = Username.parse('alice');
const films = Label.parse('Films');
const SOURCE = '/home/alice/rtorrent/complete/Films/Some.Film.2024.mkv';

async function instancesWith(mode: SyncMode): Promise<InMemoryTorrentInstanceRepository> {
  const instances = new InMemoryTorrentInstanceRepository();
  const provisioned = TorrentInstance.provision({
    username: alice,
    scgiPort: ScgiPort.parse(51101),
    rtorrentPort: RtorrentPort.parse(45000),
  }).instance;
  await instances.save(provisioned.addWatchDir(films).instance.setSyncMode(films, mode));
  return instances;
}

function aDestination(overrides: Partial<{ batchSize: TransferBatchSize; hour: SendHour }> = {}) {
  return SyncDestination.define({
    username: alice,
    host: RemoteHost.parse('nas.example.org'),
    port: RemotePort.parse(22),
    account: RemoteAccount.parse('seedbox'),
    sealedPassword: 'sealed',
    path: RemotePath.parse('/volume1/torrents'),
    batchSize: overrides.batchSize ?? TransferBatchSize.unlimited(),
    placement: LoneFilePlacement.besideTheOthers,
    sendHour: overrides.hour ?? SendHour.parse(2),
  });
}

class RecordingTransport implements FileTransferPort {
  readonly sent: { source: string; remoteFolder: string }[] = [];

  constructor(private readonly outcome: TransferOutcome = { ok: true }) {}

  send(request: { source: LocalPath; remoteFolder: string }): Promise<TransferOutcome> {
    this.sent.push({ source: request.source.value, remoteFolder: request.remoteFolder });
    return Promise.resolve(this.outcome);
  }
}

// alice chose English: these tests read the English mails
const readsEnglish: Pick<PortalCredentialsPort, 'find'> = {
  find: () => Promise.resolve({ username: alice, role: 'user', language: Language.en }),
};

// the hour aDestination sends at, on the day of these tests
const AT_SEND_HOUR = '2026-08-15 02';

function withLastPass(destination: SyncDestination, lastPass: string | undefined) {
  return lastPass === undefined
    ? destination
    : destination.recordScheduledPass(WallClockHour.parse(lastPass));
}

const everythingIsAFile: LocalFileFactsPort = {
  isDirectory: () => Promise.resolve(false),
  exists: () => Promise.resolve(true),
};

describe('QueueFinishedDownload', () => {
  async function queueWith(mode: SyncMode, source = SOURCE) {
    const transfers = new InMemorySyncTransferRepository();
    const useCase = new QueueFinishedDownload({
      instances: await instancesWith(mode),
      transfers,
      clock: () => NOW,
    });
    const verdict = await useCase.execute({ username: alice, label: films, source });
    return { verdict, transfers, useCase };
  }

  it('should_queue_nothing_for_a_folder_the_member_keeps_here', async () => {
    const { verdict, transfers } = await queueWith(SyncMode.off);

    expect(verdict.queued).toBe(false);
    expect(await transfers.countByState(alice, 'waiting')).toBe(0);
  });

  it('should_queue_it_for_the_next_pass_when_that_is_what_was_asked', async () => {
    const { verdict, transfers } = await queueWith(SyncMode.scheduled);

    expect(verdict).toEqual({ queued: true, sendNow: false });
    expect(await transfers.countByState(alice, 'waiting')).toBe(1);
  });

  it('should_ask_for_it_to_go_out_now_when_the_folder_says_straight_away', async () => {
    const { verdict } = await queueWith(SyncMode.immediate);

    expect(verdict).toEqual({ queued: true, sendNow: true });
  });

  it('should_ignore_a_path_outside_the_members_own_home', async () => {
    // the path comes from a shim a member controls and the ROOT worker reads it
    const { verdict, transfers } = await queueWith(SyncMode.immediate, '/home/boss/secrets/x.mkv');

    expect(verdict.queued).toBe(false);
    expect(await transfers.countByState(alice, 'waiting')).toBe(0);
  });

  it('should_queue_the_same_download_only_once', async () => {
    // rTorrent can fire `finished` more than once for one torrent, and the
    // legacy stacked a duplicate every time it did
    const { transfers, useCase } = await queueWith(SyncMode.scheduled);

    const second = await useCase.execute({ username: alice, label: films, source: SOURCE });

    expect(second.queued).toBe(false);
    expect(await transfers.countByState(alice, 'waiting')).toBe(1);
  });
});

describe('SendPendingTransfers', () => {
  async function world(
    options: {
      // the box's clock at this pass; aDestination sends at 02:00
      now?: string;
      // when the scheduled pass last took the member on
      lastPass?: string;
      batchSize?: TransferBatchSize;
      mails?: TransferMails;
      outcome?: TransferOutcome;
      // how alice's Films folder sends; "a bit later" unless a test says
      filmsMode?: SyncMode;
    } = {},
  ) {
    const users = new InMemoryUserRepository();
    await users.save(new UserBuilder().build());
    const destinations = new InMemorySyncDestinationRepository();
    await destinations.save(
      withLastPass(
        aDestination({
          ...(options.batchSize !== undefined && { batchSize: options.batchSize }),
        }).withTransferMails(options.mails ?? 'never'),
        options.lastPass,
      ),
    );
    const transfers = new InMemorySyncTransferRepository();
    const transport = new RecordingTransport(options.outcome);
    let now = options.now ?? AT_SEND_HOUR;
    const outbox = new InMemoryMailOutbox();
    const useCase = new SendPendingTransfers({
      users,
      credentials: readsEnglish,
      destinations,
      transfers,
      instances: await instancesWith(options.filmsMode ?? SyncMode.scheduled),
      outbox,
      opener: { open: () => Promise.resolve(RemotePassword.parse('opened')) },
      transport,
      facts: everythingIsAFile,
      clock: () => NOW,
      wallClock: () => WallClockHour.parse(now),
    });
    // the clock moves on to the next pass
    const passAt = (raw: string): void => {
      now = raw;
    };
    return { transfers, transport, outbox, useCase, passAt };
  }

  async function queueOne(
    transfers: InMemorySyncTransferRepository,
    name: string,
  ): Promise<void> {
    await transfers.queue(
      SyncTransfer.queue({
        username: alice,
        label: films,
        source: LocalPath.parse(`/home/alice/rtorrent/complete/Films/${name}`),
        queuedAt: NOW,
      }),
    );
  }

  // asked by a member: MySB mailed every arrival, and that is how they learnt
  // a new episode was in; others want no mail at all
  it('should_mail_the_member_about_a_transfer_only_as_they_chose', async () => {
    const mailsFor = async (mails: TransferMails, outcome: TransferOutcome) => {
      const { transfers, outbox, useCase } = await world({ mails, outcome });
      await queueOne(transfers, 'Some.Episode.mkv');
      await useCase.execute(SCHEDULED_PASS);
      return (await outbox.listDue(NOW, 10)).map((mail) => `${mail.recipient}: ${mail.subject}`);
    };
    const failed: TransferOutcome = { ok: false, failure: TransferFailure.explained('no-room') };

    expect(await mailsFor('never', failed)).toEqual([]);
    expect(await mailsFor('failures', { ok: true })).toEqual([]);
    expect(await mailsFor('failures', failed)).toEqual([
      'alice@example.org: Some.Episode.mkv did not arrive',
    ]);
    expect(await mailsFor('every', { ok: true })).toEqual([
      'alice@example.org: Some.Episode.mkv arrived',
    ]);
  });

  it('should_send_what_is_waiting_when_the_members_hour_has_come', async () => {
    const { transfers, transport, useCase } = await world({ now: AT_SEND_HOUR });
    await queueOne(transfers, 'a.mkv');

    await useCase.execute(SCHEDULED_PASS);

    expect(transport.sent).toHaveLength(1);
    expect(await transfers.countByState(alice, 'sent')).toBe(1);
  });

  it('should_wait_for_their_hour_rather_than_sending_at_any_time', async () => {
    // a member on a slow link picked the middle of the night on purpose
    const { transfers, transport, useCase } = await world({ now: '2026-08-15 14' });
    await queueOne(transfers, 'a.mkv');

    await useCase.execute(SCHEDULED_PASS);

    expect(transport.sent).toHaveLength(0);
    expect(await transfers.countByState(alice, 'waiting')).toBe(1);
  });

  // the worker was down at 02:00: the member must not lose a day
  it('should_catch_up_on_the_members_hour_when_no_pass_ran_then', async () => {
    const { transfers, transport, useCase } = await world({
      lastPass: '2026-08-15 01',
      now: '2026-08-15 05',
    });
    await queueOne(transfers, 'a.mkv');

    await useCase.execute(SCHEDULED_PASS);

    expect(transport.sent).toHaveLength(1);
  });

  // the pass at 01:00 ran, the ones from 02:00 to 04:00 did not
  it('should_remember_each_pass_so_the_next_one_knows_what_it_missed', async () => {
    const { transfers, transport, useCase, passAt } = await world({ now: '2026-08-15 01' });
    await useCase.execute(SCHEDULED_PASS);
    await queueOne(transfers, 'a.mkv');

    passAt('2026-08-15 05');
    await useCase.execute(SCHEDULED_PASS);

    expect(transport.sent).toHaveLength(1);
  });

  // what is queued after the member's hour went waits for the next one
  it('should_not_send_again_after_the_pass_that_took_the_member_on_at_their_hour', async () => {
    const { transfers, transport, useCase, passAt } = await world({ now: AT_SEND_HOUR });
    await useCase.execute(SCHEDULED_PASS);
    await queueOne(transfers, 'a.mkv');

    passAt('2026-08-15 03');
    await useCase.execute(SCHEDULED_PASS);

    expect(transport.sent).toHaveLength(0);
  });

  it('should_send_a_straight_away_folders_transfers_on_an_immediate_pass_whatever_the_hour', async () => {
    const { transfers, transport, useCase } = await world({
      now: '2026-08-15 14',
      filmsMode: SyncMode.immediate,
    });
    await queueOne(transfers, 'a.mkv');

    await useCase.execute(immediatePassFor(alice));

    expect(transport.sent).toHaveLength(1);
  });

  // a member's immediate pass is for what they asked to go out at once, not
  // for what they chose to keep for their hour
  it('should_leave_a_bit_later_folders_transfers_to_the_members_hour_on_an_immediate_pass', async () => {
    const { transfers, transport, useCase } = await world({
      now: '2026-08-15 14',
      filmsMode: SyncMode.scheduled,
    });
    await queueOne(transfers, 'a.mkv');

    await useCase.execute(immediatePassFor(alice));

    expect(transport.sent).toHaveLength(0);
    expect(await transfers.countByState(alice, 'waiting')).toBe(1);
  });

  // what waits for the hour must not use up the files an immediate pass may send
  it('should_count_only_what_leaves_at_once_against_the_files_per_pass', async () => {
    const { transfers, transport, useCase } = await world({
      now: '2026-08-15 14',
      filmsMode: SyncMode.immediate,
      batchSize: TransferBatchSize.parse(1),
    });
    await transfers.queue(
      SyncTransfer.queue({
        username: alice,
        label: Label.parse('Series'),
        source: LocalPath.parse('/home/alice/rtorrent/complete/Series/Some.Episode.mkv'),
        queuedAt: NOW,
      }),
    );
    await queueOne(transfers, 'a.mkv');

    await useCase.execute(immediatePassFor(alice));

    expect(transport.sent.map((sent) => sent.source)).toEqual([
      '/home/alice/rtorrent/complete/Films/a.mkv',
    ]);
  });

  it('should_take_on_no_more_than_the_member_allowed_in_one_pass', async () => {
    const { transfers, transport, useCase } = await world({
      now: AT_SEND_HOUR,
      batchSize: TransferBatchSize.parse(2),
    });
    for (const name of ['a.mkv', 'b.mkv', 'c.mkv']) {
      await queueOne(transfers, name);
    }

    await useCase.execute(SCHEDULED_PASS);

    expect(transport.sent).toHaveLength(2);
    expect(await transfers.countByState(alice, 'waiting')).toBe(1);
  });

  it('should_put_a_lone_file_in_its_own_folder_when_that_is_what_scrapers_need', async () => {
    const users = new InMemoryUserRepository();
    await users.save(new UserBuilder().build());
    const destinations = new InMemorySyncDestinationRepository();
    await destinations.save(aDestination().withPlacement(LoneFilePlacement.inItsOwnFolder));
    const transfers = new InMemorySyncTransferRepository();
    const transport = new RecordingTransport();
    await queueOne(transfers, 'Some.Film.2024.mkv');

    await new SendPendingTransfers({
      users,
      credentials: readsEnglish,
      destinations,
      transfers,
      instances: new InMemoryTorrentInstanceRepository(),
      outbox: new InMemoryMailOutbox(),
      opener: { open: () => Promise.resolve(RemotePassword.parse('opened')) },
      transport,
      facts: everythingIsAFile,
      clock: () => NOW,
      wallClock: () => WallClockHour.parse(AT_SEND_HOUR),
    }).execute(SCHEDULED_PASS);

    expect(transport.sent[0]?.remoteFolder).toBe('/volume1/torrents/Films/Some.Film.2024');
  });

  it('should_record_why_a_transfer_failed_instead_of_losing_it', async () => {
    const users = new InMemoryUserRepository();
    await users.save(new UserBuilder().build());
    const destinations = new InMemorySyncDestinationRepository();
    await destinations.save(aDestination());
    const transfers = new InMemorySyncTransferRepository();
    await queueOne(transfers, 'a.mkv');

    await new SendPendingTransfers({
      users,
      credentials: readsEnglish,
      destinations,
      transfers,
      instances: new InMemoryTorrentInstanceRepository(),
      outbox: new InMemoryMailOutbox(),
      opener: { open: () => Promise.resolve(RemotePassword.parse('opened')) },
      transport: new RecordingTransport({ ok: false, failure: TransferFailure.explained('no-room') }),
      facts: everythingIsAFile,
      clock: () => NOW,
      wallClock: () => WallClockHour.parse(AT_SEND_HOUR),
    }).execute(SCHEDULED_PASS);

    const recent = await transfers.listRecent(alice, 10);
    expect(recent[0]?.state).toBe('failed');
    expect(recent[0]?.failure).toEqual(TransferFailure.explained('no-room'));
  });

  it('should_say_so_when_the_file_is_gone_rather_than_blaming_the_connection', async () => {
    const users = new InMemoryUserRepository();
    await users.save(new UserBuilder().build());
    const destinations = new InMemorySyncDestinationRepository();
    await destinations.save(aDestination());
    const transfers = new InMemorySyncTransferRepository();
    const transport = new RecordingTransport();
    await queueOne(transfers, 'a.mkv');

    await new SendPendingTransfers({
      users,
      credentials: readsEnglish,
      destinations,
      transfers,
      instances: new InMemoryTorrentInstanceRepository(),
      outbox: new InMemoryMailOutbox(),
      opener: { open: () => Promise.resolve(RemotePassword.parse('opened')) },
      transport,
      facts: { isDirectory: () => Promise.resolve(false), exists: () => Promise.resolve(false) },
      clock: () => NOW,
      wallClock: () => WallClockHour.parse(AT_SEND_HOUR),
    }).execute(SCHEDULED_PASS);

    const recent = await transfers.listRecent(alice, 10);
    expect(recent[0]?.failure).toEqual(TransferFailure.explained('source-gone'));
    expect(transport.sent).toHaveLength(0);
  });
});

describe('RequeueTransfer', () => {
  async function aFailedTransfer(): Promise<{
    transfers: InMemorySyncTransferRepository;
    id: number;
  }> {
    const transfers = new InMemorySyncTransferRepository();
    const queued = await transfers.queue(
      SyncTransfer.queue({
        username: alice,
        label: films,
        source: LocalPath.parse(SOURCE),
        queuedAt: NOW,
      }),
    );
    if (queued?.id === undefined) {
      throw new Error('the fixture failed to queue a transfer');
    }
    await transfers.save(queued.start(NOW).fail(TransferFailure.explained('unexplained'), NOW));
    return { transfers, id: queued.id };
  }

  async function requeueWith(
    mode: SyncMode,
    transfers: InMemorySyncTransferRepository,
  ): Promise<RequeueTransfer> {
    return new RequeueTransfer({ transfers, instances: await instancesWith(mode), clock: () => NOW });
  }

  it('should_put_a_failed_transfer_back_in_the_queue', async () => {
    const { transfers, id } = await aFailedTransfer();

    await (await requeueWith(SyncMode.scheduled, transfers)).execute(alice, id);

    expect(await transfers.countByState(alice, 'waiting')).toBe(1);
  });

  it('should_refuse_to_touch_another_members_transfer', async () => {
    const { transfers, id } = await aFailedTransfer();

    const outcome = await (await requeueWith(SyncMode.immediate, transfers)).execute(
      Username.parse('boss'),
      id,
    );

    expect(await transfers.countByState(alice, 'failed')).toBe(1);
    // nothing was put back, so nothing is to be sent either
    expect(outcome).toBe('not-requeued');
  });

  it('should_say_it_goes_out_at_once_from_a_folder_that_sends_straight_away', async () => {
    const { transfers, id } = await aFailedTransfer();

    const outcome = await (await requeueWith(SyncMode.immediate, transfers)).execute(alice, id);

    expect(outcome).toBe('straight-away');
  });
});

// Stopping the worker kills the copy under way, which nobody took up again: the
// file stayed "on its way" for good.
describe('ResumeInterruptedTransfers', () => {
  async function resumeWith(mode: SyncMode) {
    const transfers = new InMemorySyncTransferRepository();
    const queue = new InMemoryJobQueue();
    const queued = async (name: string): Promise<SyncTransfer> => {
      const transfer = await transfers.queue(
        SyncTransfer.queue({
          username: alice,
          label: films,
          source: LocalPath.parse(`/home/alice/rtorrent/complete/Films/${name}`),
          queuedAt: NOW,
        }),
      );
      if (transfer === undefined) {
        throw new Error('the fixture failed to queue a transfer');
      }
      return transfer;
    };
    const resume = new ResumeInterruptedTransfers({
      transfers,
      requeue: new RequeueTransfer({ transfers, instances: await instancesWith(mode), clock: () => NOW }),
      queue,
    });
    return { transfers, queue, queued, resume };
  }

  it('should_put_back_in_the_queue_what_was_on_its_way_and_send_it_now', async () => {
    const { transfers, queue, queued, resume } = await resumeWith(SyncMode.immediate);
    await transfers.save((await queued('Cut.Film.mkv')).start(NOW));
    await transfers.save((await queued('Arrived.Film.mkv')).start(NOW).succeed(NOW));

    expect(await resume.execute()).toBe(1);

    expect((await transfers.listWaiting(alice)).map((transfer) => transfer.name)).toEqual(['Cut.Film.mkv']);
    expect(await transfers.countByState(alice, 'sent')).toBe(1);
    expect(queue.pending()).toEqual([
      { type: 'send-pending-transfers', payload: { username: 'alice' } },
    ]);
  });

  it('should_ask_for_one_pass_however_many_files_were_cut', async () => {
    const { transfers, queue, queued, resume } = await resumeWith(SyncMode.immediate);
    await transfers.save((await queued('Cut.Film.mkv')).start(NOW));
    await transfers.save((await queued('Other.Film.mkv')).start(NOW));

    expect(await resume.execute()).toBe(2);

    expect(queue.pending()).toHaveLength(1);
  });

  it('should_leave_it_to_the_members_hour_in_a_folder_that_waits_for_it', async () => {
    const { transfers, queue, queued, resume } = await resumeWith(SyncMode.scheduled);
    await transfers.save((await queued('Cut.Film.mkv')).start(NOW));

    await resume.execute();

    expect(await transfers.countByState(alice, 'waiting')).toBe(1);
    expect(queue.pending()).toEqual([]);
  });
});

describe('QueueFolderBacklog', () => {
  const tree = (name: string): string => `/home/alice/rtorrent/complete/Films/${name}`;

  async function backlogWith(mode: SyncMode, present: (path: string) => boolean = () => true) {
    const torrents = new InMemoryTorrentRepository();
    const finished = (hash: string, name: string, label = films) =>
      Torrent.load({ infoHash: InfoHash.parse(hash.repeat(40)), name, label }).complete(tree(name));
    await torrents.upsert(alice, finished('a', 'Old.Film.mkv'));
    await torrents.upsert(alice, finished('b', 'Gone.Film.mkv'));
    await torrents.upsert(alice, finished('c', 'Other.Show', Label.parse('Series')));
    // still downloading: half a file is nothing to send
    await torrents.upsert(
      alice,
      Torrent.load({ infoHash: InfoHash.parse('d'.repeat(40)), name: 'Busy.Film.mkv', label: films }),
    );
    const transfers = new InMemorySyncTransferRepository();
    const instances = await instancesWith(mode);
    const useCase = new QueueFolderBacklog({
      torrents,
      files: {
        isDirectory: () => Promise.resolve(false),
        exists: (path) => Promise.resolve(present(path.value)),
      },
      queueFinished: new QueueFinishedDownload({ instances, transfers, clock: () => NOW }),
    });
    return { useCase, transfers };
  }

  it('should_queue_the_finished_downloads_already_in_a_folder_set_to_send', async () => {
    // a folder switched from keep-it-here only queued what finished afterwards
    const { useCase, transfers } = await backlogWith(
      SyncMode.parse('immediate'),
      (path) => !path.endsWith('Gone.Film.mkv'),
    );

    const report = await useCase.execute({ username: alice, label: films });

    expect(report).toEqual({ queued: 1, sendNow: true });
    const waiting = await transfers.listWaiting(alice);
    expect(waiting.map((transfer) => transfer.source.value)).toEqual([tree('Old.Film.mkv')]);
    // asked twice, nothing goes twice
    expect(await useCase.execute({ username: alice, label: films })).toEqual({
      queued: 0,
      sendNow: false,
    });
  });

  it('should_queue_nothing_from_a_folder_kept_on_the_box', async () => {
    const { useCase, transfers } = await backlogWith(SyncMode.parse('off'));

    expect(await useCase.execute({ username: alice, label: films })).toEqual({
      queued: 0,
      sendNow: false,
    });
    expect(await transfers.listWaiting(alice)).toEqual([]);
  });
});
