import { beforeEach, describe, expect, it } from 'vitest';
import { ReportNightlyUpgrades } from '../../../../src/application/maintenance/ReportNightlyUpgrades.js';
import type { MaintenanceEvent } from '../../../../src/domain/maintenance/events.js';

const NIGHT = [
  '2026-12-23 04:30:05,123 INFO Starting unattended upgrades script',
  '2026-12-23 04:30:10,201 INFO Packages that will be upgraded: libc6 openssl',
  '2026-12-23 04:31:02,950 INFO All upgrades installed',
].join('\n');

class Box {
  log = '';
  rebootRequired = false;
  lastReported: string | undefined;
  readonly sent: MaintenanceEvent[] = [];
}

function report(box: Box, now = '2026-12-23 04:15:00'): Promise<void> {
  return new ReportNightlyUpgrades({
    log: { read: () => Promise.resolve(box.log) },
    reboot: { required: () => Promise.resolve(box.rebootRequired) },
    reports: {
      last: () => Promise.resolve(box.lastReported),
      record: (key: string) => {
        box.lastReported = key;
        return Promise.resolve();
      },
    },
    notifications: {
      notify: (event: MaintenanceEvent) => {
        box.sent.push(event);
        return Promise.resolve();
      },
    },
    clock: () => now,
  }).execute();
}

let box: Box;

beforeEach(() => {
  box = new Box();
});

describe('reporting the night of unattended upgrades', () => {
  it('should_say_what_was_installed_and_whether_the_box_must_restart', async () => {
    box.log = NIGHT;
    box.rebootRequired = true;

    await report(box);

    expect(box.sent).toEqual([
      { type: 'SystemUpdatesInstalled', packages: ['libc6', 'openssl'], rebootRequired: true },
    ]);
  });

  // the report runs every hour, so a long night is read once it has ended
  it('should_report_a_night_once', async () => {
    box.log = NIGHT;

    await report(box);
    await report(box);

    expect(box.sent).toHaveLength(1);
  });

  it('should_wait_for_a_night_still_running', async () => {
    box.log = NIGHT.split('\n').slice(0, 2).join('\n');
    await report(box);
    expect(box.sent).toEqual([]);

    box.log = NIGHT;
    await report(box);
    expect(box.sent).toHaveLength(1);
  });

  it('should_say_why_a_night_failed', async () => {
    box.log = [
      '2026-12-23 04:30:05,123 INFO Starting unattended upgrades script',
      '2026-12-23 04:30:40,001 ERROR Installing the upgrades failed!',
    ].join('\n');

    await report(box);

    expect(box.sent).toEqual([
      { type: 'SystemUpdatesFailed', errors: ['Installing the upgrades failed!'] },
    ]);
  });

  // a timer that stopped firing writes nothing: silence is the only sign
  it('should_warn_once_when_no_night_has_run_for_two_days', async () => {
    box.log = NIGHT;
    await report(box, '2026-12-23 04:15:00');
    box.sent.length = 0;

    await report(box, '2026-12-25 03:00:00');
    expect(box.sent).toEqual([]);

    await report(box, '2026-12-25 06:00:00');
    await report(box, '2026-12-25 07:00:00');
    expect(box.sent).toEqual([{ type: 'SystemUpdatesStalled', lastRunAt: '2026-12-23 04:30:05' }]);
  });
});
