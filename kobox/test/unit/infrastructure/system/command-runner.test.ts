import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExecFileRunner } from '../../../../src/infrastructure/system/CommandRunner.js';

// ExecFileRunner shells out for real here (node:child_process execFile with a
// harmless binary) — the env overlay is precisely the part a fake cannot prove.
describe('ExecFileRunner', () => {
  it('should_say_a_command_was_stopped_for_taking_too_long', async () => {
    // node's own message ("Command failed: <argv>") hid the kill: two CI runs
    // read as a failed systemctl reload when the reload had only been slow
    const runner = new ExecFileRunner();

    await expect(
      runner.run({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 5000)'], timeoutMs: 200 }),
    ).rejects.toThrow(/timed out after 200 ms/);
  });

  it('should_pass_the_env_overlay_to_the_child_process', async () => {
    const runner = new ExecFileRunner();

    const result = await runner.run({
      command: process.execPath,
      args: ['-e', 'process.stdout.write(process.env.KOBOX_TEST_OVERLAY ?? "missing")'],
      env: { KOBOX_TEST_OVERLAY: 'reached-the-child' },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('reached-the-child');
  });

  it('should_run_the_child_in_the_requested_directory', async () => {
    // corepack picks the pnpm version from the working directory, not --dir
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kobox-cwd-')));
    try {
      const result = await new ExecFileRunner().run({
        command: process.execPath,
        args: ['-e', 'process.stdout.write(process.cwd())'],
        cwd: dir,
      });

      expect(result.stdout).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('should_keep_the_parent_environment_visible_under_an_overlay', async () => {
    const runner = new ExecFileRunner();

    const result = await runner.run({
      command: process.execPath,
      args: ['-e', 'process.stdout.write(process.env.PATH ?? "missing")'],
      env: { KOBOX_TEST_OVERLAY: '1' },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toBe('missing');
    expect(result.stdout.length).toBeGreaterThan(0);
  });

  it('should_run_without_an_overlay_exactly_as_before', async () => {
    const runner = new ExecFileRunner();

    const result = await runner.run({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("plain")'],
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('plain');
  });
});
