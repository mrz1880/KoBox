import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { RenderedFile, RtorrentConfigPort } from '../../domain/torrent/ports.js';
import { runOrThrow, type CommandRunner } from './CommandRunner.js';
import { readRegularFile } from './regularFile.js';

const ROOT_UID = 0;

// Root writes in folders members own (.rtorrent.rc, config.d): a folder on the
// way that is a link of theirs leads wherever they chose. A link root made
// (/var/run) is part of the system.
function refuseMembersLinks(path: string): void {
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    const facts = lstatSync(dir, { throwIfNoEntry: false });
    if (facts?.isSymbolicLink() === true && facts.uid !== ROOT_UID) {
      throw new Error(`${path}: ${dir} is a link that does not belong to root, nothing written`);
    }
  }
}

// Applies rendered files idempotently: a file is rewritten only when its
// content differs, and nothing outside the given list is ever touched —
// user drop-ins survive every render (the anti-§5.2 guarantee).
//
// The reconciled state is CONTENT. Ownership/mode are (re)set only when a file
// is written: these files are root-owned and 0640, which the seedbox user
// cannot alter, so metadata drift would require manual root action. If that
// ever becomes a real concern, reconcile mode/owner here against a stat.
export class RtorrentConfigAdapter implements RtorrentConfigPort {
  constructor(private readonly runner: CommandRunner) {}

  // mkdir alone leaves a new directory root:root under the process umask, so a
  // file written 0640 root:<member> sat inside a directory its owner could not
  // enter. rtorrent then crash-looped on "could not open ip filter file" the
  // first time it restarted after a blocklist run, with the file itself
  // perfectly readable.
  //
  // Only directories this call creates. An existing one belongs to whoever made
  // it: taking ownership of a member's home, which is the parent of their
  // .rtorrent.rc, locks them out of it and stops nginx traversing to their
  // media. A box already in the broken state is repaired by hand, once.
  private async ensureParentDir(file: RenderedFile): Promise<void> {
    const dir = dirname(file.path);
    if (existsSync(dir)) {
      return; // a home, a config.d, /etc/kobox: someone else owns their mode
    }
    mkdirSync(dir, { recursive: true });
    if (file.group === 'root') {
      return; // /etc/kobox and friends: widening these would be the opposite fix
    }
    await runOrThrow(this.runner, { command: 'chown', args: ['-h', `root:${file.group}`, dir] });
    await runOrThrow(this.runner, { command: 'chmod', args: ['0750', dir] });
  }

  async apply(files: readonly RenderedFile[]): Promise<readonly string[]> {
    const changed: string[] = [];
    for (const file of files) {
      refuseMembersLinks(file.path);
      if (readRegularFile(file.path)?.content === file.content) {
        continue;
      }
      await this.ensureParentDir(file);
      await this.replace(file);
      changed.push(file.path);
    }
    return changed;
  }

  private async replace(file: RenderedFile): Promise<void> {
    // a name nobody can prepare, created and never opened (wx): whatever a
    // member left in the folder, this is a new file
    const temp = join(
      dirname(file.path),
      `.${basename(file.path)}.${randomBytes(8).toString('hex')}.kobox-tmp`,
    );
    const mode = parseInt(file.mode, 8);
    try {
      // born with the final mode: secrets (sasl_passwd) must never sit
      // world-readable between the write and the chmod
      const fd = openSync(temp, 'wx', mode);
      try {
        writeFileSync(fd, file.content);
        fchmodSync(fd, mode); // umask-proof
      } finally {
        closeSync(fd);
      }
      // -h, and before the rename: by its final name the member could have
      // swapped it for a link already
      await runOrThrow(this.runner, {
        command: 'chown',
        args: ['-h', `${file.owner}:${file.group}`, temp],
      });
      renameSync(temp, file.path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
}
