import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExecFileRunner } from '../../../src/infrastructure/system/CommandRunner.js';
import { InstallHostAdapter } from '../../../src/infrastructure/system/InstallHostAdapter.js';

// Real trees, real tar: what a release swap leaves on disk is the whole point,
// and only a real directory can show a file that should have gone.
function release(dir: string, name: string, files: Record<string, string>): string {
  const top = join(dir, `src-${name}`, 'app');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    writeFileSync(join(top, path), content);
  }
  const archive = join(dir, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', join(dir, `src-${name}`), 'app']);
  return archive;
}

function installed(dir: string, files: Record<string, string>): string {
  const tree = join(dir, 'app');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), content);
  }
  return tree;
}

const host = new InstallHostAdapter(new ExecFileRunner());

describe('replacing a vendored tree with a release', () => {
  it('should_leave_nothing_of_the_old_release_that_the_new_one_dropped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kobox-tree-'));
    const tree = installed(dir, { 'lib/Kept.php': 'v1', 'lib/Removed.php': 'v1' });
    const archive = release(dir, 'v2', { 'lib/Kept.php': 'v2' });

    await host.replaceTree(tree, archive, 'inside-one-directory', []);

    expect(readFileSync(join(tree, 'lib/Kept.php'), 'utf8')).toBe('v2');
    expect(existsSync(join(tree, 'lib/Removed.php'))).toBe(false);
  });

  it('should_carry_over_what_it_was_told_to_keep_from_the_running_tree', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kobox-tree-'));
    const tree = installed(dir, {
      'config/config.php': 'secrets',
      'apps/user_saml/appinfo/info.xml': 'sso',
      'lib/Old.php': 'v1',
    });
    const archive = release(dir, 'v2', { 'config/config.sample.php': 'sample', 'lib/New.php': 'v2' });

    await host.replaceTree(tree, archive, 'inside-one-directory', ['config/config.php', 'apps/user_saml']);

    expect(readFileSync(join(tree, 'config/config.php'), 'utf8')).toBe('secrets');
    expect(readFileSync(join(tree, 'apps/user_saml/appinfo/info.xml'), 'utf8')).toBe('sso');
    expect(existsSync(join(tree, 'config/config.sample.php'))).toBe(true);
  });

  it('should_put_the_running_release_back_when_the_new_one_has_to_be_abandoned', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kobox-tree-'));
    const tree = installed(dir, { 'lib/App.php': 'v1' });
    const archive = release(dir, 'v2', { 'lib/App.php': 'v2' });
    await host.replaceTree(tree, archive, 'inside-one-directory', []);

    await host.restorePreviousTree(tree);

    expect(readFileSync(join(tree, 'lib/App.php'), 'utf8')).toBe('v1');
    expect(existsSync(`${tree}.previous`)).toBe(false);
  });
});
