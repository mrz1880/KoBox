import { UnattendedUpgradeRun } from '../../domain/maintenance/unattendedUpgrades.js';
import type {
  MaintenanceNotificationPort,
  NightlyReportsPort,
  RebootRequiredPort,
  UnattendedUpgradesLogPort,
} from './NightlyUpgradePorts.js';

// what the report records once it has warned that the nights stopped
const STALLED = 'stalled:';

interface Deps {
  readonly log: UnattendedUpgradesLogPort;
  readonly reboot: RebootRequiredPort;
  readonly reports: NightlyReportsPort;
  readonly notifications: MaintenanceNotificationPort;
  readonly clock: () => string;
}

// Tells the operator what Debian's unattended upgrades did overnight.
export class ReportNightlyUpgrades {
  constructor(private readonly deps: Deps) {}

  async execute(): Promise<void> {
    const run = UnattendedUpgradeRun.lastIn(await this.deps.log.read());
    if (run === undefined) {
      return;
    }
    const last = await this.deps.reports.last();
    if (run.startedAt === last) {
      if (run.isStalledAt(this.deps.clock())) {
        await this.deps.notifications.notify({ type: 'SystemUpdatesStalled', lastRunAt: run.startedAt });
        await this.deps.reports.record(`${STALLED}${run.startedAt}`);
      }
      return;
    }
    if (last === `${STALLED}${run.startedAt}`) {
      return;
    }
    const outcome = run.outcome();
    switch (outcome.kind) {
      case 'running':
        return;
      case 'nothing-to-install':
        break;
      case 'failed':
        await this.deps.notifications.notify({ type: 'SystemUpdatesFailed', errors: outcome.errors });
        break;
      case 'upgraded':
        await this.deps.notifications.notify({
          type: 'SystemUpdatesInstalled',
          packages: outcome.packages,
          rebootRequired: await this.deps.reboot.required(),
        });
        break;
    }
    await this.deps.reports.record(run.startedAt);
  }
}
