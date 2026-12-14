import { beforeEach, describe, expect, it } from 'vitest';
import { SpaceMailer } from '../../../../src/application/space/SpaceMailer.js';
import { Language } from '../../../../src/domain/portal/Language.js';
import { CleanupReport } from '../../../../src/domain/space/CleanupReport.js';
import { Quota } from '../../../../src/domain/user/Quota.js';
import type { SeedboxUser } from '../../../../src/domain/user/SeedboxUser.js';
import { InMemoryMailOutbox } from '../../../../src/infrastructure/persistence/InMemoryMailOutbox.js';
import { InMemoryPortalCredentialsRepository } from '../../../../src/infrastructure/persistence/InMemoryPortalCredentialsRepository.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { aUser } from '../../../builders/UserBuilder.js';

const BASE = 'https://box.example.org';
const AT = '2026-12-14 15:10:00';
const FULL = { used: Quota.gib(96), allowance: Quota.gib(100), paused: 3 };

let alice: SeedboxUser;
let outbox: InMemoryMailOutbox;
let credentials: InMemoryPortalCredentialsRepository;
let mailer: SpaceMailer;

beforeEach(async () => {
  alice = aUser().withQuota(Quota.gib(100)).build();
  const users = new InMemoryUserRepository();
  await users.save(alice);
  outbox = new InMemoryMailOutbox();
  credentials = new InMemoryPortalCredentialsRepository();
  mailer = new SpaceMailer({
    users,
    credentials,
    address: { baseUrl: () => Promise.resolve(BASE) },
    outbox,
  });
});

describe('SpaceMailer, downloads paused for a full space', () => {
  it('should_tell_a_member_their_downloads_wait_for_room_and_where_to_make_it', async () => {
    await mailer.downloadsPaused(alice.username, FULL, AT);

    const [mail] = await outbox.listRecent(10);
    expect(mail?.recipient).toBe('alice@example.org');
    expect(mail?.subject).toBe('Ta seedbox est pleine, tes téléchargements sont en pause');
    expect(mail?.body).toContain('96 % de ton espace (96,0 Gio sur 100,0 Gio)');
    expect(mail?.body).toContain('KoBox a mis en pause tes 3 téléchargements en cours');
    expect(mail?.body).toContain('Tes torrents terminés continuent de partager.');
    expect(mail?.body).toContain('dès que ton espace repassera sous 90 %');
    expect(mail?.body).toContain(`${BASE}/space/cleanup`);
  });

  it('should_write_to_a_member_who_chose_english_in_english', async () => {
    await credentials.save({ username: alice.username, role: 'user', language: Language.en }, AT);

    await mailer.downloadsPaused(alice.username, { ...FULL, paused: 1 }, AT);

    const [mail] = await outbox.listRecent(10);
    expect(mail?.subject).toBe('Your seedbox is full, your downloads are paused');
    expect(mail?.body).toContain('KoBox paused your 1 running download');
    expect(mail?.body).toContain('once your space is back under 90 %');
  });
});

describe('SpaceMailer, a cleanup KoBox ran past the critical line', () => {
  const report = CleanupReport.of({ deleted: [], skipped: [], at: AT, trigger: 'automatic' });

  it('should_name_the_line_the_space_went_past', async () => {
    await mailer.automaticCleanup(alice.username, report);

    const [mail] = await outbox.listRecent(10);
    expect(mail?.body).toContain('Ta seedbox avait dépassé 90 % de ton espace.');
  });

  it('should_name_the_line_the_space_went_past_in_english', async () => {
    await credentials.save({ username: alice.username, role: 'user', language: Language.en }, AT);

    await mailer.automaticCleanup(alice.username, report);

    const [mail] = await outbox.listRecent(10);
    expect(mail?.body).toContain('Your seedbox went past 90 % of your space.');
  });
});
