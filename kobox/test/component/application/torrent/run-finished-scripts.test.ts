import { describe, expect, it } from 'vitest';
import { RunFinishedScripts } from '../../../../src/application/torrent/RunFinishedScripts.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { UserBuilder } from '../../../builders/UserBuilder.js';

const alice = Username.parse('alice');
const args = { basePath: '/home/alice/x', directory: '/home/alice', label: '', name: 'x' };

describe('RunFinishedScripts', () => {
  it('should_start_no_script_once_the_member_is_closed', async () => {
    const users = new InMemoryUserRepository();
    const member = new UserBuilder().build();
    await users.save(member);
    const started: string[] = [];
    const useCase = new RunFinishedScripts({
      users,
      runner: {
        runFinishedScripts: async (_username, _args, mayGoOn) => {
          for (const script of ['a.sh', 'b.sh']) {
            if (await mayGoOn()) {
              started.push(script);
            }
            await users.save(member.suspend().user);
          }
        },
      },
    });

    await useCase.execute(alice, args);

    expect(started).toEqual(['a.sh']);
  });
});
