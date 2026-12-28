import { spawnSync } from 'node:child_process';
import {
  chownSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  KOBOX_SFTP_GROUP,
  renderMemberSession,
  renderSshdDropin,
} from '../../src/domain/installation/rendering.js';

// What a member's account opens over SSH, against a real sshd on a port of its
// own, with the very files the installer lays down.
const onDebianAsRoot = process.platform === 'linux' && process.getuid?.() === 0;
const MEMBER = 'e2esshmember';
const HOME = `/home/${MEMBER}`;
const PORT = '2223';
const RSYNC_SOME_FILES_MISSING = 23;

let dir: string;

function run(command: string, args: readonly string[]) {
  const { status, stdout, stderr } = spawnSync(command, args, { encoding: 'utf8', timeout: 60_000 });
  return { status, stdout, stderr };
}

function must(command: string, args: readonly string[]): string {
  const result = run(command, args);
  if (result.status !== 0) {
    throw new Error(`${command}: ${result.stderr}`);
  }
  return result.stdout;
}

const sshOptions = () => [
  '-i', join(dir, 'member'),
  '-o', 'StrictHostKeyChecking=no',
  '-o', 'UserKnownHostsFile=/dev/null',
  '-o', 'LogLevel=ERROR',
  '-o', 'BatchMode=yes',
];
const ssh = (...command: readonly string[]) =>
  run('ssh', [...sshOptions(), '-p', PORT, `${MEMBER}@127.0.0.1`, ...command]);
const rsync = (...args: readonly string[]) =>
  run('rsync', ['-e', `ssh ${sshOptions().join(' ')} -p ${PORT}`, ...args]);

function memberFile(path: string, content: string): void {
  writeFileSync(join(HOME, path), content);
  must('chown', [`${MEMBER}:${MEMBER}`, join(HOME, path)]);
}

