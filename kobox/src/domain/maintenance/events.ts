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

export type MaintenanceEvent = SystemUpdatesInstalled | SystemUpdatesFailed | SystemUpdatesStalled;
