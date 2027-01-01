import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/infrastructure/logging/logger.js';
import { DiscordChannel } from '../../../src/infrastructure/notifications/DiscordChannel.js';
import { MultiChannelNotifier } from '../../../src/infrastructure/notifications/MultiChannelNotifier.js';
import { NtfyChannel } from '../../../src/infrastructure/notifications/NtfyChannel.js';
import { OutboxEmailChannel } from '../../../src/infrastructure/notifications/OutboxEmailChannel.js';
import { InMemoryMailOutbox } from '../../../src/infrastructure/persistence/InMemoryMailOutbox.js';
import { InMemoryPortalCredentialsRepository } from '../../../src/infrastructure/persistence/InMemoryPortalCredentialsRepository.js';
import { InMemoryUserRepository } from '../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { NoticesToEveryAdmin } from '../../../src/infrastructure/notifications/NoticesToEveryAdmin.js';
import { OnlyWhatCallsForAnAdmin } from '../../../src/infrastructure/notifications/OnlyWhatCallsForAnAdmin.js';
import { EmailAddress } from '../../../src/domain/user/EmailAddress.js';
import { Username } from '../../../src/domain/user/Username.js';
import { UserBuilder } from '../../builders/UserBuilder.js';
import { formatEvent, type AnyDomainEvent } from '../../../src/infrastructure/notifications/formatEvent.js';

process.env.KOBOX_LOG_LEVEL = 'silent';
const logger = createLogger('test');

interface RecordedFetch {
  readonly url: string;
  readonly init: { method?: string; headers?: Record<string, string>; body?: string };
}

function recordingFetch(status = 200): {
  calls: RecordedFetch[];
  fetch: (url: string, init: RecordedFetch['init']) => Promise<{ ok: boolean; status: number }>;
} {
  const calls: RecordedFetch[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve({ ok: status < 400, status });
    },
  };
}

const NOW_STAMP = '2026-10-27 12:00:00';

const context = {
  box: 'box.example.org',
  portalUrl: 'https://box.example.org',
  at: '2026-10-25 09:12:03',
};

// One of each event: a new one added to the union and not here fails the
// exhaustiveness of formatEvent at compile time, not here.
const EVERY_EVENT: readonly AnyDomainEvent[] = [
  { type: 'UserCreated', username: 'alice' },
  { type: 'UserDeleted', username: 'alice' },
  { type: 'PasswordChanged', username: 'alice' },
  { type: 'UserSuspended', username: 'alice' },
  { type: 'UserResumed', username: 'alice' },
  { type: 'PasswordResetRequested', username: 'alice' },
  { type: 'TrackerDiscovered', host: 'tracker.example.org' },
  { type: 'TrackerDied', host: 'tracker.example.org' },
  { type: 'TrackerCertRenewed', host: 'tracker.example.org', expiresOn: '2027-01-24' },
  {
    type: 'BlocklistsNotUpdating',
    lists: [{ author: 'bluetack', name: 'level1', since: '2026-10-31 23:00:00', reason: 'server answered 503' }],
  },
  { type: 'FairUseBreached', username: 'alice', metric: 'egress', observedBps: 90_000_000, limitBps: 50_000_000 },
  { type: 'AbnormalAuthRate', username: 'alice', perHour: 82, limitPerHour: 30 },
  { type: 'AuthRateRecovered', username: 'alice' },
  { type: 'ServiceUnhealthy', username: 'alice', detail: 'rtorrent-alice is not running' },
  { type: 'UserThrottled', username: 'alice', rateBps: 5_000_000, observedBps: 80_000_000, limitBps: 50_000_000 },
  { type: 'FairUseRecovered', username: 'alice' },
  { type: 'DynDnsAddressChanged', username: 'alice', host: 'dyn.example.org', oldIp: '203.0.113.9', newIp: '198.51.100.7' },
  { type: 'FirewallApplied', outcome: 'rolled-back' },
  { type: 'SystemUpdatesInstalled', packages: ['libc6', 'openssl'], rebootRequired: true },
  { type: 'SystemUpdatesFailed', errors: ['Installing the upgrades failed!'] },
  { type: 'SystemUpdatesStalled', lastRunAt: '2026-12-23 04:30:05' },
  { type: 'KoboxUpgraded', from: 'aaaaaaaaaaaa', to: 'bbbbbbbbbbbb' },
  { type: 'KoboxUpgradeHeldBack', reason: 'ci-not-passed', sha: 'bbbbbbbbbbbb' },
  { type: 'WeeklyMaintenanceStopped', step: 'install', detail: 'nginx -t failed' },
  { type: 'WeeklyMaintenanceSkipped', reason: 'a-job-was-running' },
  { type: 'BoxRestarted', problems: [] },
  {
    type: 'KoboxUpgradeRolledBack',
    from: 'aaaaaaaaaaaa',
    to: 'bbbbbbbbbbbb',
    problems: ['rTorrent restarted 8 times for alice while KoBox watched'],
  },
];

