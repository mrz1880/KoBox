import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Username } from '../../../src/domain/user/Username.js';
import { KoboxDatabase } from '../../../src/infrastructure/persistence/db.js';
import { SqliteMemberRecords } from '../../../src/infrastructure/persistence/SqliteMemberRecords.js';

let dir: string;
let db: KoboxDatabase;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kobox-records-'));
  db = KoboxDatabase.open(join(dir, 'kobox.db'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Column {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
  readonly pk: number;
}

function tablesNamingAMember(): string[] {
  return db.raw
    .prepare<[], { name: string }>(
      `SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND c.name = 'username' ORDER BY m.name`,
    )
    .all()
    .map((row) => row.name);
}

// one row per table, with whatever its required columns take; no value twice,
// since some columns are unique
let nextNumber = 1;
function record(table: string, username: string): void {
  const columns = (db.raw.pragma(`table_info("${table}")`) as Column[]).filter(
    (column) =>
      column.name === 'username' ||
      (column.notnull === 1 && column.dflt_value === null && !(column.pk === 1 && /int/i.test(column.type))),
  );
  const values = columns.map((column) =>
    column.name === 'username' ? username : /int/i.test(column.type) ? nextNumber++ : `${username}-${column.name}`,
  );
  db.raw
    .prepare(
      `INSERT INTO "${table}" (${columns.map((c) => `"${c.name}"`).join(', ')}) VALUES (${values.map(() => '?').join(', ')})`,
    )
    .run(...values);
}

function membersIn(table: string): string[] {
  return db.raw
    .prepare<[], { username: string }>(`SELECT username FROM "${table}" ORDER BY username`)
    .all()
    .map((row) => row.username);
}

describe('SqliteMemberRecords', () => {
  it('should_forget_a_member_in_every_table_that_names_one_and_nobody_else', async () => {
    db.raw.pragma('foreign_keys = OFF'); // rows here stand alone
    const tables = tablesNamingAMember();
    expect(tables).toContain('sync_destinations');
    for (const table of tables) {
      record(table, 'alice');
      record(table, 'bob');
    }

    await new SqliteMemberRecords(db).forget(Username.parse('alice'));

    // the jobs that follow a deletion still read these three
    const kept = ['torrent_instances', 'torrents', 'users'];
    expect(tables.filter((table) => membersIn(table).includes('alice'))).toEqual(kept);
    expect(tables.filter((table) => !membersIn(table).includes('bob'))).toEqual([]);
  });
});
