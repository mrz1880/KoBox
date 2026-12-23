import { beforeEach, describe, expect, it } from 'vitest';
import { RunWeeklyMaintenance } from '../../../../src/application/maintenance/RunWeeklyMaintenance.js';
import type { MaintenanceEvent } from '../../../../src/domain/maintenance/events.js';

const GIB = 1024 ** 3;
const TUESDAY = '2026-12-29';

// what the Tuesday window can see and do, recorded in the order it did it
class Box {
  current = 'aaa';
  latest = { sha: 'bbb', green: true };
  freeBytes = 80 * GIB;
  jobRunning = false;
  rebootRequired = false;
  announcedFor: string | undefined;
  failing: 'upgrade' | 'install' | undefined;
  githubDown = false;
  readonly did: string[] = [];
  readonly sent: MaintenanceEvent[] = [];
}

function windowOf(box: Box): Promise<void> {
  return new RunWeeklyMaintenance({
    jobs: { anyRunning: () => Promise.resolve(box.jobRunning) },
    channel: {
      latest: () => (box.githubDown ? Promise.reject(new Error('GitHub answered 503')) : Promise.resolve(box.latest)),
    },
    releases: { currentSha: () => Promise.resolve(box.current) },
    disk: { freeBytes: () => Promise.resolve(box.freeBytes) },
    upgrade: {
      execute: ({ to }) => {
        if (box.failing === 'upgrade') {
          return Promise.reject(new Error('build failed'));
        }
        box.did.push(`upgrade ${to}`);
        return Promise.resolve();
      },
    },
    install: {
      run: () => {
        if (box.failing === 'install') {
          return Promise.reject(new Error('nginx -t failed'));
        }
        box.did.push('install');
        return Promise.resolve();
      },
    },
    reboot: { required: () => Promise.resolve(box.rebootRequired) },
    announcements: { announcedFor: () => Promise.resolve(box.announcedFor), record: () => Promise.resolve() },
    machine: {
      restart: () => {
        box.did.push('restart');
        return Promise.resolve();
      },
    },
    notifications: {
      notify: (event: MaintenanceEvent) => {
        box.sent.push(event);
        return Promise.resolve();
      },
    },
    today: () => TUESDAY,
    clock: () => '2026-12-29 04:00:00',
  }).execute();
}

let box: Box;

beforeEach(() => {
  box = new Box();
});

describe('the Tuesday 05:00 window', () => {
  // a release can change the pinned components: install brings them in
  it('should_move_to_the_newest_green_release_then_install_it', async () => {
    await windowOf(box);

    expect(box.did).toEqual(['upgrade bbb', 'install']);
    expect(box.sent).toEqual([{ type: 'KoboxUpgraded', from: 'aaa', to: 'bbb' }]);
  });

  it('should_leave_a_box_already_on_the_newest_release_alone', async () => {
    box.current = 'bbb';

    await windowOf(box);

    expect(box.did).toEqual([]);
    expect(box.sent).toEqual([]);
  });

  it('should_hold_a_release_back_while_its_ci_has_not_passed', async () => {
    box.latest = { sha: 'bbb', green: false };

    await windowOf(box);

    expect(box.did).toEqual([]);
    expect(box.sent).toEqual([{ type: 'KoboxUpgradeHeldBack', reason: 'ci-not-passed', sha: 'bbb' }]);
  });

  it('should_hold_a_release_back_on_a_disk_too_full_to_build_it', async () => {
    box.freeBytes = 12 * GIB;

    await windowOf(box);

    expect(box.did).toEqual([]);
    expect(box.sent).toEqual([{ type: 'KoboxUpgradeHeldBack', reason: 'not-enough-space', sha: 'bbb' }]);
  });

  // a box left on a release that did not install is no box to restart
  it.each(['upgrade', 'install'] as const)('should_stop_at_a_failed_%s_and_say_so', async (step) => {
    box.failing = step;
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).not.toContain('restart');
    expect(box.sent).toEqual([
      expect.objectContaining({ type: 'WeeklyMaintenanceStopped', step }),
    ]);
  });

  it('should_restart_last_when_debian_awaits_it_and_the_members_were_told', async () => {
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).toEqual(['upgrade bbb', 'install', 'restart']);
  });

  it('should_not_restart_a_box_whose_members_were_not_told', async () => {
    box.rebootRequired = true;
    box.announcedFor = '2026-12-22';

    await windowOf(box);

    expect(box.did).not.toContain('restart');
  });

  // an upgrade restarts the worker, and a restart the whole box: either would
  // cut a running job (a backup, a transfer) short
  it('should_skip_the_week_while_the_worker_is_in_a_job', async () => {
    box.jobRunning = true;
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).toEqual([]);
    expect(box.sent).toEqual([{ type: 'WeeklyMaintenanceSkipped', reason: 'a-job-was-running' }]);
  });

  // a kernel waiting for its restart does not wait on GitHub as well
  it('should_still_restart_when_the_newest_release_cannot_be_looked_up', async () => {
    box.githubDown = true;
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).toEqual(['restart']);
    expect(box.sent).toEqual([
      { type: 'KoboxUpgradeHeldBack', reason: 'release-unknown', detail: 'GitHub answered 503' },
    ]);
  });
});

