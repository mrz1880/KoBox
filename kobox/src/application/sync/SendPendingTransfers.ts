import type { HostKeyFingerprint } from '../../domain/sync/HostKeyFingerprint.js';
import { carriedBy, type SendPass } from '../../domain/sync/SendPass.js';
import type { TorrentInstanceRepository } from '../../domain/torrent/ports.js';
import type { SyncDestination } from '../../domain/sync/SyncDestination.js';
import type { SyncTransfer } from '../../domain/sync/SyncTransfer.js';
import { TransferFailure } from '../../domain/sync/TransferFailure.js';
import type { WallClockHour } from '../../domain/sync/WallClockHour.js';
import type {
  FileTransferPort,
  LocalFileFactsPort,
  RemotePasswordOpenerPort,
  SyncDestinationRepository,
  SyncTransferRepository,
} from '../../domain/sync/ports.js';
import { isActiveMember } from '../user/isActiveMember.js';
import type { MailOutboxPort } from '../maintenance/MailOutboxPort.js';
import { mailLanguageOf } from '../portal/mailLanguage.js';
import { transferMail } from './transferMail.js';
import type { PortalCredentialsPort } from '../../domain/portal/ports.js';
import type { UserRepository } from '../../domain/user/ports.js';
import type { Username } from '../../domain/user/Username.js';

interface Deps {
  readonly users: UserRepository;
  // where a member's choice of language is kept, for the mails
  readonly credentials: Pick<PortalCredentialsPort, 'find'>;
  readonly destinations: SyncDestinationRepository;
  readonly transfers: SyncTransferRepository;
  // the folders and how each one sends: they decide what an immediate pass carries
  readonly instances: Pick<TorrentInstanceRepository, 'findByUsername'>;
  // what the member chose to hear about goes out through the mail queue
  readonly outbox: MailOutboxPort;
  readonly opener: RemotePasswordOpenerPort;
  readonly transport: FileTransferPort;
  readonly facts: LocalFileFactsPort;
  readonly clock: () => string;
  // the box's clock right now, so the pass can tell whose turn it is
  readonly wallClock: () => WallClockHour;
}

// The pass that carries waiting downloads across. Runs in the ROOT WORKER: it
// opens sealed passwords and reads files under members' homes.
//
// One hourly system pass, not a crontab per member. MySB wrote a cron line into
// each member's crontab so they could pick their hour; the hour is still theirs,
// but nothing here writes into anybody's crontab.
export class SendPendingTransfers {
  // the members whose files are leaving, and when each one is done
  private readonly sending = new Map<string, Promise<void>>();

  constructor(private readonly deps: Deps) {}

  // The scheduled pass takes on whoever's hour has come; an immediate one
  // sends, whatever the hour, what of its member's queue leaves straight away
  // (see SendPass).
  async execute(pass: SendPass): Promise<void> {
    // side by side: one member's slow line must not hold the others' files, nor
    // their broken destination stop them
    await Promise.allSettled(
      (await this.membersOf(pass)).map((username) => this.inTurn(username, pass)),
    );
  }

  // One pass at a time for a member, or two would send the same file. A
  // scheduled one leaves alone whoever is being served, their hour unspent; an
  // immediate one waits, since what just finished may not be in that pass.
  private async inTurn(username: Username, pass: SendPass): Promise<void> {
    for (
      let current = this.sending.get(username.value);
      current !== undefined;
      current = this.sending.get(username.value)
    ) {
      if (pass.kind === 'scheduled') {
        return;
      }
      await current.catch(() => undefined);
    }
    const mine = this.forMember(username, pass);
    this.sending.set(username.value, mine);
    try {
      await mine;
    } finally {
      this.sending.delete(username.value);
    }
  }

  private async membersOf(pass: SendPass): Promise<readonly Username[]> {
    switch (pass.kind) {
      case 'scheduled':
        return (await this.deps.users.listAll()).map((user) => user.username);
      case 'immediate':
        return [pass.member];
    }
  }

