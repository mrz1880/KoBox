import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecyclingMode } from '../../../src/domain/torrent/RecyclingMode.js';
import { Username } from '../../../src/domain/user/Username.js';
import { ExecFileRunner } from '../../../src/infrastructure/system/CommandRunner.js';
import { ContentRecyclerAdapter } from '../../../src/infrastructure/system/ContentRecyclerAdapter.js';

const onDebianAsRoot = process.getuid?.() === 0 && existsSync('/etc/debian_version');
const giver = Username.parse('itgiver');
const taker = Username.parse('ittaker');

function sh(command: string, ...args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe' });
}

function removeAccounts(): void {
  for (const { value } of [giver, taker]) {
    try {
      sh('userdel', '-r', value);
    } catch {
      // not there
    }
  }
}

// Two real accounts whose homes are closed to each other, which only root can
// set up: the steps change hands for real here, unlike in the unit test.
describe.skipIf(!onDebianAsRoot)('ContentRecyclerAdapter between two accounts', () => {
  beforeAll(() => {
    removeAccounts();
    for (const { value } of [giver, taker]) {
      sh('useradd', '-m', value);
      sh('chmod', '0711', `/home/${value}`);
      sh('runuser', '-u', value, '--', 'mkdir', '-p', `/home/${value}/complete`);
      sh('chmod', '0700', `/home/${value}/complete`);
    }
  });

  afterAll(removeAccounts);

  function download(name: string): string {
    const tree = `/home/${giver.value}/complete/${name}`;
    mkdirSync(tree);
    writeFileSync(`${tree}/e01.mkv`, 'episode');
    sh('chown', '-R', `${giver.value}:${giver.value}`, tree);
    return tree;
  }

  const replicate = (tree: string, mode: RecyclingMode): Promise<void> =>
    new ContentRecyclerAdapter(new ExecFileRunner()).replicate(
      { username: giver, tree },
      { username: taker, directory: `/home/${taker.value}/complete` },
      mode,
    );

  const leftovers = (): string[] => readdirSync('/home').filter((name) => name.startsWith('.kobox-'));
  const uidOf = (username: Username): number => Number(sh('id', '-u', username.value));

  it('should_give_the_second_member_a_copy_that_is_theirs', async () => {
    await replicate(download('copied'), RecyclingMode.copy);

    expect(statSync(`/home/${taker.value}/complete/copied/e01.mkv`).uid).toBe(uidOf(taker));
    expect(leftovers()).toEqual([]);
  });

  it('should_share_the_file_and_give_only_the_folder_with_hard_links', async () => {
    const tree = download('linked');

    await replicate(tree, RecyclingMode.hardlink);

    const linked = `/home/${taker.value}/complete/linked`;
    expect(statSync(`${linked}/e01.mkv`).ino).toBe(statSync(`${tree}/e01.mkv`).ino);
    expect(statSync(linked).uid).toBe(uidOf(taker));
    expect(leftovers()).toEqual([]);
  });

  it('should_not_read_for_the_first_member_what_they_cannot_read_themselves', async () => {
    symlinkSync('/root', `/home/${giver.value}/complete/way-out`);

    await expect(
      replicate(`/home/${giver.value}/complete/way-out/.profile`, RecyclingMode.copy),
    ).rejects.toThrow(/Permission denied/);

    expect(existsSync(`/home/${taker.value}/complete/.profile`)).toBe(false);
    expect(leftovers()).toEqual([]);
  });
});
