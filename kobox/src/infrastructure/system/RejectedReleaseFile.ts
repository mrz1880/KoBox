import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RejectedReleasePort } from '../../application/maintenance/WeeklyMaintenancePorts.js';

export const REJECTED_RELEASE = '/var/lib/kobox/rejected-release';

// the commit a Tuesday window went back from, so the next one does not
// install it again
export class RejectedReleaseFile implements RejectedReleasePort {
  constructor(private readonly path: string = REJECTED_RELEASE) {}

  async sha(): Promise<string | undefined> {
    const content = (await readFile(this.path, 'utf8').catch(() => '')).trim();
    return content === '' ? undefined : content;
  }

  async record(sha: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${sha}\n`);
  }
}
