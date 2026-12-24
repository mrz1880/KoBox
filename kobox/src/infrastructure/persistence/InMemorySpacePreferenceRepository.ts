import type { AutomaticCleanup } from '../../domain/space/AutomaticCleanup.js';
import type { CleanupTiming } from '../../domain/space/CleanupTiming.js';
import type { SpacePreferenceRepository, SpacePreferences } from '../../domain/space/ports.js';
import type { SeedRuleChoice } from '../../domain/space/SeedRuleChoice.js';
import type { FolderSeedRule } from '../../domain/space/SeedRules.js';
import type { Label } from '../../domain/torrent/Label.js';
import type { Username } from '../../domain/user/Username.js';

const UNTOUCHED: SpacePreferences = {
  automatic: 'off',
  timing: 'whenSpaceRunsShort',
  warned: false,
};

export class InMemorySpacePreferenceRepository implements SpacePreferenceRepository {
  private readonly preferences = new Map<string, SpacePreferences>();
  private readonly seedRules = new Map<string, SeedRuleChoice>();
  private readonly folders = new Map<string, readonly FolderSeedRule[]>();

  find(username: Username): Promise<SpacePreferences> {
    return Promise.resolve(this.preferences.get(username.value) ?? UNTOUCHED);
  }

  async chooseAutomatic(username: Username, automatic: AutomaticCleanup): Promise<void> {
    this.preferences.set(username.value, { ...(await this.find(username)), automatic });
  }

  async chooseTiming(username: Username, timing: CleanupTiming): Promise<void> {
    this.preferences.set(username.value, { ...(await this.find(username)), timing });
  }

  async recordWarned(username: Username, warned: boolean): Promise<void> {
    this.preferences.set(username.value, { ...(await this.find(username)), warned });
  }

  findSeedRule(username: Username): Promise<SeedRuleChoice> {
    return Promise.resolve(this.seedRules.get(username.value) ?? { kind: 'box' });
  }

  chooseSeedRule(username: Username, choice: SeedRuleChoice): Promise<void> {
    this.seedRules.set(username.value, choice);
    return Promise.resolve();
  }

  findFolderSeedRules(username: Username): Promise<readonly FolderSeedRule[]> {
    return Promise.resolve(this.folders.get(username.value) ?? []);
  }

  async setFolderSeedRule(username: Username, folder: FolderSeedRule): Promise<void> {
    const others = (await this.findFolderSeedRules(username)).filter(
      (kept) => !kept.label.equals(folder.label),
    );
    this.folders.set(
      username.value,
      // by folder name, byte order, as SQLite sorts it
      [...others, folder].sort((a, b) => (a.label.value < b.label.value ? -1 : 1)),
    );
  }

  async removeFolderSeedRule(username: Username, label: Label): Promise<boolean> {
    const before = await this.findFolderSeedRules(username);
    const after = before.filter((kept) => !kept.label.equals(label));
    this.folders.set(username.value, after);
    return after.length < before.length;
  }
}
