import { describe, expect, it } from 'vitest';
import { AuthenticateApp } from '../../../../src/application/portal/AuthenticateApp.js';
import { AppTokenName } from '../../../../src/domain/portal/AppTokenName.js';
import type { PortalCredentials } from '../../../../src/domain/portal/ports.js';
import { HashedPassword } from '../../../../src/domain/user/HashedPassword.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { InMemoryAppTokenRepository } from '../../../../src/infrastructure/persistence/InMemoryAppTokenRepository.js';
import { InMemoryPortalCredentialsRepository } from '../../../../src/infrastructure/persistence/InMemoryPortalCredentialsRepository.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { FakeSessionTokens } from '../../../../src/infrastructure/system/fakes/FakeSessionTokens.js';
import { UserBuilder } from '../../../builders/UserBuilder.js';

const NOW = '2026-08-17 10:00:00';
const alice = Username.parse('alice');
const TOKEN = 'a'.repeat(64);
const HASH = HashedPassword.parse(`$6$salt$${'x'.repeat(43)}`);

async function world(
  overrides: Partial<PortalCredentials> = {},
  options: { noToken?: boolean } = {},
) {
  const credentials = new InMemoryPortalCredentialsRepository();
  const users = new InMemoryUserRepository();
  await users.save(new UserBuilder().withUsername('alice').build());
  const tokens = new FakeSessionTokens();
  const appTokens = new InMemoryAppTokenRepository();
  await credentials.save(
    { username: alice, passwordHash: HASH, role: 'user', ...overrides },
    NOW,
  );
  if (options.noToken !== true) {
    await appTokens.add({
      username: alice,
      name: AppTokenName.parse('Sonarr'),
      tokenHash: tokens.hashToken(TOKEN),
      issuedAt: NOW,
    });
  }
  const useCase = new AuthenticateApp({ users, credentials, appTokens, tokens, clock: () => NOW });
  return { useCase, users, credentials, appTokens, tokens };
}

describe('AuthenticateApp', () => {
  it('should_let_a_machine_in_with_the_token_its_owner_issued', async () => {
    const { useCase } = await world();

    const app = await useCase.execute({ username: 'alice', token: TOKEN });

    expect(app).toEqual({ ok: true, username: alice });
  });

  it('should_refuse_a_wrong_token', async () => {
    const { useCase } = await world();

    expect(await useCase.execute({ username: 'alice', token: 'b'.repeat(64) })).toEqual({
      ok: false,
      reason: 'unknown-token',
    });
  });

  it('should_refuse_a_suspended_member_until_they_are_resumed', async () => {
    const { useCase, users } = await world();
    const { user } = new UserBuilder().withUsername('alice').build().suspend();
    await users.save(user);
    expect(await useCase.execute({ username: 'alice', token: TOKEN })).toEqual({ ok: false, reason: 'not-now' });

    await users.save(user.resume().user);
    expect((await useCase.execute({ username: 'alice', token: TOKEN })).ok).toBe(true);
  });

  it('should_refuse_a_member_who_never_issued_one', async () => {
    // an absent token must not be an open door, and must not be distinguishable
    // from a wrong one by anything the caller can see
    const { useCase } = await world({}, { noToken: true });

    expect(await useCase.execute({ username: 'alice', token: TOKEN })).toEqual({ ok: false, reason: 'unknown-token' });
  });

  it('should_refuse_a_member_still_on_a_temporary_password', async () => {
    // they have not proven who they are yet — the same rule the browser gets
    const { useCase } = await world({ mustChangePassword: true });

    expect(await useCase.execute({ username: 'alice', token: TOKEN })).toEqual({ ok: false, reason: 'not-now' });
  });

  it('should_tell_a_value_that_was_never_a_token_from_a_wrong_one', async () => {
    const { useCase } = await world();

    expect(await useCase.execute({ username: '../root', token: TOKEN })).toEqual({ ok: false, reason: 'malformed' });
    expect(await useCase.execute({ username: 'alice', token: 'too-short' })).toEqual({ ok: false, reason: 'malformed' });
  });

  it('should_refuse_a_token_presented_under_another_member_name', async () => {
    const { useCase, credentials } = await world();
    await credentials.save({ username: Username.parse('bob'), passwordHash: HASH, role: 'user' }, NOW);

    expect(await useCase.execute({ username: 'bob', token: TOKEN })).toEqual({ ok: false, reason: 'unknown-token' });
  });

  it('should_note_when_a_token_served_and_not_again_within_the_hour', async () => {
    const { useCase, appTokens } = await world();

    await useCase.execute({ username: 'alice', token: TOKEN });
    expect((await appTokens.listFor(alice))[0]?.lastUsedAt).toBe(NOW);

    await appTokens.recordUse((await appTokens.listFor(alice))[0]!.id, '2026-08-17 09:30:00');
    await useCase.execute({ username: 'alice', token: TOKEN });
    // half an hour old: left as it was, no write on every request
    expect((await appTokens.listFor(alice))[0]?.lastUsedAt).toBe('2026-08-17 09:30:00');
  });
});
