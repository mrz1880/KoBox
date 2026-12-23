import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type {
  NightlyReportsPort,
  RebootRequiredPort,
  UnattendedUpgradesLogPort,
} from '../../application/maintenance/NightlyUpgradePorts.js';

export interface UnattendedUpgradesPaths {
  readonly log: string;
  readonly rebootRequired: string;
  readonly reported: string;
}

export const UNATTENDED_UPGRADES_PATHS: UnattendedUpgradesPaths = {
  log: '/var/log/unattended-upgrades/unattended-upgrades.log',
  // written by the packages whose new version only runs after a restart
  rebootRequired: '/var/run/reboot-required',
  reported: '/var/lib/kobox/nightly-upgrades.reported',
};

// What the root worker reads and keeps about Debian's nightly upgrades.
export class UnattendedUpgradesFiles
  implements UnattendedUpgradesLogPort, RebootRequiredPort, NightlyReportsPort
{
  constructor(private readonly paths: UnattendedUpgradesPaths = UNATTENDED_UPGRADES_PATHS) {}

  // no log yet: unattended-upgrades never ran on this box
  async read(): Promise<string> {
    return readFile(this.paths.log, 'utf8').catch(() => '');
  }

  required(): Promise<boolean> {
    return Promise.resolve(existsSync(this.paths.rebootRequired));
  }

  async last(): Promise<string | undefined> {
    const content = await readFile(this.paths.reported, 'utf8').catch(() => '');
    return content.trim() === '' ? undefined : content.trim();
  }

  async record(key: string): Promise<void> {
    await mkdir(dirname(this.paths.reported), { recursive: true });
    await writeFile(this.paths.reported, `${key}\n`);
  }
}
