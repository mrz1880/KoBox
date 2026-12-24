// The Tuesday 05:00 window: KoBox moves to its newest release when that
// release passed its CI, and the box restarts when Debian asked for it and the
// members were told the evening before.

// the newest commit of the release branch, and whether every CI check passed on it
export interface LatestRelease {
  readonly sha: string;
  readonly green: boolean;
}

// a build fills node_modules and a staged tree next to the running one, and a
// full disk stops more than the upgrade: below this, the build is not tried
export const MIN_FREE_BYTES_TO_UPGRADE = 30 * 1024 ** 3;

export type UpgradeDecision =
  | { readonly kind: 'upgrade'; readonly to: string }
  | { readonly kind: 'up-to-date' }
  | { readonly kind: 'wait-for-ci'; readonly sha: string }
  | { readonly kind: 'rolled-back'; readonly sha: string }
  | { readonly kind: 'not-enough-space'; readonly sha: string; readonly freeBytes: number };

export function decideUpgrade(facts: {
  readonly current: string | undefined;
  readonly latest: LatestRelease;
  readonly freeBytes: number;
  // the release an earlier window went back from: it broke the box once
  readonly rejected?: string | undefined;
}): UpgradeDecision {
  const { current, latest, freeBytes } = facts;
  if (latest.sha === current) {
    return { kind: 'up-to-date' };
  }
  if (latest.sha === facts.rejected) {
    return { kind: 'rolled-back', sha: latest.sha };
  }
  if (!latest.green) {
    return { kind: 'wait-for-ci', sha: latest.sha };
  }
  if (freeBytes < MIN_FREE_BYTES_TO_UPGRADE) {
    return { kind: 'not-enough-space', sha: latest.sha, freeBytes };
  }
  return { kind: 'upgrade', to: latest.sha };
}

// Dates are the box's own calendar days, 'YYYY-MM-DD'.
export function mayRestart(facts: {
  readonly rebootRequired: boolean;
  // the day the members were last told the box would restart
  readonly announcedFor: string | undefined;
  readonly today: string;
}): boolean {
  return facts.rebootRequired && facts.announcedFor === facts.today;
}

const DAY_MS = 86_400_000;

// the day a Monday evening's mail announces the restart for
export function dayAfter(day: string): string {
  // a calendar day, reckoned at UTC noon so no zone or clock change can move it
  return new Date(Date.parse(`${day}T12:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}
