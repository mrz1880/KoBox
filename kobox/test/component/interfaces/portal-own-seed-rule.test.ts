import { beforeEach, describe, expect, it } from 'vitest';
import { SeedRule } from '../../../src/domain/space/SeedRule.js';
import { Label } from '../../../src/domain/torrent/Label.js';
import { Username } from '../../../src/domain/user/Username.js';
import { buildPortalWorld, form, loginAs, type AgentSession, type PortalWorld } from './portalWorld.js';

const alice = Username.parse('alice');

let world: PortalWorld;
let member: AgentSession;

beforeEach(async () => {
  world = await buildPortalWorld();
  member = await loginAs(world, 'alice');
});

async function accountOf(language = 'en'): Promise<string> {
  const response = await world.server.inject({
    method: 'GET',
    url: '/access',
    headers: { cookie: member.cookie, 'accept-language': language },
  });
  return response.body;
}

function choiceOf(body: string): string | undefined {
  return /name="rule" value="(\w+)" checked/.exec(body)?.[1];
}

// the value a field of the rule form starts from
function fieldValue(body: string, name: string): string | undefined {
  return new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(body)?.[1];
}

async function submit(
  fields: Record<string, string>,
  language = 'en',
  url = '/access/seed-rule',
): Promise<{ readonly status: number; readonly flash: string | null }> {
  const response = await world.server.inject({
    method: 'POST',
    url,
    headers: {
      cookie: member.cookie,
      'accept-language': language,
      'content-type': 'application/x-www-form-urlencoded',
    },
    payload: form(fields),
  });
  const location = new URL(response.headers.location ?? '/', 'https://box.example.org');
  return { status: response.statusCode, flash: location.searchParams.get('flash') };
}

describe('my cleanup rule in My account', () => {
  it('should_keep_a_member_on_the_box_rule_and_say_what_it_asks', async () => {
    const body = await accountOf();

    expect(body).toContain('<form class="card" method="post" action="/access/seed-rule">');
    expect(choiceOf(body)).toBe('box');
    expect(body).toContain('Use the box rule (ratio 2.0, 7 days)');
  });

  it('should_start_the_fields_from_the_box_rule_while_the_member_keeps_it', async () => {
    const body = await accountOf();

    expect(fieldValue(body, 'days')).toBe('7');
    expect(fieldValue(body, 'ratio')).toBe('2');
  });

  it('should_tick_the_rule_the_member_set_and_show_it_without_a_ratio', async () => {
    await world.spacePreferences.chooseSeedRule(alice, {
      kind: 'own',
      rule: SeedRule.of({ days: 14 }),
    });

    const body = await accountOf();

    expect(choiceOf(body)).toBe('own');
    expect(fieldValue(body, 'days')).toBe('14');
    expect(fieldValue(body, 'ratio')).toBe('');
  });

  // their tracker accounts carry the risk, and it is their call
  it('should_warn_that_a_low_ratio_can_cost_a_private_tracker_account', async () => {
    expect(await accountOf()).toContain(
      'A low ratio can cost you your account on a private tracker. It is your call.',
    );
  });
});

