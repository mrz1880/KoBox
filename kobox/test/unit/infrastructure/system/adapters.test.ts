import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HashedPassword } from '../../../../src/domain/user/HashedPassword.js';
import { Quota } from '../../../../src/domain/user/Quota.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { ProcessSocketHealthProbe } from '../../../../src/infrastructure/system/ProcessSocketHealthProbe.js';
import { QuotaAdapter } from '../../../../src/infrastructure/system/QuotaAdapter.js';
import { SftpAdapter } from '../../../../src/infrastructure/system/SftpAdapter.js';
import { SystemAccountAdapter } from '../../../../src/infrastructure/system/SystemAccountAdapter.js';
import { SystemdServiceControlAdapter } from '../../../../src/infrastructure/system/SystemdServiceControlAdapter.js';
import type {
  CommandRequest,
  CommandResult,
  CommandRunner,
} from '../../../../src/infrastructure/system/CommandRunner.js';

class RecordingRunner implements CommandRunner {
  readonly calls: CommandRequest[] = [];
  private readonly results = new Map<string, CommandResult>();

  onCommand(command: string, result: Partial<CommandResult>): void {
    this.results.set(command, { stdout: '', stderr: '', exitCode: 0, ...result });
  }

  run(request: CommandRequest): Promise<CommandResult> {
    this.calls.push(request);
    return Promise.resolve(
      this.results.get(request.command) ?? { stdout: '', stderr: '', exitCode: 0 },
    );
  }

  argvOf(command: string): readonly string[] | undefined {
    return this.calls.find((c) => c.command === command)?.args;
  }
}

const alice = Username.parse('alice');
const aHash = HashedPassword.parse('$6$testsalt$0123456789abcdefghijklmnopqrstuv');

describe('SystemAccountAdapter', () => {
  it('should_remove_the_member_group_the_web_server_kept_alive', async () => {
    // the web server joins every member's group, so userdel no longer drops
    // it ("has other members") and re-creating the same name then fails
    const runner = new RecordingRunner();

    await new SystemAccountAdapter(runner).deleteAccount(alice);

    expect(runner.argvOf('userdel')).toEqual(['-r', 'alice']);
    expect(runner.argvOf('groupdel')).toEqual(['alice']);
  });

  it('should_accept_a_member_group_already_gone', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('groupdel', { exitCode: 6, stderr: "groupdel: group 'alice' does not exist" });

    await expect(new SystemAccountAdapter(runner).deleteAccount(alice)).resolves.toBeUndefined();
  });

  it('should_create_an_account_with_home_shell_and_group_via_argv_only', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemAccountAdapter(runner);

    await adapter.createAccount(alice);

    expect(runner.argvOf('groupadd')).toEqual(['-f', 'kobox-users']);
    expect(runner.argvOf('useradd')).toEqual([
      '-m',
      // explicit, so the home every path derives from is not the
      // distribution's useradd default by coincidence
      '-d',
      '/home/alice',
      '-s',
      '/bin/bash',
      '-G',
      'kobox-users',
      'alice',
    ]);
  });

  it('should_set_the_password_hash_through_chpasswd_stdin_never_argv', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemAccountAdapter(runner);

    await adapter.setPassword(alice, aHash);

    const call = runner.calls.find((c) => c.command === 'chpasswd');
    expect(call?.args).toEqual(['-e']);
    expect(call?.stdin).toBe(`alice:${aHash.value}\n`);
  });

  it('should_lock_with_password_lock_plus_account_expiry_and_unlock_both', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemAccountAdapter(runner);

    await adapter.lockAccount(alice);
    await adapter.unlockAccount(alice);

    const lines = runner.calls.map((c) => [c.command, ...c.args].join(' '));
    // -e 1 expires the account: blocks pubkey SSH too, not just password auth
    expect(lines).toContain('usermod -L -e 1 alice');
    expect(lines).toContain('usermod -U -e  alice');
  });

  it('should_terminate_live_sessions_tolerating_none', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('pkill', { exitCode: 1 }); // exit 1 = no processes matched
    const adapter = new SystemAccountAdapter(runner);

    await expect(adapter.terminateSessions(alice)).resolves.toBeUndefined();
    expect(runner.argvOf('pkill')).toEqual(['-KILL', '-u', 'alice']);
  });

  it('should_report_lock_state_from_passwd_S', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('passwd', { stdout: 'alice L 07/23/2026 0 99999 7 -1\n' });
    const adapter = new SystemAccountAdapter(runner);

    expect(await adapter.isLocked(alice)).toBe(true);
  });

  it('should_fail_loudly_when_a_command_exits_non_zero', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('useradd', { exitCode: 9, stderr: 'useradd: user exists' });
    const adapter = new SystemAccountAdapter(runner);

    await expect(adapter.createAccount(alice)).rejects.toThrow(/useradd.*exit 9/);
  });
});

describe('QuotaAdapter', () => {
  it('should_set_block_quota_in_kib_on_the_configured_filesystem', async () => {
    const runner = new RecordingRunner();
    const adapter = new QuotaAdapter(runner, '/home');

    await adapter.setQuota(alice, Quota.gib(412));

    expect(runner.argvOf('setquota')).toEqual([
      '-u',
      'alice',
      '0',
      String(412 * 1024 * 1024),
      '0',
      '0',
      '/home',
    ]);
  });

  it('should_parse_usage_from_quota_output', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('quota', {
      stdout:
        'Disk quotas for user alice (uid 1001):\n' +
        '     Filesystem   blocks    quota    limit   grace   files   quota   limit   grace\n' +
        '      /dev/sda4  382730240  0  432013312       0  118292       0       0        \n',
      exitCode: 0,
    });
    const adapter = new QuotaAdapter(runner, '/home');

    const usage = await adapter.getUsage(alice);

    expect(usage.toBytes()).toBe(382730240 * 1024);
  });
});

