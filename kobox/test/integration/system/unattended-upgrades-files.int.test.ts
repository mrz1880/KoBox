import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UnattendedUpgradesFiles } from '../../../src/infrastructure/system/UnattendedUpgradesFiles.js';

function files(): { dir: string; adapter: UnattendedUpgradesFiles } {
  const dir = mkdtempSync(join(tmpdir(), 'kobox-uu-'));
  return {
    dir,
    adapter: new UnattendedUpgradesFiles({
      log: join(dir, 'unattended-upgrades.log'),
      rebootRequired: join(dir, 'reboot-required'),
      reported: join(dir, 'state', 'nightly-upgrades.reported'),
    }),
  };
}

describe('the files of the nightly upgrades', () => {
  it('should_read_an_absent_log_as_a_box_where_nothing_ran_yet', async () => {
    const { adapter } = files();

    expect(await adapter.read()).toBe('');
  });

  it('should_tell_a_restart_is_awaited_from_debians_mark', async () => {
    const { dir, adapter } = files();
    expect(await adapter.required()).toBe(false);

    writeFileSync(join(dir, 'reboot-required'), '*** System restart required ***\n');

    expect(await adapter.required()).toBe(true);
  });

  it('should_remember_what_it_last_reported', async () => {
    const { adapter } = files();
    expect(await adapter.last()).toBeUndefined();

    await adapter.record('2026-12-23 04:30:05');

    expect(await adapter.last()).toBe('2026-12-23 04:30:05');
  });
});
