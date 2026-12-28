import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InfoHash } from '../../../../src/domain/torrent/InfoHash.js';
import type { RenderedFile } from '../../../../src/domain/torrent/ports.js';
import { WatchDir } from '../../../../src/domain/torrent/WatchDir.js';
import { Label } from '../../../../src/domain/torrent/Label.js';
import { ScgiPort } from '../../../../src/domain/user/Port.js';
import { Username } from '../../../../src/domain/user/Username.js';
import type {
  CommandRequest,
  CommandResult,
  CommandRunner,
} from '../../../../src/infrastructure/system/CommandRunner.js';
import { RtorrentConfigAdapter } from '../../../../src/infrastructure/system/RtorrentConfigAdapter.js';
import { ScgiRtorrentControlAdapter, RtorrentFaultError } from '../../../../src/infrastructure/system/ScgiRtorrentControlAdapter.js';
import { SystemdServiceControlAdapter } from '../../../../src/infrastructure/system/SystemdServiceControlAdapter.js';
import { UserScriptRunnerAdapter } from '../../../../src/infrastructure/system/UserScriptRunnerAdapter.js';
import { WatchDirAdapter } from '../../../../src/infrastructure/system/WatchDirAdapter.js';

class RecordingRunner implements CommandRunner {
  readonly calls: CommandRequest[] = [];
  private readonly results = new Map<string, CommandResult>();

  onCommand(command: string, result: Partial<CommandResult>): void {
    this.results.set(command, { stdout: '', stderr: '', exitCode: 0, ...result });
  }

  run(request: CommandRequest): Promise<CommandResult> {
    this.calls.push(request);
    return Promise.resolve(
      this.results.get(request.command) ?? { stdout: '', stderr: '', exitCode: 0 },
    );
  }

  lines(): string[] {
    return this.calls.map((c) => [c.command, ...c.args].join(' '));
  }
}

const alice = Username.parse('alice');

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'kobox-adapters-'));
}

describe('RtorrentConfigAdapter', () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function file(path: string, content: string): RenderedFile {
    return { path, content, mode: '0640', owner: 'root', group: 'alice' };
  }

  it('should_write_new_files_and_report_them_changed', async () => {
    const runner = new RecordingRunner();
    const adapter = new RtorrentConfigAdapter(runner);
    const target = join(dir, 'sub', '.rtorrent.rc');

    const changed = await adapter.apply([file(target, 'content-v1\n')]);

    expect(changed).toEqual([target]);
    expect(readFileSync(target, 'utf8')).toBe('content-v1\n');
    expect(statSync(target).mode & 0o777).toBe(0o640);
    // under its temporary name, which nobody could prepare
    expect(runner.lines().at(-1)).toMatch(/^chown -h root:alice \S+\/sub\/\.\.rtorrent\.rc\.[0-9a-f]{16}\.kobox-tmp$/);
    expect(readdirSync(join(dir, 'sub'))).toEqual(['.rtorrent.rc']);
  });

  it('should_never_expose_a_secret_file_with_a_looser_mode_than_rendered', async () => {
    // review #4: sasl_passwd rides this adapter — the file must be BORN with
    // its final mode, not written 0644 and tightened after the rename
    const modeAtChownTime: number[] = [];
    const statingRunner: CommandRunner = {
      run: (request) => {
        if (request.command === 'chown') {
          modeAtChownTime.push(statSync(request.args[2] ?? '').mode & 0o777);
        }
        return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 });
      },
    };
    const adapter = new RtorrentConfigAdapter(statingRunner);
    const target = join(dir, 'sasl_passwd');

    await adapter.apply([
      { path: target, content: 'secret\n', mode: '0600', owner: 'root', group: 'root' },
    ]);

    expect(modeAtChownTime).toEqual([0o600]);
  });

  it('should_refuse_a_folder_that_is_a_link_somebody_else_than_root_made', async () => {
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(dir, 'config.d'));

    await expect(
      new RtorrentConfigAdapter(new RecordingRunner()).apply([
        file(join(dir, 'config.d', '80-blocklist.rc'), 'managed\n'),
      ]),
    ).rejects.toThrow(/does not belong to root/);

    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('should_leave_nothing_behind_when_the_owner_cannot_be_set', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('chown', { exitCode: 1, stderr: 'invalid group' });

    await expect(
      new RtorrentConfigAdapter(runner).apply([file(join(dir, '.rtorrent.rc'), 'v1\n')]),
    ).rejects.toThrow('invalid group');

    expect(readdirSync(dir)).toEqual([]);
  });

  it('should_be_idempotent_when_content_is_identical', async () => {
    const runner = new RecordingRunner();
    const adapter = new RtorrentConfigAdapter(runner);
    const target = join(dir, '.rtorrent.rc');
    await adapter.apply([file(target, 'same\n')]);
    runner.calls.length = 0;

    const changed = await adapter.apply([file(target, 'same\n')]);

    expect(changed).toEqual([]);
    expect(runner.calls).toEqual([]); // no chown/chmod churn either
  });

  it('should_rewrite_only_files_whose_content_differs', async () => {
    const runner = new RecordingRunner();
    const adapter = new RtorrentConfigAdapter(runner);
    const stable = join(dir, 'stable.rc');
    const drifted = join(dir, 'drifted.rc');
    await adapter.apply([file(stable, 'stable\n'), file(drifted, 'v1\n')]);

    const changed = await adapter.apply([file(stable, 'stable\n'), file(drifted, 'v2\n')]);

    expect(changed).toEqual([drifted]);
    expect(readFileSync(drifted, 'utf8')).toBe('v2\n');
  });

  it('should_never_touch_files_it_was_not_given', async () => {
    const runner = new RecordingRunner();
    const adapter = new RtorrentConfigAdapter(runner);
    const userDropIn = join(dir, '99-user.rc');
    writeFileSync(userDropIn, 'my precious tweaks\n');

    await adapter.apply([file(join(dir, '80-watch.rc'), 'managed\n')]);

    expect(readFileSync(userDropIn, 'utf8')).toBe('my precious tweaks\n');
  });
});

