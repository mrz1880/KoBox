import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TransferFailure } from '../../../../src/domain/sync/TransferFailure.js';
import { HostKeyFingerprint } from '../../../../src/domain/sync/HostKeyFingerprint.js';
import { LocalPath } from '../../../../src/domain/sync/LocalPath.js';
import { LoneFilePlacement } from '../../../../src/domain/sync/LoneFilePlacement.js';
import { RemoteAccount } from '../../../../src/domain/sync/RemoteAccount.js';
import { RemoteHost } from '../../../../src/domain/sync/RemoteHost.js';
import { RemotePassword } from '../../../../src/domain/sync/RemotePassword.js';
import { RemotePath } from '../../../../src/domain/sync/RemotePath.js';
import { RemotePort } from '../../../../src/domain/sync/RemotePort.js';
import { SendHour } from '../../../../src/domain/sync/SendHour.js';
import { SyncDestination } from '../../../../src/domain/sync/SyncDestination.js';
import { TransferBatchSize } from '../../../../src/domain/sync/TransferBatchSize.js';
import { RsyncOverSshTransfer } from '../../../../src/infrastructure/system/RsyncOverSshTransfer.js';
import type {
  CommandRequest,
  CommandResult,
  CommandRunner,
} from '../../../../src/infrastructure/system/CommandRunner.js';
import type { TransferOutcome } from '../../../../src/domain/sync/ports.js';
import { Username } from '../../../../src/domain/user/Username.js';

class ScriptedRunner implements CommandRunner {
  readonly calls: CommandRequest[] = [];
  private readonly results = new Map<string, CommandResult[]>();

  // answers given in turn to successive calls of that command, the last one
  // repeating
  onCommand(command: string, ...results: Partial<CommandResult>[]): void {
    this.results.set(
      command,
      results.map((result) => ({ stdout: '', stderr: '', exitCode: 0, ...result })),
    );
  }

  run(request: CommandRequest): Promise<CommandResult> {
    this.calls.push(request);
    const queue = this.results.get(request.command) ?? [];
    const result = (queue.length > 1 ? queue.shift() : queue[0]) ?? {
      stdout: '',
      stderr: '',
      exitCode: 0,
    };
    return Promise.resolve(result);
  }

  rsyncs(): CommandRequest[] {
    return this.calls.filter((call) => call.command === 'rsync' || call.args.includes('rsync'));
  }
}

const destination = SyncDestination.define({
  username: Username.parse('alice'),
  host: RemoteHost.parse('nas.example.org'),
  port: RemotePort.parse(2222),
  account: RemoteAccount.parse('seedbox'),
  sealedPassword: 'sealed',
  path: RemotePath.parse('/volume1/torrents'),
  batchSize: TransferBatchSize.unlimited(),
  placement: LoneFilePlacement.besideTheOthers,
  sendHour: SendHour.default(),
});
const password = RemotePassword.parse('hunter2000');
const source = LocalPath.parse('/home/alice/rtorrent/complete/Films/Some.Film.2024.mkv');

function transfer(
  runner: CommandRunner,
  remoteFolder = '/volume1/torrents/Films',
): Promise<TransferOutcome> {
  return new RsyncOverSshTransfer(runner, '/var/lib/kobox/sync').send({
    destination,
    password,
    source,
    remoteFolder,
  });
}

