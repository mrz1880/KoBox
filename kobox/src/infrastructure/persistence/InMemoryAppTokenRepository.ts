import { AppTokenId } from '../../domain/portal/AppTokenId.js';
import type { IssuedAppToken } from '../../domain/portal/MemberAppTokens.js';
import type { AppTokenRepository, NewAppToken } from '../../domain/portal/ports.js';
import type { Username } from '../../domain/user/Username.js';

interface Row {
  readonly username: Username;
  readonly tokenHash: string;
  token: IssuedAppToken;
}

// Mirrors SqliteAppTokenRepository for tests and the dev portal.
export class InMemoryAppTokenRepository implements AppTokenRepository {
  private readonly rows: Row[] = [];
  private nextId = 1;

  listFor(username: Username): Promise<readonly IssuedAppToken[]> {
    return Promise.resolve(
      this.rows.filter((row) => row.username.equals(username)).map((row) => row.token),
    );
  }

  add(token: NewAppToken): Promise<AppTokenId> {
    const id = AppTokenId.parse(this.nextId++);
    this.rows.push({
      username: token.username,
      tokenHash: token.tokenHash,
      token: { id, name: token.name, issuedAt: token.issuedAt },
    });
    return Promise.resolve(id);
  }

  findByHash(
    tokenHash: string,
  ): Promise<{ readonly username: Username; readonly token: IssuedAppToken } | undefined> {
    const row = this.rows.find((candidate) => candidate.tokenHash === tokenHash);
    return Promise.resolve(row === undefined ? undefined : { username: row.username, token: row.token });
  }

  recordUse(id: AppTokenId, at: string): Promise<void> {
    const row = this.rows.find((candidate) => candidate.token.id.equals(id));
    if (row !== undefined) {
      row.token = { ...row.token, lastUsedAt: at };
    }
    return Promise.resolve();
  }

  remove(username: Username, id: AppTokenId): Promise<boolean> {
    const index = this.rows.findIndex(
      (row) => row.username.equals(username) && row.token.id.equals(id),
    );
    if (index < 0) {
      return Promise.resolve(false);
    }
    this.rows.splice(index, 1);
    return Promise.resolve(true);
  }

  removeAllFor(username: Username): Promise<void> {
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      if (this.rows[index]?.username.equals(username) === true) {
        this.rows.splice(index, 1);
      }
    }
    return Promise.resolve();
  }
}
