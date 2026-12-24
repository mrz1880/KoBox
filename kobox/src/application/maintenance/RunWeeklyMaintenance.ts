import { decideUpgrade, mayRestart, type LatestRelease } from '../../domain/maintenance/weeklyMaintenance.js';
import type { RestartAnnouncementsPort } from './AnnounceRestart.js';
import type { MaintenanceNotificationPort, RebootRequiredPort } from './NightlyUpgradePorts.js';
import type {
  BuildDiskPort,
  CurrentReleasePort,
  InstallRunPort,
  MachinePort,
  ReleaseChannelPort,
  ReleaseHealthPort,
  ReleaseUpgradePort,
  RejectedReleasePort,
  RunningJobsPort,
} from './WeeklyMaintenancePorts.js';

interface Deps {
  readonly jobs: RunningJobsPort;
  readonly channel: ReleaseChannelPort;
  readonly releases: CurrentReleasePort;
  readonly disk: BuildDiskPort;
  readonly upgrade: ReleaseUpgradePort;
  readonly install: InstallRunPort;
  readonly health: ReleaseHealthPort;
  readonly rejected: RejectedReleasePort;
  readonly reboot: RebootRequiredPort;
  readonly announcements: RestartAnnouncementsPort;
  readonly machine: MachinePort;
  readonly notifications: MaintenanceNotificationPort;
  readonly today: () => string;
  readonly clock: () => string;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The Tuesday 05:00 window: KoBox moves to its newest green release and
// installs it, then the box restarts if Debian awaits it and the members were
// told on Monday. A failed step ends the window there, without a restart.
export class RunWeeklyMaintenance {
  constructor(private readonly deps: Deps) {}

  async execute(): Promise<void> {
    const { jobs, reboot, announcements, machine, notifications, today } = this.deps;
    if (await jobs.anyRunning()) {
      await notifications.notify({ type: 'WeeklyMaintenanceSkipped', reason: 'a-job-was-running' });
      return;
    }
    if (!(await this.upgradeKobox())) {
      return;
    }
    const restart = mayRestart({
      rebootRequired: await reboot.required(),
      announcedFor: await announcements.announcedFor(),
      today: today(),
    });
    if (restart) {
      await machine.restart();
    }
  }

  // false when a step failed and the window must end here
  private async upgradeKobox(): Promise<boolean> {
    const { channel, releases, disk, upgrade, install, notifications, clock } = this.deps;
    const current = await releases.currentSha();
    let latest: LatestRelease;
    try {
      latest = await channel.latest();
    } catch (error) {
      await notifications.notify({ type: 'KoboxUpgradeHeldBack', reason: 'release-unknown', detail: reasonOf(error) });
      return true;
    }
    const decision = decideUpgrade({
      current,
      latest,
      freeBytes: await disk.freeBytes(),
      rejected: await this.deps.rejected.sha(),
    });
    switch (decision.kind) {
      case 'up-to-date':
        return true;
      case 'wait-for-ci':
        await notifications.notify({ type: 'KoboxUpgradeHeldBack', reason: 'ci-not-passed', sha: decision.sha });
        return true;
      case 'not-enough-space':
        await notifications.notify({ type: 'KoboxUpgradeHeldBack', reason: 'not-enough-space', sha: decision.sha });
        return true;
      case 'rolled-back':
        await notifications.notify({ type: 'KoboxUpgradeHeldBack', reason: 'rolled-back', sha: decision.sha });
        return true;
      case 'upgrade':
        break;
    }
    try {
      await upgrade.execute({ to: decision.to, now: clock() });
    } catch (error) {
      await notifications.notify({ type: 'WeeklyMaintenanceStopped', step: 'upgrade', detail: reasonOf(error) });
      return false;
    }
    const problems = await this.installAndWatch();
    if (problems.length > 0) {
      try {
        await upgrade.rollback({ now: clock() });
        await install.run();
      } catch (error) {
        await notifications.notify({
          type: 'WeeklyMaintenanceStopped',
          step: 'rollback',
          detail: `${problems.join('; ')}; going back failed: ${reasonOf(error)}`,
        });
        return false;
      }
      await this.deps.rejected.record(decision.to);
      await notifications.notify({ type: 'KoboxUpgradeRolledBack', from: current, to: decision.to, problems });
      return false;
    }
    await notifications.notify({ type: 'KoboxUpgraded', from: current, to: decision.to });
    return true;
  }

  // what the new release left wrong: an install that failed half way, or a
  // box that did not stay whole while it was watched
  private async installAndWatch(): Promise<readonly string[]> {
    try {
      await this.deps.install.run();
    } catch (error) {
      return [`the install failed: ${reasonOf(error)}`];
    }
    return this.deps.health.watch();
  }
}
