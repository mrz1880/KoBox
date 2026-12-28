import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalPath } from '../../../../src/domain/sync/LocalPath.js';
import { RecyclingMode } from '../../../../src/domain/torrent/RecyclingMode.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { AuthorizedKeysAdapter } from '../../../../src/infrastructure/system/AuthorizedKeysAdapter.js';
import {
  ExecFileRunner,
  type CommandRequest,
  type CommandResult,
  type CommandRunner,
} from '../../../../src/infrastructure/system/CommandRunner.js';
import { ContentRecyclerAdapter } from '../../../../src/infrastructure/system/ContentRecyclerAdapter.js';
import { FsLocalFileFacts } from '../../../../src/infrastructure/system/FsLocalFileFacts.js';
import { FsMediaScanner } from '../../../../src/infrastructure/system/FsMediaScanner.js';
import { readRegularFile } from '../../../../src/infrastructure/system/regularFile.js';

const alice = Username.parse('alice');
const bob = Username.parse('bob');

// Runs the commands for real, all as the account of this test: what changes
// hands (chown) needs root, and is only recorded.
class OneAccountRunner implements CommandRunner {
  readonly lines: string[] = [];
  private readonly real = new ExecFileRunner();

  run(request: CommandRequest): Promise<CommandResult> {
    this.lines.push([request.command, ...request.args].join(' '));
    if (request.command === 'runuser') {
      const [command = '', ...args] = request.args.slice(3);
      return this.real.run({ ...request, command, args });
    }
    return request.args.includes('chown') || request.command === 'chown'
      ? Promise.resolve({ stdout: '', stderr: '', exitCode: 0 })
      : this.real.run(request);
  }
}

let homes: string;
let runner: OneAccountRunner;

beforeEach(() => {
  homes = realpathSync(mkdtempSync(join(tmpdir(), 'kobox-homes-')));
  runner = new OneAccountRunner();
  mkdirSync(join(homes, 'alice/rtorrent/complete'), { recursive: true });
  mkdirSync(join(homes, 'bob/rtorrent/complete/Some.Show'), { recursive: true });
  writeFileSync(join(homes, 'bob/rtorrent/complete/Some.Show/e01.mkv'), 'episode');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(homes, { recursive: true, force: true });
});

describe('ContentRecyclerAdapter', () => {
  const tree = (): string => join(homes, 'bob/rtorrent/complete/Some.Show');
  const directory = (): string => join(homes, 'alice/rtorrent/complete');
  const replicate = (from: string, mode: RecyclingMode): Promise<void> =>
    new ContentRecyclerAdapter(runner, homes).replicate(
      { username: bob, tree: from },
      { username: alice, directory: directory() },
      mode,
    );

  it('should_put_a_copy_of_its_own_where_the_member_expects_it', async () => {
    await replicate(tree(), RecyclingMode.copy);

    const copied = join(directory(), 'Some.Show/e01.mkv');
    expect(readFileSync(copied, 'utf8')).toBe('episode');
    expect(statSync(copied).ino).not.toBe(statSync(join(tree(), 'e01.mkv')).ino);
    expect(runner.lines.some((line) => line.startsWith('chown -Rh alice:alice '))).toBe(true);
    expect(runner.lines.some((line) => line.startsWith('runuser -u alice -- mv -n -- '))).toBe(true);
    expect(readdirSync(homes).sort()).toEqual(['alice', 'bob']);
  });

  // root reading a path the first member controls would hand the second
  // whatever a link swapped in at the right moment leads to
  it.each([
    ['copy', RecyclingMode.copy, '-a'],
    ['hard link', RecyclingMode.hardlink, '-al'],
  ])('should_read_the_first_members_files_as_that_member_for_a_%s', async (_name, mode, flags) => {
    await replicate(tree(), mode);

    const copies = runner.lines.filter((line) => /(^| )cp /.test(line));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(new RegExp(`^runuser -u bob -- cp ${flags} -- `));
    expect(readFileSync(join(directory(), 'Some.Show/e01.mkv'), 'utf8')).toBe('episode');
  });

  it('should_leave_nothing_beside_the_homes_when_the_member_cannot_receive_it', async () => {
    rmSync(directory(), { recursive: true });

    await expect(replicate(tree(), RecyclingMode.copy)).rejects.toThrow();

    expect(readdirSync(homes).sort()).toEqual(['alice', 'bob']);
  });
});

