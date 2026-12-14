// KoBox paused a member's downloads because their space is full: an admin may
// want to raise their allowance, or tell them, before the member notices.
export interface DownloadsPausedForFullSpace {
  readonly type: 'DownloadsPausedForFullSpace';
  readonly username: string;
  readonly paused: number;
  readonly usedBytes: number;
  readonly allowanceBytes: number;
}

export type SpaceEvent = DownloadsPausedForFullSpace;
