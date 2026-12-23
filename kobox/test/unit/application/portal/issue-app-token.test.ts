import { describe, expect, it } from 'vitest';
import { IssueAppToken } from '../../../../src/application/portal/IssueAppToken.js';
import { AppTokenName } from '../../../../src/domain/portal/AppTokenName.js';
import { AppTokenNameTakenError } from '../../../../src/domain/portal/MemberAppTokens.js';
import { HashedPassword } from '../../../../src/domain/user/HashedPassword.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { InMemoryAppTokenRepository } from '../../../../src/infrastructure/persistence/InMemoryAppTokenRepository.js';
import { InMemoryPortalCredentialsRepository } from '../../../../src/infrastructure/persistence/InMemoryPortalCredentialsRepository.js';
import { FakeSessionTokens } from '../../../../src/infrastructure/system/fakes/FakeSessionTokens.js';

const NOW = '2026-12-23 10:00:00';
const alice = Username.parse('alice');
const HASH = HashedPassword.parse(`$6$salt$${'x'.repeat(43)}`);

async function world() {
  const credentials = new InMemoryPortalCredentialsRepository();
  const appTokens = new InMemoryAppTokenRepository();
  const tokens = new FakeSessionTokens();
  await credentials.save({ username: alice, passwordHash: HASH, role: 'user' }, NOW);
  const useCase = new IssueAppToken({ credentials, appTokens, tokens, clock: () => NOW });
  return { useCase, appTokens, tokens };
}

describe('IssueAppToken', () => {
  it('should_hand_out_a_token_once_and_keep_only_its_hash_under_the_name_given', async () => {
    const { useCase, appTokens, tokens } = await world();

    const token = await useCase.execute(alice, AppTokenName.parse('Sonarr'));

    const found = await appTokens.findByHash(tokens.hashToken(token?.reveal() ?? ''));
    expect(found?.username.value).toBe('alice');
    expect(found?.token.name.value).toBe('Sonarr');
    expect(found?.token.issuedAt).toBe(NOW);
  });

  it('should_refuse_a_second_token_under_a_name_the_member_already_uses', async () => {
    const { useCase } = await world();
    await useCase.execute(alice, AppTokenName.parse('Sonarr'));

    await expect(useCase.execute(alice, AppTokenName.parse('sonarr'))).rejects.toThrow(
      AppTokenNameTakenError,
    );
  });

  it('should_revoke_one_token_and_leave_the_member_other_ones_working', async () => {
    const { useCase, appTokens, tokens } = await world();
    const sonarr = await useCase.execute(alice, AppTokenName.parse('Sonarr'));
    const radarr = await useCase.execute(alice, AppTokenName.parse('Radarr'));
    const listed = await useCase.list(alice);

    expect(await useCase.revoke(alice, listed[0]!.id)).toBe(true);

    expect(await appTokens.findByHash(tokens.hashToken(sonarr?.reveal() ?? ''))).toBeUndefined();
    expect(await appTokens.findByHash(tokens.hashToken(radarr?.reveal() ?? ''))).toBeDefined();
    expect((await useCase.list(alice)).map((token) => token.name.value)).toEqual(['Radarr']);
  });
});