describe('AuthorizedKeysAdapter', () => {
  it('should_do_every_step_as_the_member', async () => {
    const calls: CommandRequest[] = [];
    const recording: CommandRunner = {
      run: (request) => {
        calls.push(request);
        return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 });
      },
    };

    await new AuthorizedKeysAdapter(recording).write(alice, 'ssh-ed25519 AAAA nas');

    const file = '/home/alice/.ssh/authorized_keys';
    expect(calls.map((call) => [call.command, ...call.args].join(' '))).toEqual([
      'runuser -u alice -- install -d -m 0700 /home/alice/.ssh',
      `runuser -u alice -- tee ${file}.kobox-tmp`,
      `runuser -u alice -- chmod 0600 ${file}.kobox-tmp`,
      `runuser -u alice -- mv -fT ${file}.kobox-tmp ${file}`,
    ]);
    expect(calls[1]?.stdin).toBe('ssh-ed25519 AAAA nas\n');
  });
});

describe('FsMediaScanner', () => {
  it('should_list_the_downloads_of_a_member_whose_folders_are_their_own', async () => {
    const found = await new FsMediaScanner(homes).scan(bob);

    expect(found.map((entry) => entry.path.value)).toEqual(['Some.Show/e01.mkv']);
  });
});

describe('FsLocalFileFacts', () => {
  it('should_not_take_a_link_for_a_file_to_carry_across', async () => {
    const link = join(homes, 'bob/link.mkv');
    symlinkSync(join(homes, 'bob/rtorrent/complete/Some.Show/e01.mkv'), link);

    expect(await new FsLocalFileFacts().exists(LocalPath.parse(link))).toBe(false);
  });
});

describe('ExecFileRunner', () => {
  it('should_start_a_command_that_changes_account_without_the_settings_of_the_worker', async () => {
    // a stand-in for runuser, which only root may run: it prints what it was given
    const bin = join(homes, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'runuser'), '#!/bin/sh\nenv\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
    vi.stubEnv('KOBOX_IBLOCKLIST_PIN', 'a-dummy-pin');

    const { stdout } = await new ExecFileRunner().run({
      command: 'runuser',
      args: ['-u', 'alice', '--', 'true'],
      env: { SSHPASS: 'given' },
    });

    expect(stdout).not.toContain('KOBOX_');
    expect(stdout).toContain('SSHPASS=given');
    expect(stdout).toContain(`PATH=${bin}`);
  });
});

describe('readRegularFile', () => {
  it('should_read_a_plain_file_with_its_owner', () => {
    const path = join(homes, 'plain');
    writeFileSync(path, 'text');

    expect(readRegularFile(path)).toEqual({ ownerUid: lstatSync(path).uid, content: 'text' });
  });

  it.each([
    ['a link', (path: string) => { symlinkSync(join(homes, 'bob/rtorrent/complete/Some.Show/e01.mkv'), path); }],
    ['a folder', (path: string) => { mkdirSync(path); }],
    ['a named pipe', (path: string) => { execFileSync('mkfifo', [path]); }],
    ['nothing', () => undefined],
  ])('should_find_no_file_in_%s', (_what, make) => {
    const path = join(homes, 'entry');
    make(path);

    expect(readRegularFile(path)).toBeUndefined();
  });

  it('should_not_load_a_file_larger_than_asked', () => {
    const path = join(homes, 'large');
    writeFileSync(path, 'x'.repeat(11));

    expect(readRegularFile(path, 10)).toBeUndefined();
    expect(existsSync(path)).toBe(true);
  });
});
