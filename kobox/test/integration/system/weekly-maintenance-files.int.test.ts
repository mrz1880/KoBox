import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RejectedReleaseFile } from '../../../src/infrastructure/system/RejectedReleaseFile.js';
import { RestartAnnouncementsFile } from '../../../src/infrastructure/system/RestartAnnouncementsFile.js';
import { StatfsBuildDisk } from '../../../src/infrastructure/system/WeeklyMaintenanceHost.js';

describe('what the Tuesday window keeps and reads on disk', () => {
  it('should_remember_the_day_the_members_were_told_of', async () => {
    const announcements = new RestartAnnouncementsFile(
      join(mkdtempSync(join(tmpdir(), 'kobox-restart-')), 'state', 'restart-announced-for'),
    );
    expect(await announcements.announcedFor()).toBeUndefined();

    await announcements.record('2026-12-29');

    expect(await announcements.announcedFor()).toBe('2026-12-29');
  });

  it('should_remember_the_release_a_window_went_back_from', async () => {
    const rejected = new RejectedReleaseFile(
      join(mkdtempSync(join(tmpdir(), 'kobox-rejected-')), 'state', 'rejected-release'),
    );
    expect(await rejected.sha()).toBeUndefined();

    await rejected.record('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');

    expect(await rejected.sha()).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('should_measure_the_space_left_where_releases_are_built', async () => {
    expect(await new StatfsBuildDisk(tmpdir()).freeBytes()).toBeGreaterThan(0);
  });
});