describe('setting my cleanup rule', () => {
  it('should_hand_a_rule_on_days_alone_to_the_worker_for_the_session_member', async () => {
    const sent = await submit({ _csrf: member.csrf, rule: 'own', days: '14', ratio: '' });

    expect(sent.status).toBe(303);
    expect(sent.flash).toBe('Saved. The next hourly pass applies it.');
    expect(world.queue.jobs).toEqual([
      { type: 'set-own-seed-rule', payload: { username: 'alice', rule: { ratio: null, days: 14 } } },
    ]);
  });

  it('should_hand_a_rule_with_a_ratio_to_the_worker', async () => {
    await submit({ _csrf: member.csrf, rule: 'own', days: '10', ratio: '1.5' });

    expect(world.queue.jobs).toEqual([
      { type: 'set-own-seed-rule', payload: { username: 'alice', rule: { ratio: 1.5, days: 10 } } },
    ]);
  });

  // the fields still hold numbers: keeping the box rule ignores them
  it('should_take_the_member_back_to_the_box_rule', async () => {
    const sent = await submit({ _csrf: member.csrf, rule: 'box', days: '14', ratio: '' });

    expect(sent.status).toBe(303);
    expect(world.queue.jobs).toEqual([
      { type: 'set-own-seed-rule', payload: { username: 'alice', rule: null } },
    ]);
  });

  it.each([
    { days: '0', ratio: '' },
    { days: '', ratio: '' },
    { days: '366', ratio: '' },
    { days: '1.5', ratio: '' },
    { days: '14', ratio: '0.05' },
    { days: '14', ratio: 'lots' },
  ])('should_refuse_a_rule_out_of_bounds_without_enqueueing_%o', async (fields) => {
    const sent = await submit({ _csrf: member.csrf, rule: 'own', ...fields });

    expect(sent.status).toBe(303);
    expect(sent.flash).toBe(
      'Nothing was saved: the days go from 1 to 365, the ratio, when you set one, from 0.1 to 100.',
    );
    expect(world.queue.jobs).toEqual([]);
  });

  it('should_refuse_a_choice_the_page_does_not_offer_without_enqueueing', async () => {
    const sent = await submit({ _csrf: member.csrf, rule: 'nobody', days: '14', ratio: '' });

    expect(sent.status).toBe(400);
    expect(world.queue.jobs).toEqual([]);
  });

  it('should_require_csrf_to_change_it', async () => {
    const sent = await submit({ rule: 'own', days: '14', ratio: '' });

    expect(sent.status).toBe(403);
    expect(world.queue.jobs).toEqual([]);
  });
});

describe('the most days a torrent is kept', () => {
  it('should_hand_the_most_days_kept_to_the_worker_with_the_rule', async () => {
    await submit({ _csrf: member.csrf, rule: 'own', days: '1', ratio: '2', atMostDays: '60' });

    expect(world.queue.jobs).toEqual([
      {
        type: 'set-own-seed-rule',
        payload: { username: 'alice', rule: { ratio: 2, days: 1, atMostDays: 60 } },
      },
    ]);
  });

  it('should_refuse_most_days_kept_below_the_days_asked_without_enqueueing', async () => {
    const sent = await submit({ _csrf: member.csrf, rule: 'own', days: '30', ratio: '', atMostDays: '20' });

    expect(sent.flash).toBe('Nothing was saved: a torrent is kept at most from the days asked to 365 days.');
    expect(world.queue.jobs).toEqual([]);
  });

  it('should_show_the_most_days_the_member_keeps_a_torrent', async () => {
    await world.spacePreferences.chooseSeedRule(alice, {
      kind: 'own',
      rule: SeedRule.of({ ratio: 2, days: 1, atMostDays: 60 }),
    });

    expect(fieldValue(await accountOf(), 'atMostDays')).toBe('60');
  });
});

