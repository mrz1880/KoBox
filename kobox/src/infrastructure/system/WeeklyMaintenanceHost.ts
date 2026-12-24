import { statfs } from 'node:fs/promises';
import type { BootProbePort, BootState } from '../../application/maintenance/CheckAfterBoot.js';
import { problemsAfterUpgrade, type HealthSample } from '../../domain/maintenance/releaseHealth.js';
import type { ReleaseRepositoryPort } from '../../application/maintenance/ReleaseRepositoryPort.js';
import type {
  BuildDiskPort,
  CurrentReleasePort,
  InstallRunPort,
  MachinePort,
  ReleaseHealthPort,
} from '../../application/maintenance/WeeklyMaintenancePorts.js';
import { runOrThrow, type CommandRunner } from './CommandRunner.js';

// an install converges every component, and can fetch and swap Nextcloud
const INSTALL_TIMEOUT_MS = 3_600_000;
const PORTAL_PROBE_TIMEOUT_S = 10;
const RTORRENT_UNIT = /^rtorrent-(.+)\.service$/;

// A release lives in <releases dir>/<sha>: the ledger's current row names it.
export class LedgerCurrentRelease implements CurrentReleasePort {
  constructor(private readonly releases: Pick<ReleaseRepositoryPort, 'findByState'>) {}

  async currentSha(): Promise<string | undefined> {
    const current = await this.releases.findByState('current');
    return current?.path.split('/').pop();
  }
}

export class StatfsBuildDisk implements BuildDiskPort {
  // where releases are built
  constructor(private readonly path: string) {}

  async freeBytes(): Promise<number> {
    const stats = await statfs(this.path);
    // bavail, not bfree: the blocks reserved for root are not ours to fill
    return stats.bavail * stats.bsize;
  }
}

// `kobox install` run by the release now current, through the command the
// scheduler's entries call
export class KoboxInstallRun implements InstallRunPort {
  constructor(
    private readonly runner: CommandRunner,
    // the kobox command, possibly several words
    private readonly koboxBin: string,
  ) {}

  async run(): Promise<void> {
    const [command = '', ...args] = this.koboxBin.split(' ');
    await runOrThrow(this.runner, { command, args: [...args, 'install'], timeoutMs: INSTALL_TIMEOUT_MS });
  }
}

export class SystemdMachine implements MachinePort {
  constructor(private readonly runner: CommandRunner) {}

  async restart(): Promise<void> {
    await runOrThrow(this.runner, { command: 'systemctl', args: ['reboot'] });
  }
}

export class SystemdBootProbe implements BootProbePort {
  constructor(
    private readonly runner: CommandRunner,
    private readonly portalPort: number,
  ) {}

  async state(): Promise<BootState> {
    return {
      failedUnits: await this.failedUnits(),
      firewallActive: await this.isActive('kobox-firewall'),
      stoppedRtorrents: await this.stoppedRtorrents(),
      portalAnswers: await this.portalAnswers(),
    };
  }

  // the state, and how many times systemd restarted each member's rTorrent
  async sample(): Promise<HealthSample> {
    const rtorrentRestarts = new Map<string, number>();
    for (const member of await this.enabledRtorrents()) {
      const result = await this.runner.run({
        command: 'systemctl',
        args: ['show', '-p', 'NRestarts', '--value', `rtorrent-${member}`],
      });
      rtorrentRestarts.set(member, Number(result.stdout.trim()) || 0);
    }
    return { ...(await this.state()), rtorrentRestarts };
  }

  private async failedUnits(): Promise<string[]> {
    const result = await this.runner.run({
      command: 'systemctl',
      args: ['--failed', '--plain', '--no-legend'],
    });
    return words(result.stdout).map(([unit]) => unit ?? '').filter((unit) => unit !== '');
  }

  // is-active exits non-zero for anything but active: read its answer, not its code
  private async isActive(unit: string): Promise<boolean> {
    const result = await this.runner.run({ command: 'systemctl', args: ['is-active', unit] });
    return result.stdout.trim() === 'active';
  }

  // an enabled rTorrent is a member who is not suspended
  private async enabledRtorrents(): Promise<string[]> {
    const result = await this.runner.run({
      command: 'systemctl',
      args: ['list-unit-files', 'rtorrent-*.service', '--state=enabled', '--plain', '--no-legend'],
    });
    return words(result.stdout)
      .map(([unit]) => RTORRENT_UNIT.exec(unit ?? '')?.[1])
      .filter((member): member is string => member !== undefined);
  }

  private async stoppedRtorrents(): Promise<string[]> {
    const stopped: string[] = [];
    for (const member of await this.enabledRtorrents()) {
      if (!(await this.isActive(`rtorrent-${member}`))) {
        stopped.push(member);
      }
    }
    return stopped;
  }

  // through nginx, as a member reaches it: a redirect to the sign-in page is an answer
  private async portalAnswers(): Promise<boolean> {
    const result = await this.runner.run({
      command: 'curl',
      args: [
        '-ks',
        '-o',
        '/dev/null',
        '-w',
        '%{http_code}',
        '--max-time',
        String(PORTAL_PROBE_TIMEOUT_S),
        `https://127.0.0.1:${String(this.portalPort)}/`,
      ],
    });
    const status = Number(result.stdout.trim());
    return status >= 200 && status < 400;
  }
}

// an install restarts each member's rTorrent and the portal: let them come up
const SETTLE_MS = 120_000;
// long enough for a crash loop to show in systemd's restart count
const WATCH_MS = 480_000;

// Ten minutes after an install: whatever the box shows at the end, and
// whatever restarted in the eight minutes it was watched.
export class WatchedReleaseHealth implements ReleaseHealthPort {
  constructor(
    private readonly probe: { sample(): Promise<HealthSample> },
    private readonly sleep: (ms: number) => Promise<void>,
  ) {}

  async watch(): Promise<readonly string[]> {
    await this.sleep(SETTLE_MS);
    const before = await this.probe.sample();
    await this.sleep(WATCH_MS);
    return problemsAfterUpgrade(before, await this.probe.sample());
  }
}

function words(output: string): string[][] {
  return output
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.trim().split(/\s+/));
}
