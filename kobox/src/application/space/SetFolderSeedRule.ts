import type { SpacePreferenceRepository } from '../../domain/space/ports.js';
import type { FolderSeedRule } from '../../domain/space/SeedRules.js';
import { SpaceWarning } from '../../domain/space/SpaceWarning.js';
import type { Label } from '../../domain/torrent/Label.js';
import type { Username } from '../../domain/user/Username.js';

interface Deps {
  readonly preferences: Pick<
    SpacePreferenceRepository,
    'setFolderSeedRule' | 'removeFolderSeedRule' | 'find' | 'recordWarned'
  >;
}

// A member set one of their folders apart from their usual rule, or put it
// back under it. As for the usual rule, the next hourly pass judges by it,
// and the change may find something to clean, so it re-arms the warning.
export class SetFolderSeedRule {
  constructor(private readonly deps: Deps) {}

  async execute(command: { readonly username: Username; readonly folder: FolderSeedRule }): Promise<void> {
    await this.deps.preferences.setFolderSeedRule(command.username, command.folder);
    await this.rearmWarning(command.username);
  }

  async putBack(command: { readonly username: Username; readonly label: Label }): Promise<void> {
    await this.deps.preferences.removeFolderSeedRule(command.username, command.label);
    await this.rearmWarning(command.username);
  }

  private async rearmWarning(username: Username): Promise<void> {
    const { warned, automatic } = await this.deps.preferences.find(username);
    const next = SpaceWarning.afterChoosing(warned, automatic);
    if (next !== warned) {
      await this.deps.preferences.recordWarned(username, next);
    }
  }
}
