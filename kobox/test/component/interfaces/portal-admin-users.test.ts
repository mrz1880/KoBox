import { beforeEach, describe, expect, it } from 'vitest';
import { CleanupCandidate } from '../../../src/domain/space/CleanupCandidate.js';
import { SeedRule } from '../../../src/domain/space/SeedRule.js';
import { SeedRules } from '../../../src/domain/space/SeedRules.js';
import { InfoHash } from '../../../src/domain/torrent/InfoHash.js';
import { Quota } from '../../../src/domain/user/Quota.js';
import { Username } from '../../../src/domain/user/Username.js';
import { UserBuilder } from '../../builders/UserBuilder.js';
import { NOW, buildPortalWorld, form, loginAs, type AgentSession, type PortalWorld } from './portalWorld.js';

let world: PortalWorld;
let admin: AgentSession;
let user: AgentSession;

beforeEach(async () => {
  world = await buildPortalWorld();
  admin = await loginAs(world, 'boss');
  user = await loginAs(world, 'alice');
});

describe('admin users list', () => {
  it('should_refuse_non_admin_sessions', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: user.cookie },
    });

    expect(response.statusCode).toBe(403);
  });

  it('should_list_users_with_status_for_admins', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: admin.cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('alice');
    expect(response.body).toContain('boss');
    expect(response.body).toContain('active');
  });

  it('should_show_each_members_role_in_the_list', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: admin.cookie },
    });

    const rowOf = (name: string): string =>
      new RegExp(`<tr>\\s*<td><a href="/admin/users/${name}">[^]*?</tr>`).exec(response.body)?.[0] ?? '';
    expect(rowOf('boss')).toContain('Administrator');
    expect(rowOf('alice')).toContain('Member');
    expect(rowOf('alice')).not.toContain('Administrator');
  });
});

describe('what each member could free', () => {
  const alice = Username.parse('alice');
  const SAMPLED_AT = '2026-07-25 09:20:00';

  function seeded(hash: string, sizeGib: number): CleanupCandidate {
    return CleanupCandidate.restore({
      infoHash: InfoHash.parse(hash.repeat(40)),
      name: `Release.${hash}`,
      size: Quota.gib(sizeGib),
      ratio: 2.4,
      finishedAt: '2026-07-13T08:00:00.000Z',
      path: `/home/alice/rtorrent/complete/Release.${hash}`,
      reason: 'seeded',
    });
  }

  async function rowOf(name: string): Promise<string> {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: admin.cookie },
    });
    return new RegExp(`<tr>\\s*<td><a href="/admin/users/${name}">[^]*?</tr>`).exec(response.body)?.[0] ?? '';
  }

  // Everything the member could clean, not what their proposal would check: a
  // member under 80 % has nothing checked, and the admin would read 0 as
  // "nothing cleanable".
  it('should_show_everything_the_member_could_clean_without_a_delete_button', async () => {
    await world.diskSamples.save({ username: alice, used: Quota.gib(400), sampledAt: SAMPLED_AT });
    await world.cleanupSnapshots.replace(
      alice,
      [seeded('A', 10), seeded('B', 50), seeded('C', 30)],
      SAMPLED_AT,
      SeedRules.of(SeedRule.DEFAULT, []),
    );

    const row = await rowOf('alice');

    expect(row).toContain('<td class="num">90 GiB</td>');
    expect(row).not.toContain('<form');
  });

  it('should_say_a_member_the_hourly_pass_never_judged_is_not_measured_rather_than_nothing_to_free', async () => {
    await world.diskSamples.save({ username: alice, used: Quota.gib(400), sampledAt: SAMPLED_AT });

    const cells = [...(await rowOf('alice')).matchAll(/<td class="num">(.*?)<\/td>/g)].map(
      ([, cell]) => cell,
    );

    // quota, used, free, can be freed, SCGI
    expect(cells[3]).toBe('<span class="muted">not measured</span>');
  });

  // what a member could clean depends on the rule they answer to
  it('should_say_which_members_set_their_own_rule_and_what_it_asks', async () => {
    await world.diskSamples.save({ username: alice, used: Quota.gib(400), sampledAt: SAMPLED_AT });
    await world.cleanupSnapshots.replace(alice, [seeded('A', 10)], SAMPLED_AT, SeedRules.of(SeedRule.DEFAULT, []));
    await world.spacePreferences.chooseSeedRule(alice, {
      kind: 'own',
      rule: SeedRule.of({ days: 14 }),
    });

    expect(await rowOf('alice')).toContain(
      '<td class="num">10 GiB<br><span class="muted">own rule: 14 days</span></td>',
    );
    expect(await rowOf('boss')).not.toContain('own rule');
  });

  it('should_say_the_ratio_a_members_own_rule_asks', async () => {
    await world.spacePreferences.chooseSeedRule(alice, {
      kind: 'own',
      rule: SeedRule.of({ ratio: 1.5, days: 10 }),
    });

    expect(await rowOf('alice')).toContain(
      '<span class="muted">not measured</span><br><span class="muted">own rule: ratio 1.5, 10 days</span>',
    );
  });

  it('should_say_a_members_own_rule_in_french', async () => {
    await world.spacePreferences.chooseSeedRule(alice, {
      kind: 'own',
      rule: SeedRule.of({ ratio: 1.5, days: 1 }),
    });

    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: admin.cookie, 'accept-language': 'fr-FR' },
    });

    expect(response.body).toContain('sa propre règle : ratio 1,5, 1 jour');
  });
});