  private async forMember(username: Username, pass: SendPass): Promise<void> {
    const destination = await this.deps.destinations.findByUsername(username);
    if (destination === undefined) {
      return; // nothing configured: nothing to send, and not an error
    }
    if (pass.kind === 'scheduled' && !(await this.takeOnInScheduledPass(destination))) {
      return; // not their hour yet
    }
    // the files per pass count what this pass carries, so what waits for the
    // hour never takes the place of what leaves at once
    const waiting = destination.batchSize.takeFrom(
      carriedBy(
        pass,
        await this.deps.transfers.listWaiting(username),
        await this.deps.instances.findByUsername(username),
      ),
    );
    if (waiting.length === 0) {
      return;
    }
    const password = await this.deps.opener.open(destination.sealedPassword);
    let identity: HostKeyFingerprint | undefined;
    for (const transfer of waiting) {
      if (!(await isActiveMember(this.deps.users, username))) {
        break; // closed since: the rest stays where it is
      }
      identity = (await this.sendOne(transfer, destination, password)) ?? identity;
    }
    if (identity !== undefined) {
      await this.recordIdentity(destination, identity);
    }
  }

  // Whether this scheduled pass sends the member's queue. It records that it
  // took them on, due or not, before anything is sent: the next pass then
  // knows which hours it missed (see SendHour.isDueAt).
  private async takeOnInScheduledPass(destination: SyncDestination): Promise<boolean> {
    const now = this.deps.wallClock();
    await this.deps.destinations.save(destination.recordScheduledPass(now));
    return destination.isDueForScheduledPassAt(now);
  }

  // The machine's identity, as this pass met it, goes where the check puts it.
  // Read again first: the member may have saved their destination while the
  // files went out, and that save must not be undone.
  private async recordIdentity(
    contacted: SyncDestination,
    identity: HostKeyFingerprint,
  ): Promise<void> {
    const current = await this.deps.destinations.findByUsername(contacted.username);
    if (current !== undefined) {
      await this.deps.destinations.save(current.recognise(identity, contacted));
    }
  }

  // what the machine presented itself as, when the transfer reached it
  private async sendOne(
    transfer: SyncTransfer,
    destination: SyncDestination,
    password: Awaited<ReturnType<RemotePasswordOpenerPort['open']>>,
  ): Promise<HostKeyFingerprint | undefined> {
    // the attempt is recorded before the copy starts: a pass killed mid-transfer
    // must still leave a trace that it tried
    const sending = transfer.start(this.deps.clock());
    await this.deps.transfers.save(sending);

    if (!(await this.deps.facts.exists(transfer.source))) {
      // the member deleted it between the download finishing and the pass
      await this.finish(
        sending.fail(TransferFailure.explained('source-gone'), this.deps.clock()),
        destination,
      );
      return undefined;
    }
    const remoteFolder = (await this.deps.facts.isDirectory(transfer.source))
      ? destination.folderFor(transfer.label.value)
      : destination.folderForLoneFile(transfer.label.value, transfer.name);

    const outcome = await this.deps.transport.send({
      destination,
      password,
      source: transfer.source,
      remoteFolder,
    });
    await this.finish(
      outcome.ok
        ? sending.succeed(this.deps.clock())
        : sending.fail(
            outcome.failure ?? TransferFailure.explained('unexplained'),
            this.deps.clock(),
          ),
      destination,
    );
    return outcome.identity;
  }

  private async finish(transfer: SyncTransfer, destination: SyncDestination): Promise<void> {
    await this.deps.transfers.save(transfer);
    if (destination.wantsMailAbout(transfer.state)) {
      await this.tell(transfer);
    }
  }

  // Best-effort: the transfer is recorded either way, and a mail that cannot
  // be queued must not turn a file that arrived into a failed pass.
  private async tell(transfer: SyncTransfer): Promise<void> {
    try {
      const user = await this.deps.users.findByUsername(transfer.username);
      if (user === undefined) {
        return;
      }
      const login = await this.deps.credentials.find(transfer.username);
      await this.deps.outbox.enqueue(
        {
          recipient: user.email.value,
          ...transferMail(transfer, mailLanguageOf(login?.language)),
        },
        this.deps.clock(),
      );
    } catch {
      return;
    }
  }
}