describe('RsyncOverSshTransfer', () => {
  it('should_send_the_file_exactly_once', async () => {
    // The legacy looped `for ((i = 3; i >= 1; i -= 1))` with its `break`
    // commented out, so every file went across three times, every pass. Retry
    // is a decision about failure, not a loop body.
    const runner = new ScriptedRunner();

    await transfer(runner);

    expect(runner.rsyncs().filter((call) => call.args.includes(source.value))).toHaveLength(1);
  });

  it('should_read_the_file_as_the_member_with_a_copy_of_the_identity_only_they_can_open', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'kobox-test-'));
    const recorded = mkdtempSync(join(tmpdir(), 'kobox-test-'));
    writeFileSync(join(recorded, 'alice.known_hosts'), 'nas.example.org ssh-ed25519 AAAA\n');
    const seen: string[] = [];
    const runner = new ScriptedRunner();
    const run = runner.run.bind(runner);
    runner.run = (request) => {
      const copy = /UserKnownHostsFile=(\S+)/.exec(request.args.join(' '))?.[1];
      if (request.command === 'runuser' && copy !== undefined) {
        seen.push(readFileSync(copy, 'utf8'));
      }
      return run(request);
    };

    await new RsyncOverSshTransfer(runner, recorded, scratch).send({
      destination,
      password,
      source,
      remoteFolder: '/volume1/torrents/Films',
    });

    expect(runner.rsyncs().at(-1)).toMatchObject({ command: 'runuser' });
    expect(runner.rsyncs().at(-1)?.args.slice(0, 2)).toEqual(['-u', 'alice']);
    expect(seen).toEqual(['nas.example.org ssh-ed25519 AAAA\n']);
    expect(runner.calls.find((call) => call.command === 'chown')?.args.slice(0, 2)).toEqual(['-R', 'root:alice']);
    expect(readdirSync(scratch)).toEqual([]);
  });

  // the firewall tells KoBox's own sending from the member's traffic by this
  // group; the member's own stays, or their files could not be read
  it('should_send_under_the_sync_group_and_still_read_what_the_member_reads', async () => {
    const runner = new ScriptedRunner();

    await transfer(runner);

    const sent = runner.calls.findIndex((call) => call.command === 'runuser');
    expect(runner.calls[sent]?.args.slice(0, 7)).toEqual([
      '-u', 'alice', '-g', 'kobox-sync', '-G', 'alice', '--',
    ]);
    const made = runner.calls.findIndex((call) => call.command === 'groupadd');
    expect(runner.calls[made]?.args).toEqual(['-f', 'kobox-sync']);
    expect(made).toBeLessThan(sent);
  });

  // either file can name a command, which would run under the sync group: out
  // of the count and of the throttle
  it('should_read_neither_the_ssh_nor_the_rsync_settings_of_the_member', async () => {
    const runner = new ScriptedRunner();

    await transfer(runner);

    const argv = runner.calls.find((call) => call.command === 'runuser')?.args ?? [];
    expect(argv.slice(7, 10)).toEqual(['env', 'HOME=/nonexistent', 'rsync']);
    expect(argv.join(' ')).toContain('ssh -F none ');
  });

  it('should_leave_out_the_sample_folders_of_a_download', async () => {
    const runner = new ScriptedRunner();

    await transfer(runner);

    expect(runner.rsyncs().at(-1)?.args).toContain('--exclude=*/[Ss][Aa][Mm][Pp][Ll][Ee]/');
  });

  it('should_make_the_remote_folders_with_rsync_alone_before_it_copies', async () => {
    // a Synology gives a shell to administrators alone: `mkdir -p` over ssh
    // refused an ordinary account allowed rsync and SFTP
    const runner = new ScriptedRunner();

    await transfer(runner, '/volume1/torrents/Films/Some.Film.2024');

    expect(runner.calls.some((call) => ['sshpass', 'ssh'].includes(call.command))).toBe(false);
    const [folders, file] = runner.rsyncs();
    expect(folders?.args.at(-1)).toBe('seedbox@nas.example.org:/volume1/torrents/');
    expect(folders?.args).toContain('--recursive');
    // --archive would hand the empty tree's 0700 to the member's own root folder
    const ownFlags = (folders?.args ?? []).filter(
      (arg, i, all) => arg.startsWith('-') && all[i - 1] !== '-e',
    );
    expect(ownFlags.join(' ')).not.toMatch(/--archive|--perms|(^| )-[a-zA-Z]*[ap]/);
    expect(file?.args.at(-1)).toBe('seedbox@nas.example.org:/volume1/torrents/Films/Some.Film.2024/');
  });

  it('should_leave_no_scratch_tree_behind_even_when_the_folders_fail', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'kobox-test-'));
    const runner = new ScriptedRunner();
    runner.onCommand('rsync', { exitCode: 3, stderr: 'mkdir failed' });

    await new RsyncOverSshTransfer(runner, '/var/lib/kobox/sync', scratch).send({
      destination,
      password,
      source,
      remoteFolder: '/volume1/torrents/Films',
    });

    expect(readdirSync(scratch)).toEqual([]);
  });

  it('should_pass_the_password_through_the_environment_and_never_through_argv', async () => {
    const runner = new ScriptedRunner();

    await transfer(runner);

    for (const call of runner.rsyncs()) {
      expect(call.args.join(' ')).not.toContain('hunter2000');
      expect(call.args.join(' ')).toContain('sshpass -e ssh');
      expect(call.env?.SSHPASS).toBe('hunter2000');
    }
  });

  it('should_keep_pinning_the_host_key_it_pinned_when_the_member_tested_it', async () => {
    const runner = new ScriptedRunner();

    await transfer(runner);

    const argv = runner.calls.map((call) => call.args.join(' ')).join(' | ');
    expect(argv).toContain('UserKnownHostsFile=/var/lib/kobox/sync/alice.known_hosts');
    expect(argv).not.toContain('StrictHostKeyChecking=no');
    expect(argv).not.toContain('/dev/null');
  });

  // seen on 2026-11-05: a member who never ran the check had every transfer
  // refused for five days, the machine having no recorded identity to match
  it('should_accept_the_identity_of_a_machine_on_first_contact_and_refuse_a_change_afterwards', async () => {
    const runner = new ScriptedRunner();

    await transfer(runner);

    expect(runner.calls[0]).toMatchObject({
      command: 'mkdir',
      args: ['-p', '-m', '0700', '/var/lib/kobox/sync'],
    });
    const [folders, file] = runner.rsyncs();
    expect(folders?.args.join(' ')).toContain('StrictHostKeyChecking=accept-new');
    // by then the identity is recorded: the copy accepts that one alone
    expect(file?.args.join(' ')).toContain('StrictHostKeyChecking=yes');
  });

  it('should_say_what_to_do_when_the_machine_presents_another_identity_than_the_recorded_one', async () => {
    const runner = new ScriptedRunner();
    runner.onCommand('rsync', {
      exitCode: 255,
      stderr: '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.',
    });

    const outcome = await transfer(runner);

    expect(outcome.failure).toEqual(TransferFailure.explained('identity-changed'));
  });

  // the send pass records it, as the check does, so the page can show it
  it('should_report_the_identity_recorded_for_the_machine_after_the_contact', async () => {
    const runner = new ScriptedRunner();
    runner.onCommand('ssh-keygen', { stdout: '[nas.example.org]:2222 ED25519 SHA256:abc\n' });

    const outcome = await transfer(runner);

    expect(outcome).toEqual({ ok: true, identity: HostKeyFingerprint.parse('SHA256:abc') });
  });

  it('should_report_what_rsync_said_when_it_could_not_finish', async () => {
    const runner = new ScriptedRunner();
    runner.onCommand('runuser', { exitCode: 12, stderr: 'rsync: connection unexpectedly closed' });

    const outcome = await transfer(runner);

    expect(outcome.ok).toBe(false);
    expect(outcome.failure).toEqual(TransferFailure.explained('dropped'));
  });

  // seen on 2027-01-01: a NAS whose account has no home says so first, every
  // time, and that line was recorded instead of why the file did not arrive
  it('should_report_the_error_and_not_what_the_machine_says_at_every_sign_in', async () => {
    const runner = new ScriptedRunner();
    runner.onCommand('runuser', {
      exitCode: 11,
      stderr: [
        "Warning: Permanently added '[nas.example.org]:2222' (ED25519) to the list of known hosts.",
        '** WARNING: connection is not using a post-quantum key exchange algorithm.',
        'Could not chdir to home directory /var/services/homes/seedbox: No such file or directory',
        'rsync: [receiver] write failed on "/volume1/torrents/Films/x": Input/output error (5)',
        'rsync error: error in file IO (code 11) at receiver.c(381)',
      ].join('\n'),
    });

    expect((await transfer(runner)).failure).toEqual(
      TransferFailure.reported(
        'rsync: [receiver] write failed on "/volume1/torrents/Films/x": Input/output error (5)',
      ),
    );
  });

  it('should_give_the_exit_code_when_the_machine_said_nothing_else', async () => {
    const runner = new ScriptedRunner();
    runner.onCommand('runuser', {
      exitCode: 12,
      stderr: 'Could not chdir to home directory /var/services/homes/seedbox: No such file or directory\n',
    });

    expect((await transfer(runner)).failure).toEqual(TransferFailure.stopped(12));
  });

  it('should_call_a_machine_that_went_silent_part_way_a_dropped_connection', async () => {
    const runner = new ScriptedRunner();
    runner.onCommand('runuser', {
      exitCode: 30,
      stderr: '[sender] io timeout after 120 seconds -- exiting\nrsync error: timeout in data send/receive (code 30) at io.c(201)',
    });

    expect((await transfer(runner)).failure).toEqual(TransferFailure.explained('dropped'));
  });

  // the worker stopping: the transfer stays on its way, and the next start takes
  // it up again. Recorded as failed, it would wait for the member instead.
  it.each(['rsync', 'runuser'])('should_record_no_failure_when_%s_was_told_to_stop', async (command) => {
    const runner = new ScriptedRunner();
    runner.onCommand(command, {
      exitCode: 20,
      stderr: 'rsync error: received SIGINT, SIGTERM, or SIGHUP (code 20) at rsync.c(713)',
    });

    await expect(transfer(runner)).rejects.toThrow('the transfer was told to stop');
  });

  it('should_not_copy_at_all_when_the_remote_folder_could_not_be_made', async () => {
    // copying into a folder that does not exist scatters files at the root of
    // the member's NAS, which is worse than not copying
    const runner = new ScriptedRunner();
    runner.onCommand('rsync', { exitCode: 3, stderr: 'rsync: mkdir "/volume1/torrents/Films" failed: Permission denied' });

    const outcome = await transfer(runner);

    expect(outcome.ok).toBe(false);
    expect(runner.rsyncs()).toHaveLength(1);
  });
});