describe('WatchDirAdapter', () => {
  it('should_give_the_tree_to_the_member_group_alone', async () => {
    // The shared kobox-users group let any member write into another member's
    // watch folder and list their downloads. The member's own group, with the
    // web server added to it, keeps other members out and lets nginx,
    // ruTorrent and Nextcloud in.
    const runner = new RecordingRunner();
    const adapter = new WatchDirAdapter(runner);

    await adapter.ensureLayout(alice, [WatchDir.root(), WatchDir.labeled(Label.parse('films'))]);

    const lines = runner.lines();
    for (const path of ['rtorrent', 'rtorrent/complete/films', 'rtorrent/torrents/films']) {
      expect(lines).toContain(`runuser -u alice -- install -d -m 0750 /home/alice/${path}`);
    }
    // what only rtorrent reads stays out of the web server's reach
    for (const path of ['rtorrent/config.d', 'logs']) {
      expect(lines).toContain(`runuser -u alice -- install -d -m 0700 /home/alice/${path}`);
    }
    // setgid: a file the web server drops keeps the member's group
    expect(lines).toContain('runuser -u alice -- install -d -m 2770 /home/alice/rtorrent/watch/films');
    expect(lines.join('\n')).not.toContain('kobox-users');
  });

  it('should_remove_an_empty_folder_from_all_three_trees', async () => {
    const runner = new RecordingRunner();

    const removed = await new WatchDirAdapter(runner).removeIfEmpty(
      alice,
      WatchDir.labeled(Label.parse('Divers')),
    );

    expect(removed).toBe(true);
    const lines = runner.lines();
    for (const tree of ['watch', 'complete', 'torrents']) {
      expect(lines).toContain(`runuser -u alice -- rmdir /home/alice/rtorrent/${tree}/Divers`);
    }
  });

  it('should_leave_a_folder_that_holds_anything_untouched', async () => {
    // a download in it is seeding from that path: removing it is not ours to do
    const runner = new RecordingRunner();
    runner.onCommand('runuser', { stdout: '/home/alice/rtorrent/complete/Divers/Some.Film.mkv\n' });

    const removed = await new WatchDirAdapter(runner).removeIfEmpty(
      alice,
      WatchDir.labeled(Label.parse('Divers')),
    );

    expect(removed).toBe(false);
    expect(runner.lines().filter((line) => line.includes('rmdir'))).toEqual([]);
  });

  // made by root before the layout ran as the member: they cannot change its
  // mode, and a member whose rTorrent works must not fail to render over it
  it('should_keep_a_folder_the_member_can_enter_but_not_change', async () => {
    const calls: string[] = [];
    const runner: CommandRunner = {
      run: ({ command, args }) => {
        calls.push([command, ...args].join(' '));
        return Promise.resolve({ stdout: '', stderr: '', exitCode: args.includes('install') ? 1 : 0 });
      },
    };

    await new WatchDirAdapter(runner).ensureLayout(alice, []);

    expect(calls).toContain('runuser -u alice -- test -d /home/alice/logs -a -x /home/alice/logs');
  });

  it('should_fail_when_the_member_cannot_have_the_folder_at_all', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('runuser', { exitCode: 1, stderr: 'Permission denied' });

    await expect(new WatchDirAdapter(runner).ensureLayout(alice, [])).rejects.toThrow('Permission denied');
  });

  it('should_let_the_web_server_into_a_new_member_group_and_reload_it', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('id', { stdout: 'www-data bob\n' });

    await new WatchDirAdapter(runner).ensureLayout(alice, [WatchDir.root()]);

    const lines = runner.lines();
    expect(lines).toContain('usermod -aG alice www-data');
    // a running process keeps the groups it started with
    expect(lines).toContain('systemctl try-reload-or-restart nginx');
    expect(lines).toContain('systemctl try-reload-or-restart php8.4-fpm');
  });

  it('should_not_fail_where_the_web_services_are_not_installed', async () => {
    // a box without Nextcloud's PHP, or a test container without nginx:
    // systemctl answers 5 (no such unit), and there is nothing to reload
    const runner = new RecordingRunner();
    runner.onCommand('systemctl', { exitCode: 5, stderr: 'Unit nginx.service not found.' });

    await expect(
      new WatchDirAdapter(runner).ensureLayout(alice, [WatchDir.root()]),
    ).resolves.toBeUndefined();
  });

  it('should_leave_the_web_server_alone_when_it_is_already_in_the_group', async () => {
    const runner = new RecordingRunner();
    runner.onCommand('id', { stdout: 'www-data alice bob\n' });

    await new WatchDirAdapter(runner).ensureLayout(alice, [WatchDir.root()]);

    expect(runner.lines().filter((line) => /^(usermod|systemctl)/.test(line))).toEqual([]);
  });
});

