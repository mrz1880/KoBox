import { WEB_SERVER_USER } from '../../domain/installation/platform.js';
import {
  renderRutorrentRatioOffer,
  rutorrentProfilesDir,
  rutorrentUserConfigDir,
  rutorrentUserConfigsDir,
} from '../../domain/installation/rendering.js';
import type { RutorrentProfilePort } from '../../domain/torrent/ports.js';
import type { Username } from '../../domain/user/Username.js';
import { asMember } from './asMember.js';
import { runOrThrow, type CommandRunner } from './CommandRunner.js';

// A member's ruTorrent profile folder belongs to the web server (php-fpm writes
// their settings) and to the member's own group (their rTorrent leaves the
// answers to ruTorrent's external checks there). Nobody else gets in: before
// this, ruTorrent's default mask left these folders 0777.
const AS_WEB_SERVER = ['runuser', '-u', WEB_SERVER_USER, '--'] as const;
const PROFILE_SUBFOLDERS = ['settings', 'torrents', 'tmp'] as const;

export class RutorrentProfileAdapter implements RutorrentProfilePort {
  constructor(private readonly runner: CommandRunner) {}

  async ensureProfile(username: Username): Promise<void> {
    const dir = `${rutorrentProfilesDir()}/${username.value}`;
    const group = username.value;
    const steps: readonly (readonly [string, ...string[]])[] = [
      // ruTorrent makes these three only when it creates the profile folder
      // itself, so a folder made ahead of it must come with them
      ['install', '-d', '-o', WEB_SERVER_USER, '-g', group, '-m', '2770', dir],
      // -h: the member may write in there, and a link of theirs would have root
      // give away what it leads to
      ['chown', '-Rh', `${WEB_SERVER_USER}:${group}`, dir],
      // from here on as the web server, who owns it all and nothing else
      [...AS_WEB_SERVER, 'mkdir', '-p', ...PROFILE_SUBFOLDERS.map((sub) => `${dir}/${sub}`)],
      [...AS_WEB_SERVER, 'chmod', '-R', 'g+rwX,o-rwx', dir],
      [...AS_WEB_SERVER, 'find', dir, '-type', 'd', '-exec', 'chmod', 'g+s', '{}', '+'],
    ];
    for (const [command, ...args] of steps) {
      await runOrThrow(this.runner, { command, args });
    }
  }

  // ruTorrent runs as the member, who must reach their config.php. Set on every
  // run, not only at creation: folders made before ruTorrent ran as the member
  // were root:www-data and hid the member's SCGI port from their own ruTorrent.
  async ensureConfigFolder(username: Username): Promise<void> {
    const dir = rutorrentUserConfigDir(username.value);
    await runOrThrow(this.runner, { command: 'chown', args: [`root:${username.value}`, dir] });
    await runOrThrow(this.runner, { command: 'chmod', args: ['0750', dir] });
  }

  // Folders only, one level down: ruTorrent ships a .gitignore beside them.
  async keepConfigFoldersOf(members: readonly Username[]): Promise<void> {
    const root = rutorrentUserConfigsDir();
    // no ruTorrent on this box, or no member yet: nothing to drop
    if ((await this.runner.run({ command: 'test', args: ['-d', root] })).exitCode !== 0) {
      return;
    }
    const wanted = new Set(members.map((member) => rutorrentUserConfigDir(member.value)));
    const listed = await runOrThrow(this.runner, {
      command: 'find',
      args: [root, '-mindepth', '1', '-maxdepth', '1', '-type', 'd'],
    });
    const stale = listed.stdout.split('\n').filter((dir) => dir !== '' && !wanted.has(dir));
    for (const dir of stale) {
      await runOrThrow(this.runner, { command: 'rm', args: ['-rf', '--', dir] });
    }
  }

  // ruTorrent finds a member's settings by REMOTE_USER and runs as the member,
  // who reaches the folder through its group: the script does the same
  async offerRatioGroups(username: Username): Promise<void> {
    const script = renderRutorrentRatioOffer().path;
    // laid down with ruTorrent: no ruTorrent on this box, nothing to offer
    if ((await this.runner.run({ command: 'test', args: ['-f', script] })).exitCode !== 0) {
      return;
    }
    await runOrThrow(
      this.runner,
      asMember(username, 'env', [`REMOTE_USER=${username.value}`, 'php', script]),
    );
  }
}