describe('folders set apart from my rule', () => {
  const films = Label.parse('films');

  it('should_offer_to_set_apart_a_folder_of_the_member', async () => {
    const body = await accountOf();

    expect(body).toContain('<form class="card" method="post" action="/access/seed-rule/folders">');
    expect(body).toContain('<option value="films">films</option>');
  });

  it('should_hand_a_folder_and_its_rule_to_the_worker_for_the_session_member', async () => {
    const sent = await submit(
      { _csrf: member.csrf, label: 'films', days: '30', ratio: '', atMostDays: '' },
      'en',
      '/access/seed-rule/folders',
    );

    expect(sent.status).toBe(303);
    expect(sent.flash).toBe('Saved. The next hourly pass applies it.');
    expect(world.queue.jobs).toEqual([
      {
        type: 'set-folder-seed-rule',
        payload: { username: 'alice', label: 'films', rule: { ratio: null, days: 30 } },
      },
    ]);
  });

  it('should_hand_a_folder_sonarr_or_radarr_feeds_to_the_worker', async () => {
    await submit(
      { _csrf: member.csrf, label: 'films', days: '30', ratio: '', atMostDays: '', feed: 'importer' },
      'en',
      '/access/seed-rule/folders',
    );

    expect(world.queue.jobs).toEqual([
      {
        type: 'set-folder-seed-rule',
        payload: { username: 'alice', label: 'films', rule: { ratio: null, days: 30 }, feed: 'importer' },
      },
    ]);
  });

  it('should_refuse_a_folder_name_that_could_not_be_a_folder_without_enqueueing', async () => {
    const sent = await submit(
      { _csrf: member.csrf, label: '../etc', days: '30', ratio: '', atMostDays: '' },
      'en',
      '/access/seed-rule/folders',
    );

    expect(sent.status).toBe(400);
    expect(world.queue.jobs).toEqual([]);
  });

  it('should_list_a_folder_set_apart_with_its_rule_and_a_way_back', async () => {
    await world.spacePreferences.setFolderSeedRule(alice, { label: films, rule: SeedRule.of({ days: 30 }) });

    const body = await accountOf();

    expect(body).toContain('films: 30 days');
    expect(body).toContain('action="/access/seed-rule/folders/remove"');
  });

  it('should_offer_to_wait_for_sonarr_or_radarr_before_deleting_from_a_folder', async () => {
    const body = await accountOf();

    expect(body).toContain('<input type="checkbox" name="feed" value="importer">');
  });

  it('should_say_a_folder_waits_for_sonarr_or_radarr_and_which_label_they_set', async () => {
    await world.spacePreferences.setFolderSeedRule(alice, {
      label: films,
      rule: SeedRule.of({ days: 30 }),
      feed: 'importer',
    });

    const body = await accountOf();

    expect(body).toContain('films: 30 days, once Sonarr or Radarr has imported it (label films-imported)');
  });

  it('should_hand_a_folder_back_to_the_usual_rule_to_the_worker', async () => {
    const sent = await submit(
      { _csrf: member.csrf, label: 'films' },
      'en',
      '/access/seed-rule/folders/remove',
    );

    expect(sent.status).toBe(303);
    expect(world.queue.jobs).toEqual([
      { type: 'remove-folder-seed-rule', payload: { username: 'alice', label: 'films' } },
    ]);
  });

  it('should_require_csrf_to_set_a_folder_apart', async () => {
    const sent = await submit({ label: 'films', days: '30', ratio: '', atMostDays: '' }, 'en', '/access/seed-rule/folders');

    expect(sent.status).toBe(403);
    expect(world.queue.jobs).toEqual([]);
  });
});

describe('my cleanup rule in French', () => {
  it('should_offer_it_in_french', async () => {
    const body = await accountOf('fr-FR');

    expect(body).toContain('Ma règle de nettoyage');
    expect(body).toContain('Suivre la règle de la box (ratio 2,0, 7 jours)');
    expect(body).toContain('Ma propre règle');
    expect(body).toContain(
      'Un ratio bas peut vous coûter votre compte sur un tracker privé. C’est votre choix.',
    );
  });

  it.each([
    [{ days: '14', ratio: '' }, 'Enregistré. Le prochain passage horaire l’applique.'],
    [
      { days: '0', ratio: '' },
      'Rien n’a été enregistré : les jours vont de 1 à 365, le ratio, si vous en indiquez un, de 0,1 à 100.',
    ],
  ])('should_confirm_or_refuse_in_the_members_language_%o', async (fields, french) => {
    const sent = await submit({ _csrf: member.csrf, rule: 'own', ...fields }, 'fr-FR');

    expect(sent.flash).toBe(french);
  });
});
