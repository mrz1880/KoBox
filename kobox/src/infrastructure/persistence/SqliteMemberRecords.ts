import type { MemberRecordsPort } from '../../domain/user/ports.js';
import type { Username } from '../../domain/user/Username.js';
import type { KoboxDatabase } from './db.js';

// Left to the jobs that follow a deletion, which read them to take the unit
// and the torrents down, and to the deletion itself, which ends with the row
// of the member.
const REMOVED_ELSEWHERE: ReadonlySet<string> = new Set(['users', 'torrent_instances', 'torrents']);

// Every table that names a member, asked of the database rather than listed
// here: a table added tomorrow is covered without anybody remembering to.
export class SqliteMemberRecords implements MemberRecordsPort {
  constructor(private readonly db: KoboxDatabase) {}

  forget(username: Username): Promise<void> {
    const { raw } = this.db;
    raw.transaction(() => {
      for (const table of this.tablesNamingAMember()) {
        raw.prepare(`DELETE FROM "${table}" WHERE username = ?`).run(username.value);
      }
    })();
    return Promise.resolve();
  }

  private tablesNamingAMember(): readonly string[] {
    return this.db.raw
      .prepare<[], { name: string }>(
        `SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
         WHERE m.type = 'table' AND c.name = 'username'`,
      )
      .all()
      .map((row) => row.name)
      .filter((name) => !REMOVED_ELSEWHERE.has(name));
  }
}
