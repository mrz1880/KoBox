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
  // what watching the box after the install finds wrong
  problemsAfterInstall: string[] = [];
  rollbackFails = false;
  // the release the window went back from, kept between two Tuesdays
  rejected: string | undefined;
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
      rollback: () => {
        if (box.rollbackFails) {
          return Promise.reject(new Error('worker did not come up'));
        }
        box.did.push('rollback');
        box.failing = undefined;
        // the release it returns to installs as it did before
        box.problemsAfterInstall = [];
        return Promise.resolve();
      },
    },
    health: { watch: () => Promise.resolve(box.problemsAfterInstall) },
    rejected: {
      sha: () => Promise.resolve(box.rejected),
      record: (sha: string) => {
        box.rejected = sha;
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

  // a failed upgrade flips back by itself, and is no box to restart
  it('should_stop_at_a_failed_upgrade_and_say_so', async () => {
    box.failing = 'upgrade';
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).not.toContain('restart');
    expect(box.sent).toEqual([
      expect.objectContaining({ type: 'WeeklyMaintenanceStopped', step: 'upgrade' }),
    ]);
  });

  // a release that does not install leaves the box half converged
  it('should_go_back_to_the_previous_release_when_the_install_fails', async () => {
    box.failing = 'install';
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).toEqual(['upgrade bbb', 'rollback', 'install']);
    expect(box.sent).toEqual([
      { type: 'KoboxUpgradeRolledBack', from: 'aaa', to: 'bbb', problems: ['the install failed: nginx -t failed'] },
    ]);
  });

  // the members find a broken release at breakfast otherwise, with nobody up
  it('should_go_back_to_the_previous_release_when_the_box_is_not_whole_after_the_install', async () => {
    box.problemsAfterInstall = ['rTorrent restarted 8 times for alice while KoBox watched'];
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).toEqual(['upgrade bbb', 'install', 'rollback', 'install']);
    expect(box.sent).toEqual([
      {
        type: 'KoboxUpgradeRolledBack',
        from: 'aaa',
        to: 'bbb',
        problems: ['rTorrent restarted 8 times for alice while KoBox watched'],
      },
    ]);
  });

  // the one case nobody can fix at 05:00 without a person: every admin hears it
  it('should_say_what_was_wrong_when_going_back_fails_too', async () => {
    box.problemsAfterInstall = ['the portal does not answer'];
    box.rollbackFails = true;
    box.rebootRequired = true;
    box.announcedFor = TUESDAY;

    await windowOf(box);

    expect(box.did).toEqual(['upgrade bbb', 'install']);
    expect(box.sent).toEqual([
      {
        type: 'WeeklyMaintenanceStopped',
        step: 'rollback',
        detail: 'the portal does not answer; going back failed: worker did not come up',
      },
    ]);
  });

  // the same broken release would come back every Tuesday, and go again
  it('should_not_install_again_a_release_it_went_back_from', async () => {
    box.problemsAfterInstall = ['the portal does not answer'];
    await windowOf(box);
    box.did.length = 0;
    box.sent.length = 0;

    await windowOf(box);

    expect(box.did).toEqual([]);
    expect(box.sent).toEqual([{ type: 'KoboxUpgradeHeldBack', reason: 'rolled-back', sha: 'bbb' }]);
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

