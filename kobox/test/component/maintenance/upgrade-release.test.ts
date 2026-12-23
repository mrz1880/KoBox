import { describe, expect, it } from 'vitest';
import type { GitPort } from '../../../src/application/maintenance/GitPort.js';
import type {
  ReleaseRecord,
  ReleaseRepositoryPort,
  ReleaseState,
} from '../../../src/application/maintenance/ReleaseRepositoryPort.js';
import { UpgradeError, UpgradeRelease } from '../../../src/application/maintenance/UpgradeRelease.js';
import type { UpgradeHostPort } from '../../../src/application/maintenance/UpgradeHostPort.js';

const SETTINGS = {
  repoDir: '/opt/KoBox',
  releasesDir: '/opt/kobox/releases',
  currentLink: '/opt/kobox/current',
};
const SHA = 'a'.repeat(40);
const STAGED_PATH = `/opt/kobox/releases/${SHA}`;
const NOW = '2026-07-25 10:00:00';

class FakeGit implements GitPort {
  fetched = 0;
  readonly fetchedRefs: string[] = [];
  refs = new Map<string, string>([['v2.0.0', SHA]]);
  readonly worktrees = new Map<string, string>();

  fetch(_repo: string, ref: string): Promise<void> {
    this.fetched += 1;
    this.fetchedRefs.push(ref);
    return Promise.resolve();
  }

  refExists(_repo: string, ref: string): Promise<boolean> {
    return Promise.resolve(this.refs.has(ref));
  }

  resolveRef(_repo: string, ref: string): Promise<string> {
    const sha = this.refs.get(ref);
    return sha ? Promise.resolve(sha) : Promise.reject(new Error(`unknown ref ${ref}`));
  }

  worktreeAdd(_repo: string, path: string, ref: string): Promise<void> {
    // mirrors git: adding over an existing worktree is an error
    if (this.worktrees.has(path)) {
      return Promise.reject(new Error(`fatal: '${path}' already exists`));
    }
    this.worktrees.set(path, ref);
    return Promise.resolve();
  }

  failRemove = false;

  worktreeRemove(_repo: string, path: string): Promise<void> {
    if (this.failRemove) {
      return Promise.reject(new Error('fatal: not a working tree'));
    }
    this.worktrees.delete(path);
    return Promise.resolve();
  }

  currentRef(): Promise<string> {
    return Promise.resolve('b'.repeat(40));
  }
}

class InMemoryReleases implements ReleaseRepositoryPort {
  readonly rows: {
    id: number;
    ref: string;
    path: string;
    state: ReleaseState;
    createdAt: string;
    switchedAt?: string | undefined;
  }[] = [];
  private nextId = 1;

  record(ref: string, path: string, now: string): Promise<number> {
    // mirrors the Sqlite upsert: one row per path, re-staging reuses it
    const existing = this.rows.find((r) => r.path === path);
    if (existing) {
      existing.ref = ref;
      existing.state = 'staged';
      existing.createdAt = now;
      delete existing.switchedAt;
      return Promise.resolve(existing.id);
    }
    const id = this.nextId++;
    this.rows.push({ id, ref, path, state: 'staged', createdAt: now });
    return Promise.resolve(id);
  }

  setState(id: number, state: ReleaseState, now: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row) {
      row.state = state;
      if (state === 'current') {
        row.switchedAt = now;
      }
    }
    return Promise.resolve();
  }

  private snapshot(row: (typeof this.rows)[number]): ReleaseRecord {
    return {
      id: row.id,
      ref: row.ref,
      path: row.path,
      state: row.state,
      createdAt: row.createdAt,
      ...(row.switchedAt !== undefined && { switchedAt: row.switchedAt }),
    };
  }

  findByState(state: ReleaseState): Promise<ReleaseRecord | undefined> {
    const row = [...this.rows].reverse().find((r) => r.state === state);
    return Promise.resolve(row ? this.snapshot(row) : undefined);
  }

  list(): Promise<readonly ReleaseRecord[]> {
    return Promise.resolve([...this.rows].reverse().map((row) => this.snapshot(row)));
  }

  forget(id: number): Promise<void> {
    this.rows.splice(
      this.rows.findIndex((r) => r.id === id),
      1,
    );
    return Promise.resolve();
  }
}