describe('admin user creation', () => {
  it('should_offer_the_plain_member_role_unless_the_admin_picks_otherwise', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('<option value="user" selected>');
  });

  it('should_invite_a_member_and_show_the_admin_their_link_once', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({
        _csrf: admin.csrf,
        username: 'carol',
        email: 'carol@example.org',
        quotaGib: '412',
        role: 'user',
      }),
    });

    expect(response.statusCode).toBe(200);
    const link = /https:\/\/[^"<\s]+\/password-link\/[0-9a-f]+/.exec(response.body)?.[0];
    expect(link, 'the page shows the invitation link').toBeDefined();
    const job = world.queue.jobs.find((j) => j.type === 'create-user');
    if (job?.type === 'create-user') {
      expect(job.payload).toMatchObject({ username: 'carol', role: 'user' });
      // nobody typed a password: the member chooses it
      expect(job.payload).not.toHaveProperty('sealedPassword');
    }
    const mails = await world.outbox.listRecent(10);
    expect(mails.find((mail) => mail.recipient === 'carol@example.org')?.body).toContain(link);
  });

  it('should_reject_invalid_input_without_enqueueing', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({
        _csrf: admin.csrf,
        username: 'Tony Z; rm -rf /',
        email: 'not-an-email',
        quotaGib: '412',
        role: 'user',
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(world.queue.jobs).toHaveLength(0);
  });

  it('should_require_csrf', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({
        username: 'carol',
        email: 'carol@example.org',
        quotaGib: '412',
        role: 'user',
      }),
    });

    expect(response.statusCode).toBe(403);
    expect(world.queue.jobs).toHaveLength(0);
  });

  it('should_refuse_non_admin_creation_attempts', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users',
      headers: { cookie: user.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({
        _csrf: user.csrf,
        username: 'carol',
        email: 'carol@example.org',
        quotaGib: '412',
        role: 'user',
      }),
    });

    expect(response.statusCode).toBe(403);
    expect(world.queue.jobs).toHaveLength(0);
  });
});