describe('SftpAdapter', () => {
  it('should_manage_membership_of_the_sftp_chroot_group', async () => {
    const runner = new RecordingRunner();
    const adapter = new SftpAdapter(runner);

    await adapter.enableChrootAccess(alice);
    await adapter.disableChrootAccess(alice);

    expect(runner.argvOf('usermod')).toEqual(['-aG', 'kobox-sftp', 'alice']);
    expect(runner.argvOf('gpasswd')).toEqual(['-d', 'alice', 'kobox-sftp']);
  });

  it('should_report_chroot_access_from_group_membership', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('id', { stdout: 'alice kobox-users kobox-sftp\n' });
    const adapter = new SftpAdapter(runner);

    expect(await adapter.isChrootAccessEnabled(alice)).toBe(true);
  });
});

describe('SystemdServiceControlAdapter', () => {
  it('should_read_how_systemd_has_been_restarting_the_rtorrent_unit', async () => {
    const runner = new RecordingRunner();
    // 2026-12-14 16:17:44 UTC
    runner.onCommand('systemctl', { stdout: 'NRestarts=262\nActiveEnterTimestamp=@1797265064\n' });
    const adapter = new SystemdServiceControlAdapter(runner);

    const restarts = await adapter.restartsOf(alice);

    expect(runner.argvOf('systemctl')).toEqual([
      'show', 'rtorrent-alice', '-p', 'NRestarts', '-p', 'ActiveEnterTimestamp', '--timestamp=unix',
    ]);
    expect(restarts.automatic).toBe(262);
    expect(restarts.loopingAt('2026-12-14 16:18:00')).toBe(true);
    expect(restarts.loopingAt('2026-12-14 16:28:00')).toBe(false);
  });

  it('should_read_a_unit_that_never_started_as_never_crashing', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('systemctl', { stdout: 'NRestarts=0\nActiveEnterTimestamp=\n' });

    const restarts = await new SystemdServiceControlAdapter(runner).restartsOf(alice);

    expect(restarts.loopingAt('2026-12-14 16:18:00')).toBe(false);
  });

  it('should_drive_the_per_user_rtorrent_unit', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemdServiceControlAdapter(runner);

    await adapter.stopUserService(alice);
    await adapter.startUserService(alice);

    const lines = runner.calls.map((c) => [c.command, ...c.args].join(' '));
    expect(lines).toContain('systemctl stop rtorrent-alice');
    expect(lines).toContain('systemctl start rtorrent-alice');
  });

  it('should_treat_is_active_exit_code_as_running_state', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('systemctl', { exitCode: 3 });
    const adapter = new SystemdServiceControlAdapter(runner);

    expect(await adapter.isUserServiceRunning(alice)).toBe(false);
  });

  it('should_tolerate_a_missing_unit_but_fail_on_real_errors', async () => {
    const missingUnit = new RecordingRunner();
    missingUnit.onCommand('systemctl', { exitCode: 5, stderr: 'Unit not loaded.' });
    const adapter = new SystemdServiceControlAdapter(missingUnit);
    // Phase 0 has not provisioned rtorrent units yet (Phase 1 does)
    await expect(adapter.stopUserService(alice)).resolves.toBeUndefined();
    await expect(adapter.startUserService(alice)).resolves.toBeUndefined();

    const realError = new RecordingRunner();
    realError.onCommand('systemctl', { exitCode: 1, stderr: 'Failed to start' });
    const failing = new SystemdServiceControlAdapter(realError);
    await expect(failing.startUserService(alice)).rejects.toThrow(/exit 1/);
  });
});

describe('ProcessSocketHealthProbe', () => {
  let server: Server | undefined;

  afterEach(() => {
    server?.close();
  });

  it('should_report_a_listening_socket_as_healthy', async () => {
    server = createServer();
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const probe = new ProcessSocketHealthProbe(new RecordingRunner());

    const result = await probe.checkSocket('127.0.0.1', address.port);

    expect(result.state).toBe('healthy');
  });

  it('should_report_a_closed_socket_as_unhealthy', async () => {
    const probe = new ProcessSocketHealthProbe(new RecordingRunner());

    const result = await probe.checkSocket('127.0.0.1', 1);

    expect(result.state).toBe('unhealthy');
  });

  // This used to assert `pgrep -x`, which is the bug rather than the contract:
  // -x compares against comm, and rtorrent renames its main thread to
  // "rtorrent main", so doctor reported unhealthy on every healthy box. The
  // test is replaced rather than relaxed, and what it pins now is that nothing
  // is running, not how the question was phrased.
  it('should_report_unhealthy_when_the_daemon_really_is_absent', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('pgrep', { exitCode: 1 });
    const probe = new ProcessSocketHealthProbe(runner);

    const result = await probe.checkProcess('rtorrent');

    expect(result.state).toBe('unhealthy');
    expect(result.detail).toBe('no such process');
  });
});