describe('formatEvent', () => {
  it.each(EVERY_EVENT.map((event) => [event.type, event] as const))(
    'should_say_what_happened_when_and_where_for_%s',
    (type, event) => {
      const formatted = formatEvent(event, context);

      // a sentence, not the bare name of the event
      expect(formatted.title).not.toContain(type);
      expect(formatted.body).not.toBe(type);
      expect(formatted.body.split('\n').length).toBeGreaterThan(3);
      expect(formatted.body).toContain('2026-10-25 09:12:03 UTC');
      expect(formatted.body).toContain('box.example.org');
      expect(formatted.body).toMatch(/https:\/\/box\.example\.org\/\S+/);
    },
  );

  it('should_send_an_admin_to_the_page_of_the_member_concerned', () => {
    const formatted = formatEvent({ type: 'UserSuspended', username: 'alice' }, context);

    expect(formatted.title).toBe('[box.example.org] Member suspended: alice');
    expect(formatted.body).toContain('https://box.example.org/admin/users/alice');
  });

  it('should_tell_what_a_password_change_took_with_it', () => {
    const body = formatEvent({ type: 'PasswordChanged', username: 'alice' }, context).body;

    expect(body).toContain('portal, SFTP, Samba and Nextcloud');
    // the app token goes with the old password: Sonarr and Radarr need a new one
    expect(body).toContain('app token');
  });

  it('should_say_who_asked_for_a_new_password_and_what_to_do_if_it_was_not_them', () => {
    const formatted = formatEvent({ type: 'PasswordResetRequested', username: 'alice' }, context);
    expect(formatted.title).toContain('alice');
    expect(formatted.body).toContain('suspend');
  });

  it('should_give_fair_use_incidents_high_priority', () => {
    const formatted = formatEvent(
      { type: 'AbnormalAuthRate', username: 'user-h', perHour: 82, limitPerHour: 30 },
      context,
    );
    expect(formatted.priority).toBe('high');
    expect(formatted.title).toContain('user-h');
    expect(formatted.body).toContain('82');
    expect(formatted.body).toContain('30');
    expect(formatted.body).toContain('Their bandwidth is left alone');
  });

  it('should_keep_routine_events_at_default_priority', () => {
    const formatted = formatEvent({ type: 'UserCreated', username: 'alice' }, context);
    expect(formatted.priority).toBe('default');
    expect(formatted.title).toContain('alice');
  });

  // one message for a whole outage: every stuck list, since when, and why
  it('should_name_every_stuck_blocklist_with_since_when_and_why', () => {
    const formatted = formatEvent(
      {
        type: 'BlocklistsNotUpdating',
        lists: [
          { author: 'Bluetack', name: 'level1', since: '2026-10-31 23:00:00', reason: 'server answered 503' },
          { author: 'I-Blocklist', name: 'Japan', since: '2026-10-31 23:00:00', reason: 'timed out after 30 s' },
        ],
      },
      context,
    );

    expect(formatted.title).toContain('2 blocklists have not updated for a day');
    expect(formatted.body).toContain('Bluetack/level1: failing since 2026-10-31 23:00 UTC (server answered 503)');
    expect(formatted.body).toContain('I-Blocklist/Japan: failing since 2026-10-31 23:00 UTC (timed out after 30 s)');
  });

  it('should_say_a_crashing_rtorrent_ran_out_of_space_and_that_a_restart_will_not_mend_it', () => {
    const allowance = 400 * 1024 ** 3;
    const formatted = formatEvent(
      {
        type: 'ServiceUnhealthy',
        username: 'alice',
        detail: 'rtorrent keeps crashing',
        restarts: 224,
        fullSpace: { usedBytes: allowance, allowanceBytes: allowance },
      },
      context,
    );

    expect(formatted.title).toBe('[box.example.org] rTorrent keeps crashing for alice');
    expect(formatted.body).toContain('systemd restarted it on its own 224 times');
    expect(formatted.body).toContain('Their space is full: 400 GiB used of 400 GiB.');
    expect(formatted.body).toContain(
      'What to do: Restarting it will not help. Free some of their space, or raise their allowance on their page.',
    );
    expect(formatted.body).toContain('https://box.example.org/admin/users/alice');
  });

  it('should_tell_an_admin_whose_downloads_were_paused_and_what_frees_them', () => {
    const formatted = formatEvent(
      {
        type: 'DownloadsPausedForFullSpace',
        username: 'alice',
        paused: 7,
        usedBytes: 381 * 1024 ** 3,
        allowanceBytes: 400 * 1024 ** 3,
      },
      context,
    );

    expect(formatted.title).toBe('[box.example.org] Downloads paused for alice: space full');
    expect(formatted.body).toContain('KoBox paused 7 downloads of alice');
    expect(formatted.body).toContain('Their space is full: 381 GiB used of 400 GiB.');
    expect(formatted.body).toContain(
      'What to do: Nothing if they clean up: their downloads start again once they are back under 90 %. Raise their allowance on their page if they need more room.',
    );
    expect(formatted.body).toContain('https://box.example.org/admin/users/alice');
  });

  it('should_send_an_admin_to_the_log_of_an_rtorrent_crashing_with_room_left', () => {
    const formatted = formatEvent(
      { type: 'ServiceUnhealthy', username: 'alice', detail: 'rtorrent keeps crashing', restarts: 3 },
      context,
    );

    expect(formatted.body).toContain('systemd restarted it on its own 3 times');
    expect(formatted.body).toContain(
      'What to do: Read its log on the health page: restarting it by hand will not stop a crash it keeps running into.',
    );
  });

  it('should_describe_a_throttle_with_its_rate_and_what_called_for_it', () => {
    const formatted = formatEvent(
      { type: 'UserThrottled', username: 'user-h', rateBps: 5_000_000, observedBps: 80_000_000, limitBps: 50_000_000 },
      context,
    );
    expect(formatted.priority).toBe('high');
    expect(formatted.body).toContain('80 Mbit/s');
    expect(formatted.body).toContain('50 Mbit/s');
    expect(formatted.body).toContain('to 5 Mbit/s');
  });
});

