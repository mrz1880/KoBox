import { existsSync, mkdtempSync, rmdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { RecyclingMode } from '../../domain/torrent/RecyclingMode.js';
import type { ContentRecyclerPort } from '../../domain/torrent/ports.js';
import { HOME_BASE } from '../../domain/user/homeDirectory.js';
import type { Username } from '../../domain/user/Username.js';
import { asMember } from './asMember.js';
import { runOrThrow, type CommandRequest, type CommandRunner } from './CommandRunner.js';

// `cp -a` keeps mode and timestamps so the copy is indistinguishable from a
// finished download; `-l` makes it hard links instead of bytes. The legacy box
// used exactly these two, and rtorrent's hash check is what decides whether the
// result is usable, so a wrong copy costs a re-download and not a corrupt torrent.
//
// Neither member may read the other's home, and a path either of them controls
// can lead elsewhere by the time root follows it. So the copy goes through a
// folder root makes beside the homes (same filesystem: hard links and renames
// need it): the first member writes it there, then the second one takes it.
export class ContentRecyclerAdapter implements ContentRecyclerPort {
  constructor(
    private readonly runner: CommandRunner,
    private readonly homeBase: string = HOME_BASE,
  ) {}

  async replicate(
    source: { readonly username: Username; readonly tree: string },
    target: { readonly username: Username; readonly directory: string },
    mode: RecyclingMode,
  ): Promise<void> {
    if (!mode.reusesExistingContent) {
      return;
    }
    const staging = mkdtempSync(join(this.homeBase, '.kobox-recycling-'));
    const copy = join(staging, basename(source.tree));
    let holder = source.username;
    try {
      await runOrThrow(this.runner, chown(source.username, ['-h'], staging));
      await runOrThrow(
        this.runner,
        asMember(source.username, 'cp', [mode.sharesInodes ? '-al' : '-a', '--', source.tree, copy]),
      );
      await this.giveTo(target.username, staging, mode);
      holder = target.username;
      await runOrThrow(
        this.runner,
        // "/.": a folder that is not there is an error, never a new name for the copy
        asMember(target.username, 'mv', ['-n', '--', copy, `${target.directory}/.`]),
      );
    } finally {
      await this.discard(holder, staging);
    }
  }

  // Bytes of their own become the member's, and count toward their quota. A
  // hard link is the same file as the first member's: only the folders, which
  // are new, change hands.
  private async giveTo(username: Username, staging: string, mode: RecyclingMode): Promise<void> {
    await runOrThrow(
      this.runner,
      mode.sharesInodes
        ? {
            command: 'find',
            args: [staging, '-type', 'd', '-exec', 'chown', '-h', ownerOf(username), '{}', '+'],
          }
        : chown(username, ['-Rh'], staging),
    );
  }

  // What is left, when a step was refused, is erased as the member who holds
  // it: root must not walk a folder that is somebody else's.
  private async discard(holder: Username, staging: string): Promise<void> {
    await this.runner.run(asMember(holder, 'find', [staging, '-mindepth', '1', '-delete']));
    if (existsSync(staging)) {
      rmdirSync(staging);
    }
  }
}

function ownerOf(username: Username): string {
  return `${username.value}:${username.value}`;
}

function chown(username: Username, flags: readonly string[], path: string): CommandRequest {
  return { command: 'chown', args: [...flags, ownerOf(username), path] };
}
