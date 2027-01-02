import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SYNC_GROUP } from '../../domain/installation/platform.js';
import type { FileTransferPort, TransferOutcome } from '../../domain/sync/ports.js';
import { TransferFailure } from '../../domain/sync/TransferFailure.js';
import { runOrThrow, type CommandRequest, type CommandResult, type CommandRunner } from './CommandRunner.js';
import type { Username } from '../../domain/user/Username.js';
import { KNOWN_HOSTS_DIR, KnownHosts, presentsAnotherIdentity } from './KnownHosts.js';

// Large files over a home link: generous, but never unbounded. A transfer that
// hangs forever would hold the pass open behind it.
const TRANSFER_TIMEOUT_MS = 6 * 60 * 60 * 1000;

// rsync's exit status when a signal ended it: the worker is stopping, and
// systemd stops everything it started
const RSYNC_TOLD_TO_STOP = 20;

// Nothing failed: thrown, it leaves the transfer on its way and ends the pass,
// and the next start takes it up again.
function assertNotToldToStop(result: CommandResult): void {
  if (result.exitCode === RSYNC_TOLD_TO_STOP) {
    throw new Error('the transfer was told to stop');
  }
}

// The excerpt a release comes with, useless beside the whole. Tools on the
// member's machine remove these folders as they arrive, and rsync then reads as
// failed an episode that is there. Inside the download only: one that is itself
// called Sample is what the member asked for.
const SAMPLE_FOLDERS = '*/[Ss][Aa][Mm][Pp][Ll][Ee]/';

// What ssh and the member's machine say at every sign-in, whatever happens
// next: never why a file did not arrive.
const SIGN_IN_CHATTER = [
  'Warning: Permanently added ',
  '** ',
  'Could not chdir to home directory ',
] as const;

function firstErrorIn(stderr: string): string | undefined {
  return stderr
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '' && !SIGN_IN_CHATTER.some((said) => line.startsWith(said)));
}

// Turning rsync's and ssh's diagnostics into a failure a member can act on.
function explain(stderr: string, exitCode: number): TransferFailure {
  const text = stderr.toLowerCase();
  if (text.includes('permission denied')) {
    return TransferFailure.explained('refused');
  }
  if (presentsAnotherIdentity(stderr)) {
    return TransferFailure.explained('identity-changed');
  }
  if (text.includes('no space left')) {
    return TransferFailure.explained('no-room');
  }
  if (
    text.includes('connection unexpectedly closed') ||
    text.includes('connection reset') ||
    // the line went silent for longer than --timeout
    text.includes('io timeout after')
  ) {
    return TransferFailure.explained('dropped');
  }
  if (text.includes('connection refused') || text.includes('timed out')) {
    return TransferFailure.explained('no-answer');
  }
  const error = firstErrorIn(stderr);
  return error === undefined ? TransferFailure.stopped(exitCode) : TransferFailure.reported(error);
}

// The member's own account, under the group that keeps KoBox's sending out of
// their fair use. rsync takes aliases from ~/.popt, and an alias can name a
// command: it is given no home to find one in, or the member would run theirs
// under that group.
function asMemberForSync(username: Username, args: readonly string[]): CommandRequest {
  const groups = ['-g', SYNC_GROUP, '-G', username.value];
  return {
    command: 'runuser',
    args: ['-u', username.value, ...groups, '--', 'env', 'HOME=/nonexistent', 'rsync', ...args],
  };
}

type SendRequest = Parameters<FileTransferPort['send']>[0];

export class RsyncOverSshTransfer implements FileTransferPort {
  private readonly knownHosts: KnownHosts;

  constructor(
    private readonly runner: CommandRunner,
    knownHostsDir: string = KNOWN_HOSTS_DIR,
    private readonly scratchDir: string = tmpdir(),
  ) {
    this.knownHosts = new KnownHosts(runner, knownHostsDir);
  }

  async send(request: SendRequest): Promise<TransferOutcome> {
    // A machine never contacted has its identity recorded by this transfer,
    // as the check would have: a member who never tested the connection must
    // not see every transfer refused. A transfer never replaces a recorded
    // identity: only the member, testing the connection, can accept a new one.
    await this.knownHosts.prepare();
    const outcome = await this.carry(request);
    const identity = await this.knownHosts.identityOf(request.destination);
    return identity === undefined ? outcome : { ...outcome, identity };
  }