describe('NtfyChannel', () => {
  it('should_post_the_body_with_title_and_priority_headers', async () => {
    const { calls, fetch } = recordingFetch();
    const channel = new NtfyChannel(fetch, 'https://ntfy.example.net/kobox');

    await channel.send({ title: 'KoBox: alert', body: 'details', priority: 'high' });

    expect(calls[0]?.url).toBe('https://ntfy.example.net/kobox');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.headers?.Title).toBe('KoBox: alert');
    expect(calls[0]?.init.headers?.Priority).toBe('high');
    expect(calls[0]?.init.body).toBe('details');
  });

  it('should_throw_on_a_non_2xx_answer', async () => {
    const { fetch } = recordingFetch(500);
    const channel = new NtfyChannel(fetch, 'https://ntfy.example.net/kobox');
    await expect(
      channel.send({ title: 't', body: 'b', priority: 'default' }),
    ).rejects.toThrow('500');
  });
});

describe('DiscordChannel', () => {
  it('should_post_the_webhook_json', async () => {
    const { calls, fetch } = recordingFetch();
    const channel = new DiscordChannel(fetch, 'https://discord.example.net/api/webhooks/x/y');

    await channel.send({ title: 'KoBox: alert', body: 'details', priority: 'high' });

    expect(calls[0]?.init.headers?.['Content-Type']).toBe('application/json');
    expect(JSON.parse(calls[0]?.init.body ?? '{}')).toEqual({
      content: '**KoBox: alert**\ndetails',
    });
  });
});

describe('OutboxEmailChannel', () => {
  it('should_enqueue_a_pending_outbox_row_instead_of_sending', async () => {
    const outbox = new InMemoryMailOutbox();
    const channel = new OutboxEmailChannel(outbox, 'admin@example.org', () => '2026-07-25 10:00:00');

    await channel.send({ title: 'KoBox: alert', body: 'details', priority: 'high' });

    const rows = await outbox.listRecent(10);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('pending');
    expect(rows[0]?.recipient).toBe('admin@example.org');
    expect(rows[0]?.subject).toBe('KoBox: alert');
    expect(rows[0]?.body).toBe('details');
    expect(rows[0]?.nextAttemptAt).toBe('2026-07-25 10:00:00');
  });
});

