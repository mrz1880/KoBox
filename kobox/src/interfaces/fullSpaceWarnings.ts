import type { FullSpacePass } from '../application/space/PauseDownloadsWhenFull.js';
import type { PassWarning } from './diskUsagePassWarnings.js';

// What a pass over the members' spaces tells the operator: whose downloads it
// paused or started again, and whose rTorrent or quota it could not read.
export function fullSpaceWarnings(pass: FullSpacePass): readonly PassWarning[] {
  return [
    ...pass.paused.map((member) => ({
      message: 'space full: downloads paused',
      context: { username: member.username.value, downloads: String(member.downloads) },
    })),
    ...pass.resumed.map((member) => ({
      message: 'space back under the critical line: downloads resumed',
      context: { username: member.username.value, downloads: String(member.downloads) },
    })),
    ...pass.unreadable.map((member) => ({
      message: 'full space guard: member not looked at',
      context: { username: member.username.value, error: member.error },
    })),
  ];
}
