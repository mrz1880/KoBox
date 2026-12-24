import { beforeEach, describe, expect, it } from 'vitest';
import { SetFolderSeedRule } from '../../../../src/application/space/SetFolderSeedRule.js';
import { SeedRule } from '../../../../src/domain/space/SeedRule.js';
import { Label } from '../../../../src/domain/torrent/Label.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { InMemorySpacePreferenceRepository } from '../../../../src/infrastructure/persistence/InMemorySpacePreferenceRepository.js';

const alice = Username.parse('alice');
const films = Label.parse('films');
const thirtyDays = SeedRule.of({ days: 30 });

let preferences: InMemorySpacePreferenceRepository;
let folders: SetFolderSeedRule;

beforeEach(() => {
  preferences = new InMemorySpacePreferenceRepository();
  folders = new SetFolderSeedRule({ preferences });
});

describe('SetFolderSeedRule', () => {
  it('should_keep_the_rule_a_member_set_for_one_of_their_folders', async () => {
    await folders.execute({ username: alice, folder: { label: films, rule: thirtyDays } });

    expect(await preferences.findFolderSeedRules(alice)).toEqual([{ label: films, rule: thirtyDays }]);
  });

  it('should_put_a_folder_back_under_the_usual_rule', async () => {
    await folders.execute({ username: alice, folder: { label: films, rule: thirtyDays } });

    await folders.putBack({ username: alice, label: films });

    expect(await preferences.findFolderSeedRules(alice)).toEqual([]);
  });

  // as for the usual rule: a folder rule may find something to clean at once
  it.each(['set', 'put back'] as const)(
    'should_let_automatic_cleanup_run_again_once_a_warned_member_%s_a_folder',
    async (change) => {
      await preferences.chooseAutomatic(alice, 'sentOrSeeded');
      await preferences.recordWarned(alice, true);

      await (change === 'set'
        ? folders.execute({ username: alice, folder: { label: films, rule: thirtyDays } })
        : folders.putBack({ username: alice, label: films }));

      expect((await preferences.find(alice)).warned).toBe(false);
    },
  );
});
