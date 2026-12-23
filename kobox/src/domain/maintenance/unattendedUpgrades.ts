// What one run of Debian's unattended-upgrades did, read from its own log
// (/var/log/unattended-upgrades/unattended-upgrades.log). Times are the box's
// local time, as the log writes them: 'YYYY-MM-DD HH:MM:SS'. The messages are
// those of unattended-upgrades 2.12 (Debian 13), its log in English.
const RUN_START = 'INFO Starting unattended upgrades script';
const UPGRADING = 'INFO Packages that will be upgraded: ';
const ALL_INSTALLED = 'INFO All upgrades installed';
const NOTHING_TO_INSTALL = 'INFO No packages found that can be upgraded unattended';
const ERROR = ' ERROR ';
const STAMP_LENGTH = 'YYYY-MM-DD HH:MM:SS'.length;
// a run each night; two days without one means the nights stopped. Wide
// enough that the log's local time against a UTC clock never matters.
const STALLED_AFTER_MS = 2 * 24 * 3_600_000;

function epochMs(stamp: string): number {
  return Date.parse(`${stamp.replace(' ', 'T')}Z`);
}

export type NightOutcome =
  | { readonly kind: 'upgraded'; readonly packages: readonly string[] }
  | { readonly kind: 'nothing-to-install' }
  | { readonly kind: 'failed'; readonly errors: readonly string[] }
  // no end written yet: the run is still going
  | { readonly kind: 'running' };

function after(line: string, marker: string): string {
  return line.slice(line.indexOf(marker) + marker.length);
}

export class UnattendedUpgradeRun {
  private constructor(
    readonly startedAt: string,
    private readonly lines: readonly string[],
  ) {}

  // the most recent run in the log, or undefined when it never ran
  static lastIn(log: string): UnattendedUpgradeRun | undefined {
    const lines = log.split('\n');
    const start = lines.findLastIndex((line) => line.includes(RUN_START));
    if (start === -1) {
      return undefined;
    }
    const run = lines.slice(start);
    return new UnattendedUpgradeRun(run[0]?.slice(0, STAMP_LENGTH) ?? '', run);
  }

  // now: 'YYYY-MM-DD HH:MM:SS', UTC
  isStalledAt(now: string): boolean {
    return epochMs(now) - epochMs(this.startedAt) > STALLED_AFTER_MS;
  }

  outcome(): NightOutcome {
    const errors = this.lines
      .filter((line) => line.includes(ERROR))
      .map((line) => after(line, ERROR));
    if (errors.length > 0) {
      return { kind: 'failed', errors };
    }
    if (this.lines.some((line) => line.includes(NOTHING_TO_INSTALL))) {
      return { kind: 'nothing-to-install' };
    }
    if (!this.lines.some((line) => line.includes(ALL_INSTALLED))) {
      return { kind: 'running' };
    }
    const packages = this.lines
      .filter((line) => line.includes(UPGRADING))
      .flatMap((line) => after(line, UPGRADING).split(' '))
      .filter((name) => name !== '');
    return { kind: 'upgraded', packages };
  }
}