describe('MultiChannelNotifier', () => {
  it('should_fan_out_every_event_to_every_channel', async () => {
    const ntfy = recordingFetch();
    const discord = recordingFetch();
    const outbox = new InMemoryMailOutbox();
    const notifier = new MultiChannelNotifier(
      [
        new NtfyChannel(ntfy.fetch, 'https://ntfy.example.net/kobox'),
        new DiscordChannel(discord.fetch, 'https://discord.example.net/api/webhooks/x/y'),
        new OutboxEmailChannel(outbox, 'admin@example.org', () => NOW_STAMP),
      ],
      logger,
      () => Promise.resolve(context),
    );

    await notifier.notify({ type: 'AbnormalAuthRate', username: 'user-h', perHour: 82, limitPerHour: 30 });

    expect(ntfy.calls).toHaveLength(1);
    expect(discord.calls).toHaveLength(1);
    expect(await outbox.listRecent(10)).toHaveLength(1);
  });

  it('should_never_let_one_failing_channel_break_the_others_or_the_caller', async () => {
    const failing = new NtfyChannel(() => Promise.reject(new Error('down')), 'https://x.example');
    const discord = recordingFetch();
    const notifier = new MultiChannelNotifier(
      [failing, new DiscordChannel(discord.fetch, 'https://discord.example.net/api/webhooks/x/y')],
      logger,
      () => Promise.resolve(context),
    );

    await expect(
      notifier.notify({ type: 'UserCreated', username: 'alice' }),
    ).resolves.toBeUndefined();
    expect(discord.calls).toHaveLength(1);
  });
});

describe('OnlyWhatCallsForAnAdmin', () => {
  function filtered() {
    const passed: AnyDomainEvent[] = [];
    const toTheOperator: AnyDomainEvent[] = [];
    const notifier = new OnlyWhatCallsForAnAdmin(
      { notify: (event) => Promise.resolve(void passed.push(event)) },
      logger,
      { notify: (event) => Promise.resolve(void toTheOperator.push(event)) },
    );
    return { notifier, passed, toTheOperator };
  }

  // the operator asked to hear of every night's updates; a mail to every
  // admin each night would bury the ones that call for them
  it('should_tell_the_operator_alone_what_went_in_overnight', async () => {
    const { notifier, passed, toTheOperator } = filtered();

    await notifier.notify({ type: 'SystemUpdatesInstalled', packages: ['libc6'], rebootRequired: false });

    expect(passed).toEqual([]);
    expect(toTheOperator.map((event) => event.type)).toEqual(['SystemUpdatesInstalled']);
  });

  it('should_pass_on_what_an_admin_has_to_act_on', async () => {
    const { notifier, passed } = filtered();

    await notifier.notify({ type: 'TrackerDied', host: 'tracker.example.org' });

    expect(passed.map((event) => event.type)).toEqual(['TrackerDied']);
  });

  // a firewall applied, a member who joined, a throttle that lifted: the
  // mailbox filled with these and the urgent ones drowned
  it('should_keep_what_went_fine_or_mended_itself_out_of_every_channel', async () => {
    const { notifier, passed } = filtered();

    await notifier.notify({ type: 'FirewallApplied', outcome: 'applied' });
    await notifier.notify({ type: 'UserCreated', username: 'alice' });
    await notifier.notify({ type: 'FairUseRecovered', username: 'alice' });

    expect(passed).toEqual([]);
  });
});