describe.skipIf(!onDebianAsRoot)('E2E: what a member may do over SSH', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'kobox-member-ssh-'));
    // the installer brings it (SshdInstaller); the image does not have it
    must('sh', ['-c', 'apt-get update -qq && apt-get install -y -qq rsync']);
    must('groupadd', ['-f', KOBOX_SFTP_GROUP]);
    run('userdel', ['-r', MEMBER]);
    must('useradd', ['-m', '-s', '/bin/bash', '-G', KOBOX_SFTP_GROUP, MEMBER]);
    const session = renderMemberSession();
    mkdirSync(dirname(session.path), { recursive: true });
    writeFileSync(session.path, session.content, { mode: 0o755 });
    for (const key of ['host', 'member']) {
      must('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, key)]);
    }
    mkdirSync(join(HOME, '.ssh'), { mode: 0o700 });
    mkdirSync(join(HOME, 'complete'));
    const uid = Number(must('id', ['-u', MEMBER]));
    const gid = Number(must('id', ['-g', MEMBER]));
    for (const folder of ['.ssh', 'complete']) {
      chownSync(join(HOME, folder), uid, gid);
    }
    memberFile('.ssh/authorized_keys', readFileSync(join(dir, 'member.pub'), 'utf8'));
    memberFile('complete/film.mkv', 'the film');
    writeFileSync(
      join(dir, 'sshd_config'),
      [
        `HostKey ${join(dir, 'host')}`,
        'ListenAddress 127.0.0.1',
        `PidFile ${join(dir, 'sshd.pid')}`,
        'UsePAM yes',
        'Subsystem sftp /usr/lib/openssh/sftp-server',
        renderSshdDropin(Number(PORT)).content,
      ].join('\n'),
    );
    must('/usr/sbin/sshd', ['-f', join(dir, 'sshd_config')]);
  }, 120_000);

  afterAll(() => {
    const pidFile = join(dir, 'sshd.pid');
    if (existsSync(pidFile)) {
      run('kill', [readFileSync(pidFile, 'utf8').trim()]);
    }
    run('userdel', ['-r', MEMBER]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('should_transfer_files_over_sftp', () => {
    writeFileSync(join(dir, 'batch'), `get complete/film.mkv ${join(dir, 'by-sftp')}\n`);

    const { status, stderr } = run('sftp', [
      ...sshOptions(), '-P', PORT, '-b', join(dir, 'batch'), `${MEMBER}@127.0.0.1`,
    ]);

    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(readFileSync(join(dir, 'by-sftp'), 'utf8')).toBe('the film');
  });

  // both ways a NAS names the folder
  it.each(['complete/', `${HOME}/complete/`])('should_sync_%s_over_rsync', (source) => {
    const target = join(dir, 'by-rsync', source.replaceAll('/', '_'));
    mkdirSync(target, { recursive: true });

    const { status, stderr } = rsync('-rtz', '--delete', `${MEMBER}@127.0.0.1:${source}`, `${target}/`);

    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(readFileSync(join(target, 'film.mkv'), 'utf8')).toBe('the film');
  });

  // QNAP's backup asks to follow links (-L) when it lists and when it copies:
  // it gets the files, and no link leads it anywhere
  it('should_serve_a_nas_that_asks_to_follow_links_without_following_any', () => {
    must('runuser', ['-u', MEMBER, '--', 'ln', '-s', '/etc/hostname', join(HOME, 'complete/way-out')]);
    const from = `${MEMBER}@127.0.0.1:${HOME}/complete/`;
    const target = join(dir, 'nas');

    const listed = rsync('-dL', '--list-only', from);
    const copied = rsync('-rtL', '--delete', '--partial', '--timeout=600', from, `${target}/`);

    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toContain('film.mkv');
    expect(copied.status, copied.stderr).toBe(0);
    expect(readFileSync(join(target, 'film.mkv'), 'utf8')).toBe('the film');
    expect(existsSync(join(target, 'way-out'))).toBe(false);
  });

  // it asks for a file no server has, to know whether it talks to another QNAP:
  // told "no such file" it goes on, cut off it gives the sync up
  it('should_tell_a_qnap_the_file_it_asks_about_is_not_there', () => {
    const { status, stderr } = rsync('-d', `${MEMBER}@127.0.0.1:#..QNAP.Query.OS`, join(dir, 'os'));

    expect(stderr).toContain('No such file or directory');
    expect(status).toBe(RSYNC_SOME_FILES_MISSING);
  });

  // what a backup job sends, on the names a download really has
  it('should_copy_a_folder_with_the_options_of_a_backup_job', () => {
    const name = "Live [2026] - l'été & co (part 1)";
    must('runuser', ['-u', MEMBER, '--', 'mkdir', '-p', join(HOME, 'complete', name)]);
    memberFile(`complete/${name}/a b.mkv`, 'the concert');
    const target = join(dir, 'job');
    mkdirSync(target);

    const { status, stderr } = rsync(
      '-rltDvuSHL', '--partial', '--inplace', '--timeout=600', '--bwlimit=100000', '--delete-after',
      '--exclude=.@__thumb', '--stats', '--ignore-existing',
      `${MEMBER}@127.0.0.1:${HOME}/complete/${name}`, `${target}/`,
    );

    expect(status, stderr).toBe(0);
    expect(readFileSync(join(target, name, 'a b.mkv'), 'utf8')).toBe('the concert');
  });

  it('should_take_files_in_over_rsync', () => {
    writeFileSync(join(dir, 'new.torrent'), 'metainfo');

    expect(rsync('-t', join(dir, 'new.torrent'), `${MEMBER}@127.0.0.1:complete/`).status).toBe(0);

    expect(readFileSync(join(HOME, 'complete/new.torrent'), 'utf8')).toBe('metainfo');
  });

  it.each(['/etc/hostname', '../../etc/hostname', `${HOME}/../../etc/hostname`])(
    'should_never_let_rsync_read_%s',
    (path) => {
      const target = join(dir, 'stolen');

      const { status } = rsync('-t', `${MEMBER}@127.0.0.1:${path}`, target);

      // rsync ran and was refused, it did not fail to start
      expect(status).toBeGreaterThan(0);
      expect(existsSync(target)).toBe(false);
    },
  );

  it.each([
    [[]],
    [['id']],
    [['rsync --server --sender . . ; id']],
    [['rsync --server --daemon .']],
    [['internal-sftp; id']],
  ])('should_open_no_shell_for_%j', (command) => {
    const { status, stdout } = ssh(...command);

    expect(status).toBe(1);
    expect(stdout).not.toContain('uid=');
  });

  it('should_run_nothing_a_member_left_in_their_home', () => {
    const python = must('python3', ['-c', 'import site; print(site.getusersitepackages())'])
      .trim()
      .replace('/root', HOME);
    must('runuser', ['-u', MEMBER, '--', 'mkdir', '-p', python]);
    memberFile('.bashrc', 'touch ~/ran-bashrc\n');
    memberFile('.ssh/rc', 'touch ~/ran-rc\n');
    writeFileSync(join(python, 'usercustomize.py'), `open("${HOME}/ran-python", "w")\n`);

    ssh('id');
    expect(rsync('-r', `${MEMBER}@127.0.0.1:complete/`, join(dir, 'after')).status).toBe(0);

    for (const trace of ['ran-bashrc', 'ran-rc', 'ran-python']) {
      expect(existsSync(join(HOME, trace)), trace).toBe(false);
    }
  });
});