describe('SystemdServiceControlAdapter unit provisioning', () => {
  let etc: string;
  beforeEach(() => {
    etc = tempDir();
  });
  afterEach(() => {
    rmSync(etc, { recursive: true, force: true });
  });

  it('should_install_the_unit_then_daemon_reload_and_enable', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemdServiceControlAdapter(runner, etc);

    const changed = await adapter.installUserService(alice, '[Unit]\nv1\n');

    expect(changed).toBe(true);
    expect(readFileSync(join(etc, 'rtorrent-alice.service'), 'utf8')).toBe('[Unit]\nv1\n');
    expect(runner.lines()).toEqual([
      'systemctl daemon-reload',
      'systemctl enable rtorrent-alice',
    ]);
  });

  it('should_skip_daemon_reload_when_the_unit_is_unchanged', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemdServiceControlAdapter(runner, etc);
    await adapter.installUserService(alice, '[Unit]\nv1\n');
    runner.calls.length = 0;

    const changed = await adapter.installUserService(alice, '[Unit]\nv1\n');

    expect(changed).toBe(false);
    expect(runner.calls).toEqual([]);
  });

  it('should_remove_the_unit_disabling_it_first_and_tolerate_absence', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemdServiceControlAdapter(runner, etc);
    await adapter.installUserService(alice, '[Unit]\nv1\n');
    runner.calls.length = 0;

    await adapter.removeUserService(alice);
    expect(existsSync(join(etc, 'rtorrent-alice.service'))).toBe(false);
    expect(runner.lines()).toEqual([
      'systemctl disable --now rtorrent-alice',
      'systemctl daemon-reload',
    ]);

    await adapter.removeUserService(alice); // already gone: still converges
  });

  it('should_restart_via_systemctl', async () => {
    const runner = new RecordingRunner();
    const adapter = new SystemdServiceControlAdapter(runner, etc);

    await adapter.restartUserService(alice);

    expect(runner.lines()).toEqual(['systemctl restart rtorrent-alice']);
  });
});

