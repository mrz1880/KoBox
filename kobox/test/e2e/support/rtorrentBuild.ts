import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rtorrentBuildAt } from '../../../src/domain/torrent/RtorrentBuild.js';
import { parsePinsFile } from '../../../src/interfaces/artifactPins.js';

// Vitest global setup for the e2e: members run the rTorrent build the pins
// name, so it is placed once, where `kobox install` would place it, before
// any suite provisions a member. Off a Debian host as root the suites skip,
// and so does this.
export default async function placePinnedRtorrent(): Promise<void> {
  if (process.getuid?.() !== 0 || !existsSync('/etc/debian_version')) {
    return;
  }
  const pinsFile = process.env.KOBOX_PINS_FILE ?? 'pins.json';
  const pin = parsePinsFile(readFileSync(pinsFile, 'utf8')).rtorrent;
  if (pin === undefined) {
    return;
  }
  const build = rtorrentBuildAt(pin.sha256);
  if (existsSync(build.binary)) {
    return;
  }
  const response = await fetch(pin.url);
  if (!response.ok) {
    throw new Error(`rTorrent build: ${pin.url} answered ${String(response.status)}`);
  }
  const archive = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(archive).digest('hex');
  if (sha256 !== pin.sha256) {
    throw new Error(`rTorrent build: ${pin.url} is ${sha256}, pinned ${pin.sha256}`);
  }
  const file = join(mkdtempSync(join(tmpdir(), 'kobox-rtorrent-')), 'rtorrent.tar.gz');
  writeFileSync(file, archive);
  mkdirSync(build.directory, { recursive: true });
  execFileSync('tar', ['-xzf', file, '-C', build.directory]);
}
