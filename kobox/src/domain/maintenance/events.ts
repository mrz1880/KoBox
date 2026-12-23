// Debian's own updates, installed at night by unattended-upgrades: what went
// in, and whether the box now waits for a restart to run all of it.
export interface SystemUpdatesInstalled {
  readonly type: 'SystemUpdatesInstalled';
  readonly packages: readonly string[];
  readonly rebootRequired: boolean;
}

// the night's run stopped on an error: nothing is retried before the next night
export interface SystemUpdatesFailed {
  readonly type: 'SystemUpdatesFailed';
  readonly errors: readonly string[];
}

// no run for days: the timer stopped, or the updates were switched off by hand
export interface SystemUpdatesStalled {
  readonly type: 'SystemUpdatesStalled';
  readonly lastRunAt: string;
}

// the Tuesday window moved KoBox to a newer release and installed it
export interface KoboxUpgraded {
  readonly type: 'KoboxUpgraded';
  readonly from: string | undefined;
  readonly to: string;
}

// a newer release exists and the Tuesday window did not install it
export type KoboxUpgradeHeldBack =
  | {
      readonly type: 'KoboxUpgradeHeldBack';
      readonly reason: 'ci-not-passed' | 'not-enough-space';
      readonly sha: string;
    }
  // GitHub could not say which release is the newest
  | { readonly type: 'KoboxUpgradeHeldBack'; readonly reason: 'release-unknown'; readonly detail: string };

// a step of the Tuesday window failed: KoBox stays where that step left it,
// and the box is not restarted
export interface WeeklyMaintenanceStopped {
  readonly type: 'WeeklyMaintenanceStopped';
  readonly step: 'upgrade' | 'install';
  readonly detail: string;
}

// the Tuesday window did nothing this week
export interface WeeklyMaintenanceSkipped {
  readonly type: 'WeeklyMaintenanceSkipped';
  readonly reason: 'a-job-was-running';
}

// the box started again; problems is empty when everything came back
export interface BoxRestarted {
  readonly type: 'BoxRestarted';
  readonly problems: readonly string[];
}

export type MaintenanceEvent =
  | SystemUpdatesInstalled
  | SystemUpdatesFailed
  | SystemUpdatesStalled
  | KoboxUpgraded
  | KoboxUpgradeHeldBack
  | WeeklyMaintenanceStopped
  | WeeklyMaintenanceSkipped
  | BoxRestarted;
