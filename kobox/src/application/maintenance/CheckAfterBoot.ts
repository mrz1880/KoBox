import type { MaintenanceNotificationPort } from './NightlyUpgradePorts.js';

// what a box that just started looks like from the root worker's side
export interface BootState {
  readonly failedUnits: readonly string[];
  readonly firewallActive: boolean;
  // members whose rTorrent is enabled and not running
  readonly stoppedRtorrents: readonly string[];
  readonly portalAnswers: boolean;
}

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
    const state = await this.deps.probe.state();
    const problems = [
      ...(state.failedUnits.length > 0 ? [`failed units: ${state.failedUnits.join(', ')}`] : []),
      ...(state.firewallActive ? [] : ['the firewall is not loaded']),
      ...state.stoppedRtorrents.map((member) => `rTorrent is not running for ${member}`),
      ...(state.portalAnswers ? [] : ['the portal does not answer']),
    ];
    await this.deps.notifications.notify({ type: 'BoxRestarted', problems });
  }
}
