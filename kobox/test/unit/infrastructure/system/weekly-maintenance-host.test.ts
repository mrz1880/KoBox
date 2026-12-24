import { describe, expect, it } from 'vitest';
import type {
  CommandRequest,
  CommandResult,
  CommandRunner,
} from '../../../../src/infrastructure/system/CommandRunner.js';
import {
  KoboxInstallRun,
  LedgerCurrentRelease,
  SystemdBootProbe,
  SystemdMachine,
  WatchedReleaseHealth,
} from '../../../../src/infrastructure/system/WeeklyMaintenanceHost.js';
import type { HealthSample } from '../../../../src/domain/maintenance/releaseHealth.js';

// answers by whole command line, 'systemctl is-active nginx' and so on
class ScriptedRunner implements CommandRunner {
  readonly calls: string[] = [];

  constructor(private readonly answers: Record<string, Partial<CommandResult>> = {}) {}

  run(request: CommandRequest): Promise<CommandResult> {
    const line = [request.command, ...request.args].join(' ');
    this.calls.push(line);
    return Promise.resolve({ stdout: '', stderr: '', exitCode: 0, ...this.answers[line] });
  }
}

describe('the release KoBox runs', () => {
  it('should_be_named_by_the_folder_the_ledger_marks_current', async () => {
    const releases = {
      findByState: () =>
        Promise.resolve({
          id: 1,
          ref: 'main',
          path: `/opt/kobox/releases/${'a'.repeat(40)}`,
          state: 'current' as const,
          createdAt: '2026-12-22 21:50:55',
        }),
    };

    expect(await new LedgerCurrentRelease(releases).currentSha()).toBe('a'.repeat(40));
  });
});

describe('the steps the Tuesday window takes on the host', () => {
  // the command may be several words: a test box points KOBOX_BIN at node and a script
  it('should_install_through_the_kobox_command_it_was_given', async () => {
    const runner = new ScriptedRunner();

    await new KoboxInstallRun(runner, '/usr/bin/env node /opt/kobox/current/dist/main.js').run();

    expect(runner.calls).toEqual(['/usr/bin/env node /opt/kobox/current/dist/main.js install']);
  });

  it('should_restart_the_machine_through_systemd', async () => {
    const runner = new ScriptedRunner();

    await new SystemdMachine(runner).restart();

    expect(runner.calls).toEqual(['systemctl reboot']);
  });
});

describe('the box as it stands after starting', () => {
  it('should_gather_failed_units_firewall_stopped_rtorrents_and_the_portal', async () => {
    const runner = new ScriptedRunner({
      'systemctl --failed --plain --no-legend': { stdout: 'nfs-server.service loaded failed failed NFS server\n' },
      'systemctl is-active kobox-firewall': { stdout: 'inactive\n', exitCode: 3 },
      'systemctl list-unit-files rtorrent-*.service --state=enabled --plain --no-legend': {
        stdout: 'rtorrent-alice.service enabled enabled\nrtorrent-bob.service enabled enabled\n',
      },
      'systemctl is-active rtorrent-alice': { stdout: 'active\n' },
      'systemctl is-active rtorrent-bob': { stdout: 'failed\n', exitCode: 3 },
      'curl -ks -o /dev/null -w %{http_code} --max-time 10 https://127.0.0.1:8189/': { stdout: '303' },
    });

    expect(await new SystemdBootProbe(runner, 8189).state()).toEqual({
      failedUnits: ['nfs-server.service'],
      firewallActive: false,
      stoppedRtorrents: ['bob'],
      portalAnswers: true,
    });
  });

  // a crash-looping rTorrent reads active between two crashes: its count does not lie
  it('should_count_how_many_times_systemd_restarted_each_members_rtorrent', async () => {
    const runner = new ScriptedRunner({
      'systemctl list-unit-files rtorrent-*.service --state=enabled --plain --no-legend': {
        stdout: 'rtorrent-alice.service enabled enabled\nrtorrent-bob.service enabled enabled\n',
      },
      'systemctl show -p NRestarts --value rtorrent-alice': { stdout: '0\n' },
      'systemctl show -p NRestarts --value rtorrent-bob': { stdout: '8\n' },
    });

    const sample = await new SystemdBootProbe(runner, 8189).sample();

    expect(sample.rtorrentRestarts).toEqual(new Map([['alice', 0], ['bob', 8]]));
  });

  it('should_take_a_portal_answering_an_error_or_nothing_as_down', async () => {
    const runner = new ScriptedRunner({
      'systemctl is-active kobox-firewall': { stdout: 'active\n' },
      'curl -ks -o /dev/null -w %{http_code} --max-time 10 https://127.0.0.1:8189/': { stdout: '502' },
    });

    expect((await new SystemdBootProbe(runner, 8189).state()).portalAnswers).toBe(false);
  });
});

describe('watching the box after an install', () => {
  const whole: HealthSample = {
    failedUnits: [],
    firewallActive: true,
    stoppedRtorrents: [],
    portalAnswers: true,
    rtorrentRestarts: new Map([['alice', 1]]),
  };

  // read once restarts are over, then again later: what changed in between is the release's doing
  it('should_let_the_box_settle_then_compare_two_reads_minutes_apart', async () => {
    const reads = [whole, { ...whole, rtorrentRestarts: new Map([['alice', 4]]) }];
    const slept: number[] = [];
    const health = new WatchedReleaseHealth(
      { sample: () => Promise.resolve(reads.shift() ?? whole) },
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    );

    expect(await health.watch()).toEqual(['rTorrent restarted 3 times for alice while KoBox watched']);
    expect(slept).toEqual([120_000, 480_000]);
  });
});

