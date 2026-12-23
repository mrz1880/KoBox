import type { LatestRelease } from '../../domain/maintenance/weeklyMaintenance.js';

// whether the worker is in the middle of a job a restart would cut short
export interface RunningJobsPort {
  anyRunning(): Promise<boolean>;
}

// the newest commit KoBox publishes, and whether its CI passed
export interface ReleaseChannelPort {
  latest(): Promise<LatestRelease>;
}

export interface CurrentReleasePort {
  currentSha(): Promise<string | undefined>;
}

// free space where a release is built
export interface BuildDiskPort {
  freeBytes(): Promise<number>;
}

export interface ReleaseUpgradePort {
  execute(input: { readonly to: string; readonly now: string }): Promise<unknown>;
}

// kobox install, run by the release now current
export interface InstallRunPort {
  run(): Promise<void>;
}

export interface MachinePort {
  restart(): Promise<void>;
}