describe('UserScriptRunnerAdapter', () => {
  let home: string;
  beforeEach(() => {
    home = tempDir();
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const args = {
    basePath: '/home/alice/rtorrent/complete/x',
    directory: '/home/alice/rtorrent/complete',
    label: 'films',
    name: 'x',
  };

  it('should_run_each_user_script_as_the_user_via_runuser', async () => {
    const scripts = join(home, 'scripts');
    mkdirSync(scripts);
    writeFileSync(join(scripts, 'synchro.sh'), '#!/bin/sh\n');
    writeFileSync(join(scripts, 'notes.txt'), 'not a script');
    const runner = new RecordingRunner();
    const adapter = new UserScriptRunnerAdapter(runner, () => home);

    await adapter.runFinishedScripts(alice, args, () => Promise.resolve(true));

    expect(runner.lines()).toEqual([
      `runuser -u alice -- ${join(scripts, 'synchro.sh')} ${args.basePath} ${args.directory} ${args.label} ${args.name}`,
    ]);
  });

  it('should_be_a_silent_noop_without_a_scripts_directory', async () => {
    const runner = new RecordingRunner();
    const adapter = new UserScriptRunnerAdapter(runner, () => home);

    await adapter.runFinishedScripts(alice, args, () => Promise.resolve(true));

    expect(runner.calls).toEqual([]);
  });

  it('should_swallow_script_failures_instead_of_failing_the_event', async () => {
    const scripts = join(home, 'scripts');
    mkdirSync(scripts);
    writeFileSync(join(scripts, 'broken.sh'), '#!/bin/sh\nexit 1\n');
    const runner = new RecordingRunner();
    runner.onCommand('runuser', { exitCode: 1, stderr: 'boom' });
    const adapter = new UserScriptRunnerAdapter(runner, () => home);

    await expect(adapter.runFinishedScripts(alice, args, () => Promise.resolve(true))).resolves.toBeUndefined();
  });
});

describe('ScgiRtorrentControlAdapter', () => {
  let server: Server;
  let port: number;
  const received: string[] = [];
  let reply = '';

  beforeEach(async () => {
    received.length = 0;
    reply =
      'Status: 200 OK\r\nContent-Type: text/xml\r\n\r\n' +
      '<?xml version="1.0"?><methodResponse><params><param><value><i8>0</i8></value></param></params></methodResponse>';
    server = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on('data', (chunk) => {
        chunks.push(chunk);
        const data = Buffer.concat(chunks).toString('utf8');
        if (data.includes('</methodCall>')) {
          received.push(data);
          socket.end(reply);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    port = typeof address === 'object' && address ? address.port : 0;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('should_send_d_stop_then_d_close_as_scgi_xmlrpc', async () => {
    const adapter = new ScgiRtorrentControlAdapter();
    const hash = InfoHash.parse('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0');

    await adapter.stopAndClose(ScgiPort.parse(port), hash);

    expect(received).toHaveLength(2);
    expect(received[0]).toContain('<methodName>d.stop</methodName>');
    expect(received[0]).toContain(hash.value);
    expect(received[0]).toContain('CONTENT_LENGTH');
    expect(received[0]).toContain('SCGI\u00001\u0000');
    expect(received[1]).toContain('<methodName>d.close</methodName>');
  });

  it('should_send_d_start_as_scgi_xmlrpc', async () => {
    const adapter = new ScgiRtorrentControlAdapter();
    const hash = InfoHash.parse('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0');

    await adapter.start(ScgiPort.parse(port), hash);

    expect(received).toHaveLength(1);
    expect(received[0]).toContain('<methodName>d.start</methodName>');
    expect(received[0]).toContain(hash.value);
  });

  it('should_throw_on_an_xmlrpc_fault', async () => {
    reply =
      'Status: 200 OK\r\nContent-Type: text/xml\r\n\r\n' +
      '<?xml version="1.0"?><methodResponse><fault><value><struct/></value></fault></methodResponse>';
    const adapter = new ScgiRtorrentControlAdapter();
    const hash = InfoHash.parse('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0');

    await expect(adapter.stopAndClose(ScgiPort.parse(port), hash)).rejects.toThrow(
      RtorrentFaultError,
    );
  });

  it('should_send_d_erase_with_the_hash', async () => {
    const adapter = new ScgiRtorrentControlAdapter();
    const hash = InfoHash.parse('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0');

    await adapter.erase(ScgiPort.parse(port), hash);

    expect(received).toHaveLength(1);
    expect(received[0]).toContain('<methodName>d.erase</methodName>');
    expect(received[0]).toContain(`<string>${hash.value}</string>`);
  });

  it('should_restart_a_download_with_d_stop_then_d_start', async () => {
    const adapter = new ScgiRtorrentControlAdapter();
    const hash = InfoHash.parse('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0');

    await adapter.restart(ScgiPort.parse(port), hash);

    expect(received.map((call) => /<methodName>([^<]+)</.exec(call)?.[1])).toEqual([
      'd.stop',
      'd.start',
    ]);
    expect(received[1]).toContain(`<string>${hash.value}</string>`);
  });

  // d.hashing is not 0 while a download sits in the hash queue, the one being
  // checked included
  it('should_read_which_downloads_wait_in_the_hash_queue_and_which_is_checked', async () => {
    const value = (inner: string): string => `<value>${inner}</value>`;
    const row = (hash: string, hashing: number, checking: number): string =>
      value(
        `<array><data>${value(`<string>${hash}</string>`)}${value(`<i8>${String(hashing)}</i8>`)}${value(`<i8>${String(checking)}</i8>`)}</data></array>`,
      );
    reply =
      'Status: 200 OK\r\nContent-Type: text/xml\r\n\r\n' +
      '<?xml version="1.0"?><methodResponse><params><param>' +
      value(`<array><data>${row('A'.repeat(40), 1, 1)}${row('B'.repeat(40), 1, 0)}${row('C'.repeat(40), 0, 0)}${row('not-a-hash', 1, 0)}</data></array>`) +
      '</param></params></methodResponse>';
    const adapter = new ScgiRtorrentControlAdapter();

    const entries = await adapter.read(ScgiPort.parse(port));

    expect(received[0]).toContain('<string>main</string>');
    expect(received[0]).toContain('<string>d.hashing=</string>');
    expect(entries).toEqual([
      { infoHash: InfoHash.parse('A'.repeat(40)), inQueue: true, checking: true },
      { infoHash: InfoHash.parse('B'.repeat(40)), inQueue: true, checking: false },
      { infoHash: InfoHash.parse('C'.repeat(40)), inQueue: false, checking: false },
    ]);
  });

  it('should_read_whether_each_download_runs_and_whether_its_data_is_complete', async () => {
    const value = (inner: string): string => `<value>${inner}</value>`;
    const row = (hash: string, state: number, complete: number): string =>
      value(
        `<array><data>${value(`<string>${hash}</string>`)}${value(`<i8>${String(state)}</i8>`)}${value(`<i8>${String(complete)}</i8>`)}</data></array>`,
      );
    reply =
      'Status: 200 OK\r\nContent-Type: text/xml\r\n\r\n' +
      '<?xml version="1.0"?><methodResponse><params><param>' +
      value(`<array><data>${row('A'.repeat(40), 1, 0)}${row('B'.repeat(40), 1, 1)}${row('C'.repeat(40), 0, 0)}${row('not-a-hash', 1, 0)}</data></array>`) +
      '</param></params></methodResponse>';
    const adapter = new ScgiRtorrentControlAdapter();

    const downloads = await adapter.listDownloads(ScgiPort.parse(port));

    expect(received[0]).toContain('<string>main</string>');
    expect(received[0]).toContain('<string>d.state=</string>');
    expect(received[0]).toContain('<string>d.complete=</string>');
    expect(downloads).toEqual([
      { infoHash: InfoHash.parse('A'.repeat(40)), started: true, complete: false },
      { infoHash: InfoHash.parse('B'.repeat(40)), started: true, complete: true },
      { infoHash: InfoHash.parse('C'.repeat(40)), started: false, complete: false },
    ]);
  });

  // a pause or a resume lost to a crash before rTorrent's next session save
  // would come back the other way at its restart
  it.each([
    ['pause', 'd.stop'],
    ['resume', 'd.start'],
  ] as const)('should_%s_a_download_and_save_its_session_at_once', async (action, method) => {
    const adapter = new ScgiRtorrentControlAdapter();
    const hash = InfoHash.parse('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0');

    await adapter[action](ScgiPort.parse(port), hash);

    expect(received.map((call) => /<methodName>([^<]+)</.exec(call)?.[1])).toEqual([
      method,
      'd.save_full_session',
    ]);
    expect(received[1]).toContain(`<string>${hash.value}</string>`);
  });

  describe('listFinished', () => {
    const firstHash = 'A1B2C3D4E5F6A7B8C9D0A1B2C3D4E5F6A7B8C9D0';
    const secondHash = 'B1B2C3D4E5F6A7B8C9D0A1B2C3D4E5F6A7B8C9D0';

    function str(text: string): string {
      return `<value><string>${text}</string></value>`;
    }

    function i8(value: number): string {
      return `<value><i8>${String(value)}</i8></value>`;
    }

    function rowsReply(rows: readonly string[][]): string {
      const encoded = rows
        .map((row) => `<value><array><data>${row.join('')}</data></array></value>`)
        .join('');
      return (
        'Status: 200 OK\r\nContent-Type: text/xml\r\n\r\n' +
        '<?xml version="1.0" encoding="UTF-8"?><methodResponse><params><param>' +
        `<value><array><data>${encoded}</data></array></value>` +
        '</param></params></methodResponse>'
      );
    }

    it('should_read_each_complete_torrent_with_its_ratio_size_and_finish_date', async () => {
      reply = rowsReply([
        [
          str(firstHash),
          str('Some &amp; Film'),
          i8(1_500_000_000),
          i8(2450),
          i8(1_761_955_200),
          str('/home/alice/rtorrent/complete/films/Some &amp; Film'),
          i8(1_761_000_000),
        ],
        [
          str(secondHash),
          str('Album'),
          '<value><i4>2048</i4></value>',
          '<value><int>500</int></value>',
          i8(1_761_868_800),
          str('/home/alice/rtorrent/complete/Album'),
          i8(1_761_000_000),
        ],
      ]);
      const adapter = new ScgiRtorrentControlAdapter();

      const torrents = await adapter.listFinished(ScgiPort.parse(port));

      expect(received[0]).toContain('<methodName>d.multicall2</methodName>');
      expect(received[0]).toContain('<string>complete</string>');
      expect(torrents).toHaveLength(2);
      const [first, second] = torrents;
      expect(first?.infoHash.value).toBe(firstHash);
      expect(first?.name).toBe('Some & Film');
      expect(first?.size.toBytes()).toBe(1_500_000_000);
      expect(first?.ratio).toBe(2.45);
      expect(first?.finishedAt).toBe('2025-11-01T00:00:00.000Z');
      expect(first?.path).toBe('/home/alice/rtorrent/complete/films/Some & Film');
      expect(second?.infoHash.value).toBe(secondHash);
      expect(second?.size.toBytes()).toBe(2048);
      expect(second?.ratio).toBe(0.5);
      expect(second?.finishedAt).toBe('2025-10-31T00:00:00.000Z');
    });

    it('should_skip_a_row_it_cannot_read_and_keep_the_others', async () => {
      // one odd torrent must not blind the whole snapshot
      reply = rowsReply([
        [str('not-a-hash'), str('Odd'), i8(10), i8(0), i8(0), str('/home/alice/odd'), i8(1_761_000_000)],
        [str(secondHash), str('Album'), i8(2048), i8(500), i8(1_761_868_800), str('/a'), i8(1_761_000_000)],
      ]);
      const warnings: unknown[] = [];
      const adapter = new ScgiRtorrentControlAdapter({
        logger: { warn: (context: unknown) => warnings.push(context) },
      });

      const torrents = await adapter.listFinished(ScgiPort.parse(port));

      expect(torrents.map((torrent) => torrent.infoHash.value)).toEqual([secondHash]);
      expect(warnings).toHaveLength(1);
    });

    it('should_skip_a_row_missing_a_field_or_with_a_field_of_the_wrong_type', async () => {
      reply = rowsReply([
        [str(firstHash), str('No path'), i8(10), i8(0), i8(0)],
        [str(firstHash), str('Size as text'), str('10'), i8(0), i8(0), str('/a'), i8(1_761_000_000)],
        [str(firstHash), str('Negative'), i8(-1), i8(0), i8(0), str('/a'), i8(1_761_000_000)],
        [str(secondHash), str('Album'), i8(2048), i8(500), i8(1_761_868_800), str('/a'), i8(1_761_000_000)],
      ]);
      const adapter = new ScgiRtorrentControlAdapter();

      const torrents = await adapter.listFinished(ScgiPort.parse(port));

      expect(torrents.map((torrent) => torrent.name)).toEqual(['Album']);
    });

    // the folder (rtorrent custom1) picks the seed rule a member set for it; a
    // folder name KoBox would not accept is no reason to hide the torrent
    it('should_read_the_folder_of_each_torrent_and_keep_one_with_an_odd_folder', async () => {
      const row = (hash: string, folder: string): string[] => [
        str(hash), str('Film'), i8(10), i8(0), i8(1_761_868_800), str('/a'), i8(1_761_868_800), str(folder),
      ];
      reply = rowsReply([row(firstHash, 'films'), row(secondHash, 'Mes films'), row(firstHash.replace('A1', 'C1'), '')]);
      const adapter = new ScgiRtorrentControlAdapter();

      const torrents = await adapter.listFinished(ScgiPort.parse(port));

      expect(received[0]).toContain('<string>d.custom1=</string>');
      expect(torrents.map((torrent) => torrent.label?.value)).toEqual(['films', undefined, undefined]);
    });

    it('should_date_a_torrent_added_already_complete_from_when_it_was_loaded', async () => {
      // a download added with its data already there (recycled, hash-checked)
      // never finishes in rtorrent's eyes and reports 0: it has been seeding
      // since it was loaded
      reply = rowsReply([
        [str(firstHash), str('Seeded'), i8(10), i8(0), i8(0), str('/a'), i8(1_761_868_800)],
      ]);
      const adapter = new ScgiRtorrentControlAdapter();

      const [torrent] = await adapter.listFinished(ScgiPort.parse(port));

      expect(torrent?.finishedAt).toBe('2025-10-31T00:00:00.000Z');
    });

    it('should_reject_when_rtorrent_answers_a_fault', async () => {
      reply =
        'Status: 200 OK\r\nContent-Type: text/xml\r\n\r\n' +
        '<?xml version="1.0"?><methodResponse><fault><value><struct/></value></fault></methodResponse>';
      const adapter = new ScgiRtorrentControlAdapter();

      await expect(adapter.listFinished(ScgiPort.parse(port))).rejects.toThrow(RtorrentFaultError);
    });

    it('should_read_an_empty_list_and_text_without_a_type_tag', async () => {
      reply = rowsReply([
        [
          str(firstHash),
          '<value>Caf&#233; &#x26; Cr&#xE8;me &lt;3&gt; &quot;live&quot; &apos;</value>',
          i8(10),
          i8(0),
          i8(0),
          str('/a'),
          i8(1_761_000_000),
        ],
        [
          str(secondHash),
          '<value><string/></value>',
          i8(10),
          i8(0),
          i8(0),
          str('/b'),
          i8(1_761_000_000),
        ],
      ]);
      const adapter = new ScgiRtorrentControlAdapter();

      const [untyped, empty] = await adapter.listFinished(ScgiPort.parse(port));

      expect(untyped?.name).toBe('Caf\u00e9 & Cr\u00e8me <3> "live" \'');
      expect(empty?.name).toBe('');
    });

    // rtorrent forgets where a closed torrent's data is: nothing there to
    // clean, and nothing odd to warn about
    it('should_leave_out_a_torrent_whose_data_location_rtorrent_no_longer_knows', async () => {
      reply = rowsReply([
        [str(firstHash), str('Closed'), i8(10), i8(0), i8(0), str(''), i8(1_761_000_000)],
        [str(secondHash), str('Album'), i8(2048), i8(500), i8(1_761_868_800), str('/a'), i8(1_761_000_000)],
      ]);
      const warnings: unknown[] = [];
      const adapter = new ScgiRtorrentControlAdapter({
        logger: { warn: (context: unknown) => warnings.push(context) },
      });

      const torrents = await adapter.listFinished(ScgiPort.parse(port));

      expect(torrents.map((torrent) => torrent.name)).toEqual(['Album']);
      expect(warnings).toEqual([]);
    });

    it('should_answer_no_torrent_when_none_is_complete', async () => {
      reply = rowsReply([]);
      const adapter = new ScgiRtorrentControlAdapter();

      await expect(adapter.listFinished(ScgiPort.parse(port))).resolves.toEqual([]);
    });
  });
});
