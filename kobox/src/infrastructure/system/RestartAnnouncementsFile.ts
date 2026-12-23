import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RestartAnnouncementsPort } from '../../application/maintenance/AnnounceRestart.js';

export const RESTART_ANNOUNCED_FOR = '/var/lib/kobox/restart-announced-for';

// the day, 'YYYY-MM-DD', the members were last told the box would restart
export class RestartAnnouncementsFile implements RestartAnnouncementsPort {
  constructor(private readonly path: string = RESTART_ANNOUNCED_FOR) {}

  async announcedFor(): Promise<string | undefined> {
    const content = (await readFile(this.path, 'utf8').catch(() => '')).trim();
    return content === '' ? undefined : content;
  }

  async record(day: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${day}\n`);
  }
}
