import { beforeEach, describe, expect, it } from 'vitest';
import { AnnounceRestart } from '../../../../src/application/maintenance/AnnounceRestart.js';
import { InMemoryMailOutbox } from '../../../../src/infrastructure/persistence/InMemoryMailOutbox.js';
import { InMemoryPortalCredentialsRepository } from '../../../../src/infrastructure/persistence/InMemoryPortalCredentialsRepository.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { aUser } from '../../../builders/UserBuilder.js';
import { Language } from '../../../../src/domain/portal/Language.js';
import { Username } from '../../../../src/domain/user/Username.js';

const MONDAY = '2026-12-28';

class Box {
  rebootRequired = true;
  announcedFor: string | undefined;
  readonly users = new InMemoryUserRepository();
  readonly credentials = new InMemoryPortalCredentialsRepository();
  readonly outbox = new InMemoryMailOutbox();
}

function announce(box: Box): Promise<void> {
  return new AnnounceRestart({
    reboot: { required: () => Promise.resolve(box.rebootRequired) },
    users: box.users,
    credentials: box.credentials,
    outbox: box.outbox,
    announcements: {
      announcedFor: () => Promise.resolve(box.announcedFor),
      record: (day: string) => {
        box.announcedFor = day;
        return Promise.resolve();
      },
    },
    today: () => MONDAY,
    clock: () => '2026-12-28 17:00:00',
  }).execute();
}

let box: Box;

beforeEach(async () => {
  box = new Box();
  await box.users.save(aUser().withUsername('alice').withEmail('alice@example.org').build());
});

describe('announcing the Tuesday restart', () => {
  it('should_tell_every_member_the_box_restarts_tomorrow_morning', async () => {
    await announce(box);

    const mails = await box.outbox.listRecent(10);
    expect(mails.map((mail) => mail.recipient)).toEqual(['alice@example.org']);
    expect(mails[0]?.subject).toBe('La seedbox redémarre demain matin vers 5 h');
    expect(mails[0]?.body).toContain('mardi 29 décembre');
    expect(box.announcedFor).toBe('2026-12-29');
  });

  it('should_say_nothing_when_no_restart_is_awaited', async () => {
    box.rebootRequired = false;

    await announce(box);

    expect(await box.outbox.listRecent(10)).toEqual([]);
    expect(box.announcedFor).toBeUndefined();
  });

  // a suspended member has nothing running here to lose
  it('should_leave_a_suspended_member_out', async () => {
    await box.users.save(aUser().withUsername('bob').withEmail('bob@example.org').suspended());

    await announce(box);

    expect((await box.outbox.listRecent(10)).map((mail) => mail.recipient)).toEqual(['alice@example.org']);
  });

  it('should_write_to_each_member_in_the_language_they_chose', async () => {
    await box.credentials.save(
      { username: Username.parse('alice'), role: 'user', language: Language.parse('en') },
      '2026-12-28 17:00:00',
    );

    await announce(box);

    const [mail] = await box.outbox.listRecent(10);
    expect(mail?.subject).toBe('The seedbox restarts tomorrow around 5 am');
    expect(mail?.body).toContain('Tuesday 29 December');
  });
});