describe('NoticesToEveryAdmin', () => {
  async function world() {
    const users = new InMemoryUserRepository();
    const credentials = new InMemoryPortalCredentialsRepository();
    for (const [name, role] of [
      ['boss', 'admin'],
      ['guigui', 'admin'],
      ['alice', 'user'],
    ] as const) {
      await users.save(new UserBuilder().withUsername(name).withEmail(`${name}@example.org`).build());
      await credentials.save({ username: Username.parse(name), role }, NOW_STAMP);
    }
    const outbox = new InMemoryMailOutbox();
    const operator: AnyDomainEvent[] = [];
    const notifier = new NoticesToEveryAdmin({
      operator: { notify: (event) => Promise.resolve(void operator.push(event)) },
      users,
      credentials,
      outbox,
      context: () => Promise.resolve(context),
      now: () => NOW_STAMP,
      // the operator's alert address already gets everything
      alreadyMailed: EmailAddress.parse('boss@example.org'),
    });
    return { notifier, outbox, operator };
  }

  // what calls for an admin reaches every admin, not only whoever set the
  // box's alert address up
  it('should_mail_every_admin_and_tell_the_operator_channels', async () => {
    const { notifier, outbox, operator } = await world();

    await notifier.notify({ type: 'TrackerDied', host: 'tracker.example.org' });

    const mails = await outbox.listRecent(10);
    expect(mails.map((mail) => mail.recipient)).toEqual(['guigui@example.org']);
    expect(mails[0]?.subject).toContain('tracker.example.org');
    expect(operator.map((event) => event.type)).toEqual(['TrackerDied']);
  });
});

describe('the nightly upgrades in a notice', () => {
  it('should_name_what_was_installed_and_the_restart_it_awaits', () => {
    const formatted = formatEvent(
      { type: 'SystemUpdatesInstalled', packages: ['libc6', 'openssl'], rebootRequired: true },
      context,
    );

    expect(formatted.title).toContain('2 system updates installed overnight');
    expect(formatted.body).toContain('libc6, openssl');
    expect(formatted.body).toContain('A restart is needed');
    expect(formatted.priority).toBe('default');
  });

  it('should_hand_over_the_errors_of_a_failed_night', () => {
    const formatted = formatEvent(
      { type: 'SystemUpdatesFailed', errors: ['Installing the upgrades failed!', 'error message: dpkg was interrupted'] },
      context,
    );

    expect(formatted.title).toContain('The system updates failed overnight');
    expect(formatted.body).toContain('error message: dpkg was interrupted');
    expect(formatted.priority).toBe('high');
  });
});

describe('the Tuesday window in a notice', () => {
  it('should_name_the_release_kobox_moved_to', () => {
    const formatted = formatEvent({ type: 'KoboxUpgraded', from: 'aaaaaaaaaaaaaaaa', to: 'bbbbbbbbbbbbbbbb' }, context);

    expect(formatted.title).toContain('KoBox upgraded to bbbbbbbb');
    expect(formatted.body).toContain('aaaaaaaa');
  });

  it('should_say_kobox_went_back_and_what_the_new_release_broke', () => {
    const formatted = formatEvent(
      {
        type: 'KoboxUpgradeRolledBack',
        from: 'aaaaaaaaaaaaaaaa',
        to: 'bbbbbbbbbbbbbbbb',
        problems: ['rTorrent restarted 8 times for alice while KoBox watched'],
      },
      context,
    );

    expect(formatted.title).toContain('KoBox went back to aaaaaaaa');
    expect(formatted.body).toContain('bbbbbbbb');
    expect(formatted.body).toContain('rTorrent restarted 8 times for alice while KoBox watched');
    expect(formatted.priority).toBe('high');
  });

  it('should_say_why_the_newest_release_could_not_be_looked_up', () => {
    const formatted = formatEvent(
      { type: 'KoboxUpgradeHeldBack', reason: 'release-unknown', detail: 'GitHub answered 503' },
      context,
    );

    expect(formatted.title).toContain('KoBox could not look up its newest release');
    expect(formatted.body).toContain('GitHub answered 503');
  });

  it('should_say_where_a_failed_window_stopped_and_that_the_box_did_not_restart', () => {
    const formatted = formatEvent(
      { type: 'WeeklyMaintenanceStopped', step: 'install', detail: 'nginx -t failed' },
      context,
    );

    expect(formatted.title).toContain('The Tuesday maintenance stopped at the install');
    expect(formatted.body).toContain('nginx -t failed');
    expect(formatted.body).toContain('The box was not restarted');
    expect(formatted.priority).toBe('high');
  });

  it('should_list_what_did_not_come_back_after_a_restart', () => {
    const formatted = formatEvent(
      { type: 'BoxRestarted', problems: ['rTorrent is not running for alice'] },
      context,
    );

    expect(formatted.title).toContain('The box restarted with 1 problem');
    expect(formatted.body).toContain('rTorrent is not running for alice');
    expect(formatted.priority).toBe('high');
  });
});

