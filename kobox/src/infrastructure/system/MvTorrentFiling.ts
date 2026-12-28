import type { TorrentFilingPort } from '../../domain/torrent/ports.js';
import type { Username } from '../../domain/user/Username.js';
import { asMember } from './asMember.js';
import { runOrThrow, type CommandRunner } from './CommandRunner.js';

// A plain move inside the member's own tree, made as the member: the file keeps
// its owner and the member's group (watch is setgid). -n, so a .torrent already
// filed under the same name is never replaced; the new one then stays in watch.
export class MvTorrentFiling implements TorrentFilingPort {
  constructor(private readonly runner: CommandRunner) {}

  async file(username: Username, torrentFile: string, folder: string): Promise<void> {
    await runOrThrow(this.runner, asMember(username, 'mv', ['-n', '--', torrentFile, `${folder}/`]));
  }
}
