import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppTokenName } from '../../../src/domain/portal/AppTokenName.js';
import { Username } from '../../../src/domain/user/Username.js';
import { KoboxDatabase } from '../../../src/infrastructure/persistence/db.js';
import { SqliteAppTokenRepository } from '../../../src/infrastructure/persistence/SqliteAppTokenRepository.js';

const ALICE = Username.parse('alice');
const BOB = Username.parse('bob');
const NOW = '2026-12-23 10:00:00';

let dir: string;
let db: KoboxDatabase;
let repo: SqliteAppTokenRepository;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kobox-app-tokens-'));
  db = KoboxDatabase.open(join(dir, 'kobox.db'));
  repo = new SqliteAppTokenRepository(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function add(username: Username, name: string, tokenHash: string): Promise<unknown> {
  return repo.add({ username, name: AppTokenName.parse(name), tokenHash, issuedAt: NOW });
}

describe('SqliteAppTokenRepository', () => {
  it('should_list_a_member_tokens_and_none_of_another_member', async () => {
    await add(ALICE, 'Sonarr', 'a'.repeat(64));
    await add(ALICE, 'Radarr', 'b'.repeat(64));
    await add(BOB, 'Script', 'c'.repeat(64));

    const tokens = await repo.listFor(ALICE);

    expect(tokens.map((token) => token.name.value)).toEqual(['Sonarr', 'Radarr']);
    expect(tokens[0]?.issuedAt).toBe(NOW);
    expect(tokens[0]?.lastUsedAt).toBeUndefined();
  });

  it('should_name_the_member_and_the_token_a_presented_hash_belongs_to', async () => {
    await add(ALICE, 'Sonarr', 'a'.repeat(64));

    const found = await repo.findByHash('a'.repeat(64));

    expect(found?.username.value).toBe('alice');
    expect(found?.token.name.value).toBe('Sonarr');
    expect(await repo.findByHash('f'.repeat(64))).toBeUndefined();
  });

  it('should_remember_when_a_token_last_served', async () => {
    await add(ALICE, 'Sonarr', 'a'.repeat(64));
    const [token] = await repo.listFor(ALICE);
    if (token === undefined) throw new Error('no token listed');

    await repo.recordUse(token.id, '2026-12-23 11:00:00');

    expect((await repo.listFor(ALICE))[0]?.lastUsedAt).toBe('2026-12-23 11:00:00');
  });

  it('should_remove_a_token_only_for_the_member_who_holds_it', async () => {
    await add(ALICE, 'Sonarr', 'a'.repeat(64));
    const [token] = await repo.listFor(ALICE);
    if (token === undefined) throw new Error('no token listed');

    expect(await repo.remove(BOB, token.id)).toBe(false);
    expect(await repo.listFor(ALICE)).toHaveLength(1);
    expect(await repo.remove(ALICE, token.id)).toBe(true);
    expect(await repo.listFor(ALICE)).toEqual([]);
  });

  it('should_remove_every_token_of_one_member_and_leave_the_others', async () => {
    await add(ALICE, 'Sonarr', 'a'.repeat(64));
    await add(ALICE, 'Radarr', 'b'.repeat(64));
    await add(BOB, 'Script', 'c'.repeat(64));

    await repo.removeAllFor(ALICE);

    expect(await repo.listFor(ALICE)).toEqual([]);
    expect(await repo.listFor(BOB)).toHaveLength(1);
  });
});
