import { describe, expect, it } from 'vitest';
import { UnattendedUpgradeRun } from '../../../../src/domain/maintenance/unattendedUpgrades.js';

// lines as unattended-upgrades 2.12 (Debian 13) writes them to its log
const NIGHT = [
  '2026-12-23 04:30:05,123 INFO Starting unattended upgrades script',
  '2026-12-23 04:30:05,124 INFO Allowed origins are: origin=Debian,codename=trixie',
  '2026-12-23 04:30:10,201 INFO Packages that will be upgraded: libc6 openssl',
  '2026-12-23 04:30:10,202 INFO Writing dpkg log to /var/log/unattended-upgrades/unattended-upgrades-dpkg.log',
  '2026-12-23 04:31:02,950 INFO All upgrades installed',
].join('\n');

describe('the last night of unattended upgrades', () => {
  it('should_name_the_packages_it_upgraded', () => {
    const run = UnattendedUpgradeRun.lastIn(NIGHT);

    expect(run?.outcome()).toEqual({ kind: 'upgraded', packages: ['libc6', 'openssl'] });
    expect(run?.startedAt).toBe('2026-12-23 04:30:05');
  });

  it('should_tell_a_failed_night_by_the_errors_it_logged', () => {
    const run = UnattendedUpgradeRun.lastIn(
      [
        '2026-12-23 04:30:05,123 INFO Starting unattended upgrades script',
        '2026-12-23 04:30:10,201 INFO Packages that will be upgraded: libc6',
        '2026-12-23 04:30:40,001 ERROR Installing the upgrades failed!',
        '2026-12-23 04:30:40,002 ERROR error message: installArchives() failed',
      ].join('\n'),
    );

    expect(run?.outcome()).toEqual({
      kind: 'failed',
      errors: ['Installing the upgrades failed!', 'error message: installArchives() failed'],
    });
  });

  it('should_tell_a_night_with_nothing_to_install', () => {
    const run = UnattendedUpgradeRun.lastIn(
      [
        '2026-12-23 04:30:05,123 INFO Starting unattended upgrades script',
        '2026-12-23 04:30:09,500 INFO No packages found that can be upgraded unattended and no pending auto-removals',
      ].join('\n'),
    );

    expect(run?.outcome()).toEqual({ kind: 'nothing-to-install' });
  });

  // a large night can outlast the hour it is read at: half a report is worse than a later one
  it('should_tell_a_night_still_running', () => {
    const run = UnattendedUpgradeRun.lastIn(NIGHT.split('\n').slice(0, 3).join('\n'));

    expect(run?.outcome()).toEqual({ kind: 'running' });
  });
});