class FakeUpgradeHost implements UpgradeHostPort {
  built: string[] = [];
  migrated: string[] = [];
  current: string | undefined = '/opt/KoBox/kobox';
  readonly switches: string[] = [];
  restarts = 0;
  failBuild = false;
  failMigrate = false;
  failVerifyOnce = false;
  failVerifyAlways = false;
  // what a failing build rejects with, when it is not an Error
  buildRejection: unknown = undefined;

  buildRelease(path: string): Promise<void> {
    if (this.failBuild) {
      return Promise.reject(new Error('pnpm build exited 2'));
    }
    if (this.buildRejection !== undefined) {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a dependency may reject with a bare value
      return Promise.reject(this.buildRejection);
    }
    this.built.push(path);
    return Promise.resolve();
  }

  migrateWith(path: string): Promise<void> {
    if (this.failMigrate) {
      return Promise.reject(new Error('migrate exited 1'));
    }
    this.migrated.push(path);
    return Promise.resolve();
  }

  currentTarget(): Promise<string | undefined> {
    return Promise.resolve(this.current);
  }

  switchCurrent(_link: string, target: string): Promise<void> {
    this.current = target;
    this.switches.push(target);
    return Promise.resolve();
  }

  readonly portalRestarts: string[] = [];

  restartPortal(): Promise<void> {
    this.portalRestarts.push('restarted');
    return Promise.resolve();
  }

  restartWorkerAndVerify(): Promise<boolean> {
    this.restarts += 1;
    if (this.failVerifyAlways) {
      return Promise.resolve(false);
    }
    if (this.failVerifyOnce) {
      this.failVerifyOnce = false;
      return Promise.resolve(false);
    }
    return Promise.resolve(true);
  }
}

interface World {
  git: FakeGit;
  releases: InMemoryReleases;
  host: FakeUpgradeHost;
  backups: string[];
  upgrade: UpgradeRelease;
}

function world(): World {
  const git = new FakeGit();
  const releases = new InMemoryReleases();
  const host = new FakeUpgradeHost();
  const backups: string[] = [];
  const upgrade = new UpgradeRelease({
    git,
    releases,
    host,
    backup: {
      execute: (input: { now: string }) => {
        backups.push(input.now);
        return Promise.resolve({
          created: '/var/backups/kobox/x',
          skippedDirs: [],
          failedMembers: [],
          deleted: [],
        });
      },
    },
    settings: SETTINGS,
  });
  return { git, releases, host, backups, upgrade };
}

