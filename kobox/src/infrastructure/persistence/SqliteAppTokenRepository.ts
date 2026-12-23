import { and, asc, eq } from 'drizzle-orm';
import { AppTokenId } from '../../domain/portal/AppTokenId.js';
import { AppTokenName } from '../../domain/portal/AppTokenName.js';
import type { IssuedAppToken } from '../../domain/portal/MemberAppTokens.js';
import type { AppTokenRepository, NewAppToken } from '../../domain/portal/ports.js';
import { Username } from '../../domain/user/Username.js';
import type { KoboxDatabase } from './db.js';
import { appTokens } from './schema.js';

type AppTokenRow = typeof appTokens.$inferSelect;

function toIssued(row: AppTokenRow): IssuedAppToken {
  return {
    id: AppTokenId.parse(row.id),
    name: AppTokenName.parse(row.name),
    issuedAt: row.issuedAt,
    ...(row.lastUsedAt !== null && { lastUsedAt: row.lastUsedAt }),
  };
}

export class SqliteAppTokenRepository implements AppTokenRepository {
  constructor(private readonly db: KoboxDatabase) {}

  listFor(username: Username): Promise<readonly IssuedAppToken[]> {
    const rows = this.db.orm
      .select()
      .from(appTokens)
      .where(eq(appTokens.username, username.value))
      .orderBy(asc(appTokens.id))
      .all();
    return Promise.resolve(rows.map(toIssued));
  }

  add(token: NewAppToken): Promise<AppTokenId> {
    const inserted = this.db.orm
      .insert(appTokens)
      .values({
        username: token.username.value,
        name: token.name.value,
        tokenHash: token.tokenHash,
        issuedAt: token.issuedAt,
      })
      .returning({ id: appTokens.id })
      .get();
    return Promise.resolve(AppTokenId.parse(inserted.id));
  }

  findByHash(
    tokenHash: string,
  ): Promise<{ readonly username: Username; readonly token: IssuedAppToken } | undefined> {
    const row = this.db.orm.select().from(appTokens).where(eq(appTokens.tokenHash, tokenHash)).get();
    return Promise.resolve(
      row === undefined ? undefined : { username: Username.parse(row.username), token: toIssued(row) },
    );
  }

  recordUse(id: AppTokenId, at: string): Promise<void> {
    this.db.orm.update(appTokens).set({ lastUsedAt: at }).where(eq(appTokens.id, id.value)).run();
    return Promise.resolve();
  }

  remove(username: Username, id: AppTokenId): Promise<boolean> {
    const result = this.db.orm
      .delete(appTokens)
      .where(and(eq(appTokens.username, username.value), eq(appTokens.id, id.value)))
      .run();
    return Promise.resolve(result.changes > 0);
  }

  removeAllFor(username: Username): Promise<void> {
    this.db.orm.delete(appTokens).where(eq(appTokens.username, username.value)).run();
    return Promise.resolve();
  }
}