describe('admin user lifecycle actions', () => {
  it.each([
    ['suspend', 'suspend-user'],
    ['resume', 'resume-user'],
    ['delete', 'delete-user'],
  ] as const)('should_enqueue_%s_as_a_typed_job', async (action, jobType) => {
    const response = await world.server.inject({
      method: 'POST',
      url: `/admin/users/alice/${action}`,
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf }),
    });

    expect(response.statusCode).toBe(303);
    expect(world.queue.jobs.map((j) => j.type)).toEqual([jobType]);
  });

  it('should_mail_an_active_member_a_reset_link_and_show_it_to_nobody', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/password-link',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf }),
    });

    expect(response.statusCode).toBe(303);
    const [mail] = await world.outbox.listRecent(10);
    expect(mail?.body).toMatch(/\/password-link\/[0-9a-f]+/);
    expect(world.queue.jobs).toHaveLength(0);
  });

  // "Create user" did not say it sent an invitation, nor did the list say who
  // had not followed theirs yet
  it('should_offer_to_invite_a_member_and_say_what_happens_next', async () => {
    const body = (
      await world.server.inject({ method: 'GET', url: '/admin/users', headers: { cookie: admin.cookie } })
    ).body;

    expect(body).toContain('Invite a member');
    expect(body).not.toContain('Create user');
    expect(body).toContain('link to choose their password');
  });

  it('should_list_who_has_not_followed_their_invitation_with_a_way_to_send_it_again', async () => {
    await world.users.save(new UserBuilder().withUsername('dave').withScgiPort(51190).withRtorrentPort(45090).build());
    await world.credentials.save({ username: Username.parse('dave'), role: 'user' }, NOW);

    const body = (
      await world.server.inject({ method: 'GET', url: '/admin/users', headers: { cookie: admin.cookie } })
    ).body;

    const row = /<tr>\s*<td><a href="\/admin\/users\/dave">[\s\S]*?<\/tr>/.exec(body)?.[0] ?? '';
    expect(row).toContain('invited');
    expect(row).toContain('action="/admin/users/dave/password-link"');
  });

  it('should_show_an_invited_member_their_invitation_again', async () => {
    await world.users.save(new UserBuilder().withUsername('dave').withScgiPort(51190).withRtorrentPort(45090).build());
    await world.credentials.save({ username: Username.parse('dave'), role: 'user' }, NOW);

    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/dave/password-link',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf }),
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toMatch(/\/password-link\/[0-9a-f]+/);
  });

  it('should_no_longer_let_an_admin_type_a_members_password', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/password',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, password: 'fresh-password-42' }),
    });

    expect(response.statusCode).toBe(404);
    expect(world.queue.jobs).toHaveLength(0);
  });

  it('should_show_the_user_detail_page', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('alice@example.org');
    expect(response.body).toContain('/admin/users/alice/suspend');
  });

  // seven settings ran down one narrow column, twice the height of the screen
  it('should_lay_the_member_settings_out_as_tiles_that_share_the_width', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('<div class="tiles">');
    expect(response.body.match(/<section class="tile">\s*<h2>/g)).toHaveLength(7);
  });

  // a paragraph of eight lines stood between the title and the members
  it('should_open_the_members_list_on_one_sentence_and_fold_the_rest', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain(
      '<p class="lead">Everyone with an account on the box.</p>\n<details class="explain"><summary>How it works</summary>',
    );
  });

  it('should_404_on_unknown_users_without_leaking', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/ghost',
      headers: { cookie: admin.cookie },
    });

    expect(response.statusCode).toBe(404);
  });
});

describe('admin per-instance settings', () => {
  it('should_let_an_admin_allow_public_trackers_for_one_member', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/public-trackers',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, allowed: 'on' }),
    });

    expect(response.statusCode).toBe(303);
    const job = world.queue.jobs.find((j) => j.type === 'set-allow-public-tracker');
    expect(job?.payload).toMatchObject({ username: 'alice', allowed: true });
  });

  it('should_let_an_admin_take_the_permission_back', async () => {
    // an unchecked box sends no field at all, which is the whole difficulty:
    // "absent" has to mean "off" and not "leave it alone"
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/public-trackers',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf }),
    });

    expect(response.statusCode).toBe(303);
    const job = world.queue.jobs.find((j) => j.type === 'set-allow-public-tracker');
    expect(job?.payload).toMatchObject({ username: 'alice', allowed: false });
  });

  it('should_show_on_the_member_page_where_they_stand_on_public_trackers', async () => {
    // the setting existed as a use case for months with no way to reach it:
    // the control has to be on the page, not just behind the URL
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('/admin/users/alice/public-trackers');
    expect(response.body).toContain('private trackers only');
  });

  it('should_reflect_the_permission_once_it_is_granted', async () => {
    const instance = await world.instances.findByUsername(Username.parse('alice'));
    if (instance === undefined) {
      throw new Error('the world should have provisioned alice');
    }
    await world.instances.save(instance.setAllowPublicTracker(true));

    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('any tracker, public ones included');
    // the box has to come back pre-ticked, or saving the form silently
    // revokes what the admin just granted
    expect(response.body).toContain('name="allowed" checked');
  });

  it('should_let_an_admin_stop_a_member_own_post_download_scripts', async () => {
    // the checkbox is phrased positively ("run them"), the flag is negative
    // ("disabled"): the inversion has to happen once, here, and be pinned
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/finish-scripts',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf }),
    });

    expect(response.statusCode).toBe(303);
    const job = world.queue.jobs.find((j) => j.type === 'set-sync-disabled');
    expect(job?.payload).toMatchObject({ username: 'alice', disabled: true });
  });

  it('should_let_an_admin_move_one_member_quota', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/quota',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, quotaGib: '900' }),
    });

    expect(response.statusCode).toBe(303);
    const job = world.queue.jobs.find((j) => j.type === 'set-user-quota');
    expect(job?.payload).toMatchObject({ username: 'alice', quotaGib: 900 });
  });

  it('should_show_the_allowance_and_what_the_disk_actually_holds', async () => {
    await world.diskSamples.save({
      username: Username.parse('alice'),
      used: Quota.gib(103),
      sampledAt: '2026-08-17 09:00:00',
    });

    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('/admin/users/alice/quota');
    expect(response.body).toContain('103');
  });

  it('should_offer_the_scripts_control_on_the_member_page', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('/admin/users/alice/finish-scripts');
    expect(response.body).toContain('name="run" checked');
  });

  it('should_say_where_the_member_scripts_live', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('<span class="mono">/home/alice/scripts</span>');
  });
});