describe('UpgradeRelease', () => {
  it('should_stage_build_backup_migrate_switch_and_restart_in_order', async () => {
    const w = world();

    const report = await w.upgrade.execute({ to: 'v2.0.0', now: NOW });

    expect(w.git.fetched).toBe(1);
    expect(w.git.worktrees.get(STAGED_PATH)).toBe('v2.0.0');
    expect(w.host.built).toEqual([STAGED_PATH]);
    expect(w.backups).toEqual([NOW]); // backup BEFORE migration
    expect(w.host.migrated).toEqual([STAGED_PATH]);
    expect(w.host.current).toBe(STAGED_PATH);
    expect(w.host.restarts).toBe(1);
    expect(report.to).toBe('v2.0.0');
    expect(report.sha).toBe(SHA);
    expect((await w.releases.findByState('current'))?.path).toBe(STAGED_PATH);
  });

  it('should_fail_with_guidance_when_the_ref_does_not_exist', async () => {
    const w = world();

    await expect(w.upgrade.execute({ to: 'v9.9.9', now: NOW })).rejects.toThrow(/v9\.9\.9/);
    expect(w.host.built).toEqual([]);
    expect(w.host.current).toBe('/opt/KoBox/kobox'); // untouched
  });

  it('should_remove_the_worktree_and_keep_current_when_the_build_fails', async () => {
    const w = world();
    w.host.failBuild = true;

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(/pnpm build/);

    expect(w.git.worktrees.size).toBe(0); // staged tree cleaned up
    expect(w.host.current).toBe('/opt/KoBox/kobox');
    expect(w.host.restarts).toBe(0);
    expect((await w.releases.list())[0]?.state).toBe('failed');
  });

  it('should_keep_current_when_the_migration_fails_after_the_backup', async () => {
    const w = world();
    w.host.failMigrate = true;

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(/migrate/);

    expect(w.backups).toHaveLength(1);
    expect(w.host.current).toBe('/opt/KoBox/kobox');
    expect(w.git.worktrees.size).toBe(0);
    expect((await w.releases.list())[0]?.state).toBe('failed');
  });

  it('should_flip_back_when_the_new_worker_does_not_come_up', async () => {
    const w = world();
    w.host.failVerifyOnce = true;

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(/worker/i);

    // §5.6: the old version keeps running, loudly
    expect(w.host.current).toBe('/opt/KoBox/kobox');
    expect(w.host.switches).toEqual([STAGED_PATH, '/opt/KoBox/kobox']);
    expect(w.host.restarts).toBe(2); // failed verify + rollback restart
    expect((await w.releases.list())[0]?.state).toBe('failed');
  });

  it('should_retry_cleanly_after_a_failed_build', async () => {
    // the natural response to a transient registry flake is `upgrade --to`
    // again — the failed row and any leftover worktree must not block it
    const w = world();
    w.host.failBuild = true;
    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(/pnpm build/);
    w.host.failBuild = false;

    const report = await w.upgrade.execute({ to: 'v2.0.0', now: '2026-07-25 11:00:00' });

    expect(report.to).toBe('v2.0.0');
    expect(w.host.current).toBe(STAGED_PATH);
    expect((await w.releases.findByState('current'))?.path).toBe(STAGED_PATH);
  });

  it('should_re_upgrade_to_a_release_that_still_has_its_worktree_after_rollback', async () => {
    const w = world();
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    w.git.refs.set('v3.0.0', 'c'.repeat(40));
    await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });
    await w.upgrade.rollback({ now: '2026-07-25 12:00:00' }); // back on v2, v3 worktree remains

    const report = await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 13:00:00' });

    expect(report.to).toBe('v3.0.0');
    expect(w.host.current).toBe(`/opt/kobox/releases/${'c'.repeat(40)}`);
  });

  it('should_refuse_when_a_staged_release_is_already_pending', async () => {
    const w = world();
    await w.releases.record('v1.5.0', '/opt/kobox/releases/old', NOW);

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(
      new UpgradeError(
        'a staged release already exists (v1.5.0 at /opt/kobox/releases/old): a previous upgrade crashed; remove the worktree and mark the row failed before retrying',
      ),
    );
  });

  it('should_rollback_to_the_previous_release', async () => {
    const w = world();
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    w.git.refs.set('v3.0.0', 'c'.repeat(40));
    await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });
    expect(w.host.current).toBe(`/opt/kobox/releases/${'c'.repeat(40)}`);

    const report = await w.upgrade.rollback({ now: '2026-07-25 12:00:00' });

    expect(w.host.current).toBe(STAGED_PATH); // back on v2
    expect(report.to).toBe('v2.0.0');
    expect((await w.releases.findByState('current'))?.ref).toBe('v2.0.0');
    expect((await w.releases.findByState('previous'))?.ref).toBe('v3.0.0');
  });

  it('should_build_and_link_the_package_subdir_when_the_repo_nests_it', async () => {
    const w = world();
    const nested = new UpgradeRelease({
      git: w.git,
      releases: w.releases,
      host: w.host,
      backup: { execute: () => Promise.resolve({ created: '/b', skippedDirs: [], failedMembers: [], deleted: [] }) },
      settings: { ...SETTINGS, packageSubdir: 'kobox' },
    });

    await nested.execute({ to: 'v2.0.0', now: NOW });

    expect(w.host.built).toEqual([`${STAGED_PATH}/kobox`]);
    expect(w.host.migrated).toEqual([`${STAGED_PATH}/kobox`]);
    expect(w.host.current).toBe(`${STAGED_PATH}/kobox`);
    // the ledger keeps the worktree root (what git added/removes)
    expect((await w.releases.findByState('current'))?.path).toBe(STAGED_PATH);
  });

  it('should_refuse_rollback_without_a_previous_release', async () => {
    const w = world();

    await expect(w.upgrade.rollback({ now: NOW })).rejects.toThrow(
      new UpgradeError('no previous release recorded: nothing to roll back to'),
    );
  });
});

describe('the portal after an upgrade', () => {
  it('should_restart_it_too_rather_than_leave_it_on_the_old_code', async () => {
    // both units run from /opt/kobox/current. Restarting only the worker left
    // the portal serving the previous release: on a live box that showed up as
    // a folder the portal accepted and the worker then refused, with a message
    // about a rule that no longer existed.
    const w = world();

    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });

    expect(w.host.portalRestarts).toHaveLength(1);
  });

  it('should_restart_it_after_a_rollback_as_well', async () => {
    // a portal left on a release that was rolled back is the same split, the
    // other way round
    // a rollback needs something to roll back TO, so two releases first
    const w = world();
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    w.git.refs.set('v3.0.0', 'c'.repeat(40));
    await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });
    w.host.portalRestarts.length = 0;

    await w.upgrade.rollback({ now: '2026-07-25 12:00:00' });

    expect(w.host.portalRestarts).toHaveLength(1);
  });
});

