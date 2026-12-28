import { describe, expect, it } from 'vitest';
import { GetentUsernameResolver } from '../../../../src/infrastructure/spool/TorrentEventSpool.js';

describe('GetentUsernameResolver', () => {
  // userdel frees the number, useradd hands it out again: an event of the new
  // member must not be taken for one of the member who left
  it('should_name_the_member_who_holds_the_account_number_now', async () => {
    let holder = 'alice';
    const resolver = new GetentUsernameResolver({
      run: () => Promise.resolve({ stdout: `${holder}:x:1001:1001::/home/${holder}:/bin/bash\n`, stderr: '', exitCode: 0 }),
    });
    await resolver.resolve(1001);

    holder = 'bob';

    expect(await resolver.resolve(1001)).toBe('bob');
  });
});
