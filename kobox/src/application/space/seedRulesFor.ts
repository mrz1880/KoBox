import type { SeedRuleRepository, SpacePreferenceRepository } from '../../domain/space/ports.js';
import { ruleApplying } from '../../domain/space/SeedRuleChoice.js';
import { SeedRules } from '../../domain/space/SeedRules.js';
import type { Username } from '../../domain/user/Username.js';

export interface SeedRulesForDeps {
  readonly seedRule: Pick<SeedRuleRepository, 'get'>;
  readonly preferences: Pick<SpacePreferenceRepository, 'findSeedRule' | 'findFolderSeedRules'>;
}

// The rules a member's torrents are judged by right now: their usual one
// (theirs if they set one, the box's otherwise) and one per folder they set
// apart. The judge and the page that explains it both read them from here.
export async function seedRulesFor(deps: SeedRulesForDeps, username: Username): Promise<SeedRules> {
  const [choice, box, folders] = await Promise.all([
    deps.preferences.findSeedRule(username),
    deps.seedRule.get(),
    deps.preferences.findFolderSeedRules(username),
  ]);
  return SeedRules.of(ruleApplying(choice, box), folders);
}