describe('UpgradeRelease edges', () => {
  it('should_not_fetch_when_asked_to_upgrade_offline', async () => {
    const w = world();

    await w.upgrade.execute({ to: 'v2.0.0', now: NOW, offline: true });

    expect(w.git.fetched).toBe(0);
    expect(w.host.current).toBe(STAGED_PATH);
  });

  it('should_fetch_the_ref_it_was_asked_to_stage', async () => {
    // the remote is asked for the ref itself, so a sha pinned from a branch
    // the box clone does not follow still arrives
    const w = world();

    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });

    expect(w.git.fetchedRefs).toEqual(['v2.0.0']);
  });

  it('should_fetch_when_offline_is_explicitly_off', async () => {
    const w = world();

    await w.upgrade.execute({ to: 'v2.0.0', now: NOW, offline: false });

    expect(w.git.fetched).toBe(1);
  });

  it('should_say_where_the_missing_ref_was_looked_for', async () => {
    const w = world();
    // a repo that lists no such ref but could still resolve it must not be trusted
    w.git.refs.set('v9.9.9', SHA);
    w.git.refExists = () => Promise.resolve(false);

    await expect(w.upgrade.execute({ to: 'v9.9.9', now: NOW })).rejects.toThrow(
      new UpgradeError(
        'ref "v9.9.9" not found in /opt/KoBox: push the tag to the remote or check the spelling',
      ),
    );
    expect(w.host.built).toEqual([]);
  });

  it('should_name_the_release_it_upgraded_from', async () => {
    const w = world();
    const first = await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    w.git.refs.set('v3.0.0', 'c'.repeat(40));

    const second = await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });

    expect(first.from).toBeUndefined();
    expect(second.from).toBe('v2.0.0');
    expect(second.backupDir).toBe('/var/backups/kobox/x');
    expect((await w.releases.findByState('previous'))?.ref).toBe('v2.0.0');
    expect((await w.releases.findByState('current'))?.switchedAt).toBe('2026-07-25 11:00:00');
  });

  it('should_keep_the_running_release_current_when_the_new_worker_does_not_come_up', async () => {
    const w = world();
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    w.git.refs.set('v3.0.0', 'c'.repeat(40));
    w.host.failVerifyOnce = true;

    await expect(
      w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' }),
    ).rejects.toThrow(
      new UpgradeError(
        'worker did not come up on v3.0.0, reverted to the previous release (DB backup at /var/backups/kobox/x)',
      ),
    );
    expect((await w.releases.findByState('current'))?.ref).toBe('v2.0.0');
    expect(await w.releases.findByState('previous')).toBeUndefined();
  });

  it('should_say_loudly_when_the_revert_restart_failed_too', async () => {
    const w = world();
    w.host.failVerifyAlways = true;

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(
      new UpgradeError(
        'worker did not come up on v2.0.0 AND the revert restart failed too: inspect journalctl -u kobox-worker NOW (DB backup at /var/backups/kobox/x)',
      ),
    );
    expect(w.host.current).toBe('/opt/KoBox/kobox');
    expect(w.host.portalRestarts).toHaveLength(1);
  });

  it('should_not_claim_a_revert_when_there_was_nothing_to_flip_back_to', async () => {
    const w = world();
    w.host.current = undefined;
    w.host.failVerifyOnce = true;

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(
      'AND the revert restart failed too',
    );
    expect(w.host.switches).toEqual([STAGED_PATH]);
    expect(w.host.restarts).toBe(1);
    expect(w.host.portalRestarts).toEqual([]);
  });

  it('should_link_the_worktree_root_when_the_package_subdir_is_empty', async () => {
    const w = world();
    const flat = new UpgradeRelease({
      git: w.git,
      releases: w.releases,
      host: w.host,
      backup: { execute: () => Promise.resolve({ created: '/b', skippedDirs: [], failedMembers: [], deleted: [] }) },
      settings: { ...SETTINGS, packageSubdir: '' },
    });

    await flat.execute({ to: 'v2.0.0', now: NOW });

    expect(w.host.built).toEqual([STAGED_PATH]);
    expect(w.host.current).toBe(STAGED_PATH);
  });

  it('should_surface_the_build_failure_even_when_the_cleanup_fails_too', async () => {
    const w = world();
    w.git.failRemove = true;
    w.host.failBuild = true;

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow('pnpm build exited 2');
    expect((await w.releases.list())[0]?.state).toBe('failed');
  });

  it('should_turn_a_bare_rejection_from_the_build_into_an_error', async () => {
    const w = world();
    w.host.buildRejection = 'exit status 2';

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: NOW })).rejects.toThrow(
      new Error('exit status 2'),
    );
  });

  it('should_leave_the_ledger_alone_when_the_rolled_back_worker_does_not_come_up', async () => {
    const w = world();
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    w.git.refs.set('v3.0.0', 'c'.repeat(40));
    await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });
    w.host.portalRestarts.length = 0;
    w.host.failVerifyOnce = true;

    await expect(w.upgrade.rollback({ now: '2026-07-25 12:00:00' })).rejects.toThrow(
      new UpgradeError(
        'worker did not come up on v2.0.0 after rollback: inspect journalctl -u kobox-worker',
      ),
    );
    expect((await w.releases.findByState('current'))?.ref).toBe('v3.0.0');
    expect(w.host.portalRestarts).toEqual([]);
  });

  it('should_roll_back_into_the_package_subdir_and_report_the_worktree_root', async () => {
    const w = world();
    const nested = new UpgradeRelease({
      git: w.git,
      releases: w.releases,
      host: w.host,
      backup: { execute: () => Promise.resolve({ created: '/b', skippedDirs: [], failedMembers: [], deleted: [] }) },
      settings: { ...SETTINGS, packageSubdir: 'kobox' },
    });
    await nested.execute({ to: 'v2.0.0', now: NOW });
    w.git.refs.set('v3.0.0', 'c'.repeat(40));
    await nested.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });

    const report = await nested.rollback({ now: '2026-07-25 12:00:00' });

    expect(w.host.current).toBe(`${STAGED_PATH}/kobox`);
    expect(report).toEqual({ to: 'v2.0.0', path: STAGED_PATH });
  });

  it('should_keep_only_the_running_and_the_previous_release_after_an_upgrade', async () => {
    const w = world();
    const v3 = 'c'.repeat(40);
    const v4 = 'd'.repeat(40);
    w.git.refs.set('v3.0.0', v3);
    w.git.refs.set('v4.0.0', v4);
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });

    await w.upgrade.execute({ to: 'v4.0.0', now: '2026-07-25 12:00:00' });

    expect([...w.git.worktrees.keys()].sort()).toEqual([
      `/opt/kobox/releases/${v3}`,
      `/opt/kobox/releases/${v4}`,
    ]);
    expect(w.releases.rows.map((r) => r.ref).sort()).toEqual(['v3.0.0', 'v4.0.0']);
  });

  it('should_still_report_the_upgrade_when_an_old_release_will_not_go_away', async () => {
    const w = world();
    w.git.refs.set('v3.0.0', 'c'.repeat(40));
    w.git.refs.set('v4.0.0', 'd'.repeat(40));
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });
    await w.upgrade.execute({ to: 'v3.0.0', now: '2026-07-25 11:00:00' });
    w.git.failRemove = true;

    const report = await w.upgrade.execute({ to: 'v4.0.0', now: '2026-07-25 12:00:00' });

    expect(report.to).toBe('v4.0.0');
    expect(w.releases.rows.map((r) => r.ref)).toContain('v2.0.0'); // retried next time
  });

  it('should_refuse_to_restage_the_release_that_is_running', async () => {
    // restaging removes the tree at that path first: the worker runs from it
    const w = world();
    await w.upgrade.execute({ to: 'v2.0.0', now: NOW });

    await expect(w.upgrade.execute({ to: 'v2.0.0', now: '2026-07-25 11:00:00' })).rejects.toThrow(
      /already running/,
    );
    expect(w.git.worktrees.has(STAGED_PATH)).toBe(true);
    expect(w.host.built).toEqual([STAGED_PATH]); // built once, not twice
  });

  it('should_name_its_error_so_callers_can_tell_it_apart', () => {
    expect(new UpgradeError('x').name).toBe('UpgradeError');
  });
});
