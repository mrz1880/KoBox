import { problemsIn, type BoxState } from '../../domain/maintenance/releaseHealth.js';
import type { MaintenanceNotificationPort } from './NightlyUpgradePorts.js';

// what a box that just started looks like from the root worker's side
export type BootState = BoxState;

export interface BootProbePort {
  state(): Promise<BootState>;
}

interface Deps {
  readonly probe: BootProbePort;
  readonly notifications: MaintenanceNotificationPort;
}

// Run once the box has started: says whether everything came back, so a
// restart at 05:00 is not found out at breakfast by a member.
export class CheckAfterBoot {
  constructor(private readonly deps: Deps) {}

  async execute(): Promise<void> {
    const problems = problemsIn(await this.deps.probe.state());
    await this.deps.notifications.notify({ type: 'BoxRestarted', problems });
  }
}