  private async carry(request: SendRequest): Promise<TransferOutcome> {
    const { destination, password, source, remoteFolder } = request;
    const remoteShellWith = (identity: readonly string[]): readonly string[] => {
      const sshOptions = [
        ...identity,
        '-p',
        String(destination.port.value),
        '-o',
        'PubkeyAuthentication=no',
        '-o',
        'ConnectTimeout=15',
        '-o',
        'NumberOfPasswordPrompts=1',
      ];
      return ['-e', `sshpass -e ssh ${sshOptions.join(' ')}`];
    };
    const remoteShell = remoteShellWith(this.knownHosts.sshOptions(destination.username));
    const target = `${destination.account.value}@${destination.host.value}`;
    const env = { SSHPASS: password.reveal() };
    // Copying into a folder that does not exist scatters files at the root of
    // the member's NAS, which is worse than not copying at all. The folders are
    // made by rsync itself, sending an empty tree of them: a Synology gives a
    // shell to administrators alone, so `mkdir -p` over ssh refused an
    // ordinary account allowed rsync. --recursive only: --archive would hand
    // the empty tree's own 0700 to the member's root folder.
    const root = destination.path.value;
    const relative = remoteFolder.startsWith(`${root}/`) ? remoteFolder.slice(root.length + 1) : '';
    const tree = mkdtempSync(join(this.scratchDir, 'kobox-sync-'));
    let made: CommandResult;
    try {
      mkdirSync(join(tree, relative), { recursive: true });
      made = await this.runner.run({
        command: 'rsync',
        args: ['--recursive', '--timeout=60', ...remoteShell, `${tree}/`, `${target}:${root}/`],
        env,
        timeoutMs: 60_000,
      });
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
    assertNotToldToStop(made);
    if (made.exitCode !== 0) {
      return { ok: false, failure: explain(made.stderr, made.exitCode) };
    }
    // ONE call. The legacy looped three times with its `break` commented out,
    // so every file crossed the link three times on every pass. Retry belongs to
    // the caller, which knows whether the failure is worth retrying.
    //
    // --partial --append-verify: a dropped connection resumes where it stopped
    // instead of starting the file again, and verifies what was already there.
    //
    // As the member: the path came from an event of theirs, and what they
    // cannot read themselves is not theirs to send.
    //
    // -F none: ssh finds the member's ~/.ssh/config whatever HOME says, and a
    // ProxyCommand there is a command too.
    await runOrThrow(this.runner, { command: 'groupadd', args: ['-f', SYNC_GROUP] });
    const result = await this.withIdentityFor(request, (knownHosts) =>
      this.runner.run({
        ...asMemberForSync(destination.username, [
          '--archive',
          '--partial',
          '--append-verify',
          `--exclude=${SAMPLE_FOLDERS}`,
          '--timeout=120',
          ...remoteShellWith(['-F', 'none', ...this.knownHosts.sshOptionsFrom(knownHosts)]),
          source.value,
          `${target}:${remoteFolder}/`,
        ]),
        env,
        timeoutMs: TRANSFER_TIMEOUT_MS,
      }),
    );
    assertNotToldToStop(result);
    return result.exitCode === 0
      ? { ok: true }
      : { ok: false, failure: explain(result.stderr, result.exitCode) };
  }

  // The recorded identities live where only root goes. The member's own rsync
  // gets a copy to read, which making the folders has just completed.
  private async withIdentityFor(
    request: SendRequest,
    run: (knownHosts: string) => Promise<CommandResult>,
  ): Promise<CommandResult> {
    const { username } = request.destination;
    const dir = mkdtempSync(join(this.scratchDir, 'kobox-sync-'));
    try {
      const recorded = this.knownHosts.fileOf(username);
      const copy = join(dir, 'known_hosts');
      if (existsSync(recorded)) {
        copyFileSync(recorded, copy);
      } else {
        writeFileSync(copy, '');
      }
      chmodSync(copy, 0o640);
      chmodSync(dir, 0o750);
      const args = ['-R', `root:${username.value}`, dir];
      await runOrThrow(this.runner, { command: 'chown', args });
      return await run(copy);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