describe("a member's portal role", () => {
  it('should_let_an_admin_promote_a_member', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/role',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, role: 'admin' }),
    });

    expect(response.statusCode).toBe(303);
    const job = world.queue.jobs.find((j) => j.type === 'set-user-role');
    expect(job?.payload).toEqual({ username: 'alice', role: 'admin' });
  });

  it('should_show_on_the_member_page_which_role_they_hold', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/boss',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('/admin/users/boss/role');
    expect(response.body).toContain('<option value="admin" selected>');
  });

  // the select showed the stored value, user or admin, instead of the role
  it('should_name_each_role_in_the_admins_words_in_the_role_choice', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/boss',
      headers: { cookie: admin.cookie, 'accept-language': 'fr-FR' },
    });

    expect(response.body).toContain('<option value="admin" selected>Administrateur</option>');
    expect(response.body).toContain('<option value="user">Membre</option>');
  });

  it('should_refuse_a_role_the_portal_does_not_know', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/role',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, role: 'superuser' }),
    });

    expect(response.statusCode).toBe(400);
    expect(world.queue.jobs).toHaveLength(0);
  });
});

describe('reusing content already on the box', () => {
  it('should_let_an_admin_choose_what_happens_to_a_duplicate', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/recycling',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, mode: 'hardlink' }),
    });

    expect(response.statusCode).toBe(303);
    const job = world.queue.jobs.find((j) => j.type === 'set-recycling');
    expect(job?.payload).toMatchObject({ username: 'alice', mode: 'hardlink' });
  });

  it('should_refuse_a_mode_that_does_not_exist', async () => {
    const response = await world.server.inject({
      method: 'POST',
      url: '/admin/users/alice/recycling',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, mode: 'symlink' }),
    });

    expect(response.statusCode).toBe(400);
    expect(world.queue.jobs).toHaveLength(0);
  });

  it('should_say_on_the_page_what_sharing_costs_before_it_is_chosen', async () => {
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users/alice',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).toContain('/admin/users/alice/recycling');
    expect(response.body).toContain('quota');
  });
});

describe('the admin console in French', () => {
  // the member's name sits inside these sentences: built as one English string,
  // they never matched the catalogue and stayed English for a French admin
  it.each([
    ['quota', { quotaGib: '50' }, 'alice a maintenant 50 Gio. Personne d’autre n’est concerné.'],
    ['role', { role: 'admin' }, 'alice est maintenant admin sur le portail.'],
    ['public-trackers', { allowed: 'on' }, 'alice peut désormais ajouter des torrents depuis des trackers publics.'],
    ['public-trackers', {}, 'alice revient aux trackers privés uniquement.'],
    ['finish-scripts', { run: 'on' }, 'Les scripts de alice s’exécuteront de nouveau après un téléchargement.'],
    ['finish-scripts', {}, 'Les scripts de alice ne s’exécuteront plus après un téléchargement.'],
  ])('should_confirm_a_%s_change_in_the_admins_language', async (setting, fields, french) => {
    const response = await world.server.inject({
      method: 'POST',
      url: `/admin/users/alice/${setting}`,
      headers: {
        cookie: admin.cookie,
        'accept-language': 'fr-FR,fr;q=0.9',
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: form({ _csrf: admin.csrf, ...fields }),
    });

    const location = new URL(String(response.headers.location), 'https://box.example.org');
    expect(location.searchParams.get('flash')).toBe(french);
  });

  it('should_translate_the_console_for_an_admin_who_asked_for_french', async () => {
    await world.server.inject({
      method: 'POST',
      url: '/access/language',
      headers: { cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form({ _csrf: admin.csrf, language: 'fr' }),
    });
    const french = await loginAs(world, 'boss');

    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: french.cookie },
    });

    expect(response.body).toContain('Inviter un membre');
    expect(response.body).toContain('Réseau et sécurité');
  });

  it('should_render_the_long_explanations_in_english_rather_than_their_key', async () => {
    // a keyed paragraph has no English string to fall back to, so English
    // needs a row of its own or an English admin reads "members.intro"
    const response = await world.server.inject({
      method: 'GET',
      url: '/admin/users',
      headers: { cookie: admin.cookie },
    });

    expect(response.body).not.toContain('members.intro');
    expect(response.body).toContain('Everyone with an account on the box');
  });
});
