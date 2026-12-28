import { beforeEach, describe, expect, it } from 'vitest';
import { Announcer } from '../../../../src/domain/torrent/Announcer.js';
import { InfoHash } from '../../../../src/domain/torrent/InfoHash.js';
import { Label } from '../../../../src/domain/torrent/Label.js';
import type { TorrentMetainfo } from '../../../../src/domain/torrent/ports.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { AddWatchDir } from '../../../../src/application/torrent/AddWatchDir.js';
import { RemoveWatchDir, RenameWatchDir } from '../../../../src/application/torrent/ReshapeWatchDir.js';
import { DeprovisionRtorrentInstance } from '../../../../src/application/torrent/DeprovisionRtorrentInstance.js';
import { HandleTorrentEvent } from '../../../../src/application/torrent/HandleTorrentEvent.js';
import { ProvisionRtorrentInstance } from '../../../../src/application/torrent/ProvisionRtorrentInstance.js';
import { RenderRtorrentConfig } from '../../../../src/application/torrent/RenderRtorrentConfig.js';
import { RenderEveryRtorrentConfig } from '../../../../src/application/torrent/RenderEveryRtorrentConfig.js';
import { SetAllowPublicTracker } from '../../../../src/application/torrent/SetAllowPublicTracker.js';
import { SetSyncDisabled } from '../../../../src/application/torrent/SetSyncDisabled.js';
import { TorrentInstanceNotFoundError } from '../../../../src/application/torrent/errors.js';
import { UserNotFoundError } from '../../../../src/application/user/errors.js';
import { InMemoryTorrentInstanceRepository } from '../../../../src/infrastructure/persistence/InMemoryTorrentInstanceRepository.js';
import { InMemoryTorrentRepository } from '../../../../src/infrastructure/persistence/InMemoryTorrentRepository.js';
import { Torrent } from '../../../../src/domain/torrent/Torrent.js';
import type { ContentRecyclerPort } from '../../../../src/domain/torrent/ports.js';
import { RecyclingMode } from '../../../../src/domain/torrent/RecyclingMode.js';
import { InMemoryMailOutbox } from '../../../../src/infrastructure/persistence/InMemoryMailOutbox.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { FakeAnnouncerSink } from '../../../../src/infrastructure/system/fakes/FakeAnnouncerSink.js';
import { FakeRtorrentConfig } from '../../../../src/infrastructure/system/fakes/FakeRtorrentConfig.js';
import { FakeRtorrentControl } from '../../../../src/infrastructure/system/fakes/FakeRtorrentControl.js';
import { FakeServiceControl } from '../../../../src/infrastructure/system/fakes/FakeServiceControl.js';
import { FakeTorrentMetainfo } from '../../../../src/infrastructure/system/fakes/FakeTorrentMetainfo.js';
import { FakeUserScriptRunner } from '../../../../src/infrastructure/system/fakes/FakeUserScriptRunner.js';
import { FakeWatchDirs } from '../../../../src/infrastructure/system/fakes/FakeWatchDirs.js';
import { FakeFileIndex } from '../../../../src/infrastructure/system/fakes/FakeFileIndex.js';
import { FakeTorrentFiling } from '../../../../src/infrastructure/system/fakes/FakeTorrentFiling.js';
import { loadRtorrentTemplates } from '../../../../src/infrastructure/templates/TemplateProvider.js';
import { aUser } from '../../../builders/UserBuilder.js';

const alice = Username.parse('alice');
const HASH = InfoHash.parse('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0');
const TORRENT_FILE = '/home/alice/rtorrent/torrents/x.torrent';

function metainfo(isPrivate: boolean): TorrentMetainfo {
  return {
    infoHash: HASH,
    name: 'x',
    isPrivate,
    announcers: [Announcer.parse('https://tracker.example.org:2710/announce')],
  };
}

interface Context {
  readonly users: InMemoryUserRepository;
  readonly instances: InMemoryTorrentInstanceRepository;
  readonly torrents: InMemoryTorrentRepository;
  readonly config: FakeRtorrentConfig;
  readonly watchDirs: FakeWatchDirs;
  readonly fileIndex: FakeFileIndex;
  readonly filing: FakeTorrentFiling;
  readonly services: FakeServiceControl;
  readonly meta: FakeTorrentMetainfo;
  readonly control: FakeRtorrentControl;
  readonly scripts: FakeUserScriptRunner;
  readonly announcers: FakeAnnouncerSink;
  readonly provision: ProvisionRtorrentInstance;
  readonly deprovision: DeprovisionRtorrentInstance;
  readonly render: RenderRtorrentConfig;
  readonly addWatchDir: AddWatchDir;
  readonly removeWatchDir: RemoveWatchDir;
  readonly renameWatchDir: RenameWatchDir;
  readonly setSyncDisabled: SetSyncDisabled;
  readonly setAllowPublicTracker: SetAllowPublicTracker;
  readonly handleEvent: HandleTorrentEvent;
  readonly outbox: InMemoryMailOutbox;
  readonly recycler: FakeContentRecycler;
}


// Records what would have been put where, without touching a filesystem.
class FakeContentRecycler implements ContentRecyclerPort {
  readonly replications: { source: string; targetDir: string; mode: string }[] = [];

  replicate(
    source: { readonly tree: string },
    target: { readonly directory: string },
    mode: RecyclingMode,
  ): Promise<void> {
    this.replications.push({ source: source.tree, targetDir: target.directory, mode: mode.value });
    return Promise.resolve();
  }
}

function makeContext(): Context {
  const users = new InMemoryUserRepository();
  const instances = new InMemoryTorrentInstanceRepository();
  const torrents = new InMemoryTorrentRepository();
  const config = new FakeRtorrentConfig();
  const watchDirs = new FakeWatchDirs();
  const fileIndex = new FakeFileIndex();
  const filing = new FakeTorrentFiling();
  const services = new FakeServiceControl();
  const meta = new FakeTorrentMetainfo();
  const control = new FakeRtorrentControl();
  const scripts = new FakeUserScriptRunner();
  const announcers = new FakeAnnouncerSink();
  const outbox = new InMemoryMailOutbox();
  const recycler = new FakeContentRecycler();
  const templates = loadRtorrentTemplates();
  const settings = { koboxBin: '/usr/local/bin/kobox', rtorrentBinary: '/usr/bin/rtorrent' };
  const render = new RenderRtorrentConfig({ instances, config, watchDirs, fileIndex, services, templates, settings });
  return {
    users,
    instances,
    torrents,
    config,
    watchDirs,
    fileIndex,
    filing,
    services,
    meta,
    control,
    scripts,
    announcers,
    provision: new ProvisionRtorrentInstance({
      users,
      instances,
      config,
      watchDirs,
      services,
      templates,
      settings,
    }),
    deprovision: new DeprovisionRtorrentInstance({ instances, torrents, services }),
    render,
    addWatchDir: new AddWatchDir({ instances }),
    removeWatchDir: new RemoveWatchDir({ instances, watchDirs }),
    renameWatchDir: new RenameWatchDir({ instances, watchDirs }),
    setSyncDisabled: new SetSyncDisabled({ instances }),
    setAllowPublicTracker: new SetAllowPublicTracker({ instances }),
    handleEvent: new HandleTorrentEvent({
      instances,
      torrents,
      metainfo: meta,
      control,
      scripts,
      announcers,
      users,
      outbox,
      clock: () => '2026-08-17 12:00:00',
      recycler,
      filing,
      fileIndex,
    }),
    outbox,
    recycler,
  };
}

let c: Context;
beforeEach(async () => {
  c = makeContext();
  await c.users.save(aUser().build()); // alice, scgi 51101, rtorrent 45001
});

describe('ProvisionRtorrentInstance', () => {
  it('should_provision_files_layout_unit_and_start_for_an_active_user', async () => {
    const { changedFiles } = await c.provision.execute({ username: alice });

    expect(changedFiles).toHaveLength(5);
    expect(c.config.contentAt('/home/alice/.rtorrent.rc')).toContain('scgi.open_port = 127.0.0.1:51101');
    expect(c.watchDirs.layoutFor(alice)).toHaveLength(1);
    expect(c.services.unitContentFor(alice)).toContain('User=alice');
    expect(await c.services.isUserServiceRunning(alice)).toBe(true);
    expect((await c.instances.findByUsername(alice))?.scgiPort.value).toBe(51101);
  });

  it('should_be_idempotent_on_rerun', async () => {
    await c.provision.execute({ username: alice });
    const { changedFiles } = await c.provision.execute({ username: alice });

    expect(changedFiles).toHaveLength(0);
    expect(c.services.restartsFor(alice)).toBe(0);
  });

  it('should_install_but_not_start_for_a_suspended_user', async () => {
    await c.users.save((await c.users.findByUsername(alice))!.suspend().user);

    await c.provision.execute({ username: alice });

    expect(c.services.unitContentFor(alice)).toBeDefined();
    expect(await c.services.isUserServiceRunning(alice)).toBe(false);
  });

  it('should_refuse_to_provision_an_unknown_user', async () => {
    await expect(c.provision.execute({ username: Username.parse('ghost') })).rejects.toThrow(
      UserNotFoundError,
    );
  });
});

describe('RenderRtorrentConfig for a new rTorrent build', () => {
  // a new pinned build leaves the config as it was: rTorrent would go on
  // running the old binary until something else restarted it
  it('should_restart_a_running_rtorrent_once_its_unit_starts_another_build', async () => {
    await c.provision.execute({ username: alice });
    const nextBuild = new RenderRtorrentConfig({
      instances: c.instances,
      config: c.config,
      watchDirs: c.watchDirs,
      fileIndex: c.fileIndex,
      services: c.services,
      templates: loadRtorrentTemplates(),
      settings: { koboxBin: '/usr/local/bin/kobox', rtorrentBinary: '/usr/local/lib/kobox-rtorrent/next/bin/rtorrent' },
    });

    const report = await nextBuild.execute({ username: alice });

    expect(report.restarted).toBe(true);
    expect(c.services.restartsFor(alice)).toBe(1);
    expect(c.services.unitContentFor(alice)).toContain('ExecStart=/usr/local/lib/kobox-rtorrent/next/bin/rtorrent');
  });
});

describe('RenderEveryRtorrentConfig', () => {
  const bob = Username.parse('bob');

  async function withBob(): Promise<void> {
    await c.users.save(aUser().withUsername('bob').withEmail('bob@example.org').withScgiPort(51102).withRtorrentPort(45002).build());
  }

  // kobox install placed a new build: every member moves to it with the
  // config written for it, in one restart each
  it('should_render_every_member_s_rtorrent_for_the_build_now_pinned', async () => {
    await withBob();
    await c.provision.execute({ username: alice });
    await c.provision.execute({ username: bob });
    const nextBuild = new RenderRtorrentConfig({
      instances: c.instances,
      config: c.config,
      watchDirs: c.watchDirs,
      fileIndex: c.fileIndex,
      services: c.services,
      templates: loadRtorrentTemplates(),
      settings: { koboxBin: '/usr/local/bin/kobox', rtorrentBinary: '/usr/local/lib/kobox-rtorrent/next/bin/rtorrent' },
    });

    await new RenderEveryRtorrentConfig({ users: c.users, instances: c.instances, render: nextBuild }).execute();

    for (const member of [alice, bob]) {
      expect(c.services.unitContentFor(member)).toContain('/usr/local/lib/kobox-rtorrent/next/bin/rtorrent');
    }
  });

  it('should_leave_out_a_member_with_no_rtorrent', async () => {
    await withBob();
    await c.provision.execute({ username: alice });

    await new RenderEveryRtorrentConfig({ users: c.users, instances: c.instances, render: c.render }).execute();

    expect(c.services.unitContentFor(bob)).toBeUndefined();
  });

  // one member's broken home must not keep the others on a build they can
  // no longer be restarted with
  it('should_render_the_others_when_one_member_fails_then_name_that_member', async () => {
    await withBob();
    await c.provision.execute({ username: alice });
    await c.provision.execute({ username: bob });
    const rendered: string[] = [];
    const render = {
      execute: ({ username }: { username: Username }) =>
        username.equals(alice)
          ? Promise.reject(new Error('disk full'))
          : (rendered.push(username.value), Promise.resolve({ changedFiles: [], restarted: false })),
    };

    await expect(
      new RenderEveryRtorrentConfig({ users: c.users, instances: c.instances, render }).execute(),
    ).rejects.toThrow('alice: disk full');
    expect(rendered).toEqual(['bob']);
  });
});

describe('AddWatchDir and RenderRtorrentConfig', () => {
  // A render restarts rTorrent, and systemd refuses a sixth start within ten
  // seconds: adding a folder only records it, and the worker renders once for a
  // whole burst of additions.
  it('should_record_a_folder_and_leave_the_render_to_its_own_job', async () => {
    await c.provision.execute({ username: alice });

    const added = await c.addWatchDir.execute({ username: alice, label: Label.parse('films') });

    expect(added).toEqual({ added: true });
    expect(c.services.restartsFor(alice)).toBe(0);
    await c.render.execute({ username: alice });
    expect(c.config.contentAt('/home/alice/rtorrent/config.d/80-watch.rc')).toContain(
      'd.custom1.set=films',
    );
    expect(c.watchDirs.layoutFor(alice).map((dir) => dir.label?.value)).toEqual([
      undefined,
      'films',
    ]);
    expect(c.services.restartsFor(alice)).toBe(1);
  });

  // Nextcloud keeps its own index of a member's folders and did not show the
  it('should_remove_an_empty_folder_and_leave_one_holding_downloads', async () => {
    await c.provision.execute({ username: alice });
    for (const label of ['Divers', 'Series']) {
      await c.addWatchDir.execute({ username: alice, label: Label.parse(label) });
    }
    c.watchDirs.occupied.add('alice/Series');

    const divers = await c.removeWatchDir.execute({ username: alice, label: Label.parse('Divers') });
    const series = await c.removeWatchDir.execute({ username: alice, label: Label.parse('Series') });

    expect([divers, series]).toEqual([{ changed: true }, { changed: false }]);
    const instance = await c.instances.findByUsername(alice);
    expect(instance?.watchDirs.map((dir) => dir.label?.value)).toEqual([undefined, 'Series']);
  });

  it('should_rename_an_empty_folder_but_not_one_holding_downloads', async () => {
    await c.provision.execute({ username: alice });
    for (const label of ['Divers', 'Series']) {
      await c.addWatchDir.execute({ username: alice, label: Label.parse(label) });
    }
    c.watchDirs.occupied.add('alice/Series');

    const divers = await c.renameWatchDir.execute({
      username: alice,
      label: Label.parse('Divers'),
      to: Label.parse('Docs'),
    });
    const series = await c.renameWatchDir.execute({
      username: alice,
      label: Label.parse('Series'),
      to: Label.parse('Shows'),
    });

    expect([divers, series]).toEqual([{ changed: true }, { changed: false }]);
    const instance = await c.instances.findByUsername(alice);
    expect(instance?.watchDirs.map((dir) => dir.label?.value)).toEqual([
      undefined,
      'Docs',
      'Series',
    ]);
  });

  // ones made behind its back until it was told to look again
  it('should_have_the_file_index_look_again_once_the_folders_are_laid_out', async () => {
    await c.provision.execute({ username: alice });
    await c.addWatchDir.execute({ username: alice, label: Label.parse('films') });

    await c.render.execute({ username: alice });

    expect(c.fileIndex.refreshed).toEqual(['alice']);
  });

  it('should_not_restart_a_stopped_instance_on_render', async () => {
    await c.provision.execute({ username: alice });
    await c.services.stopUserService(alice);
    await c.addWatchDir.execute({ username: alice, label: Label.parse('films') });

    await c.render.execute({ username: alice });

    expect(c.services.restartsFor(alice)).toBe(0);
  });

  it('should_treat_a_duplicate_label_as_a_noop', async () => {
    await c.provision.execute({ username: alice });
    await c.addWatchDir.execute({ username: alice, label: Label.parse('films') });

    const again = await c.addWatchDir.execute({ username: alice, label: Label.parse('films') });

    expect(again).toEqual({ added: false });
  });

  it('should_require_a_provisioned_instance', async () => {
    await expect(
      c.addWatchDir.execute({ username: alice, label: Label.parse('films') }),
    ).rejects.toThrow(TorrentInstanceNotFoundError);
  });
});

describe('flags', () => {
  it('should_persist_flags_without_touching_any_rendered_file', async () => {
    await c.provision.execute({ username: alice });
    const rcBefore = c.config.contentAt('/home/alice/.rtorrent.rc');

    await c.setSyncDisabled.execute({ username: alice, disabled: true });
    await c.setAllowPublicTracker.execute({ username: alice, allowed: true });

    const instance = await c.instances.findByUsername(alice);
    expect(instance?.syncDisabled).toBe(true);
    expect(instance?.allowPublicTracker).toBe(true);
    expect(c.config.contentAt('/home/alice/.rtorrent.rc')).toBe(rcBefore);
    expect(c.services.restartsFor(alice)).toBe(0); // flags apply at event time, no restart
  });
});

describe('HandleTorrentEvent', () => {
  beforeEach(async () => {
    await c.provision.execute({ username: alice });
  });

  it('should_judge_an_rpc_add_on_what_rtorrent_says_rather_than_skipping_it', async () => {
    // Sonarr and Radarr add through ruTorrent's httprpc: there is no .torrent
    // file to inspect, so privacy used to be unknowable and the torrent was
    // skipped entirely — the rule silently did not apply, and on MySB the same
    // gap made a private torrent look public and get blocked. rTorrent knows
    // the answer, and now says so on the event.
    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      name: 'x',
      isPrivate: true,
    });

    const torrent = await c.torrents.findByInfoHash(alice, HASH);
    expect(torrent?.state.value).toBe('loaded');
    expect(c.control.stopped).toHaveLength(0);
  });

  it('should_reject_a_public_rpc_add_the_same_way_it_rejects_a_watched_one', async () => {
    // the rule must not depend on how the torrent arrived
    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      name: 'x',
      isPrivate: false,
    });

    const torrent = await c.torrents.findByInfoHash(alice, HASH);
    expect(torrent?.state.value).toBe('rejected');
    expect(c.control.stopped).toHaveLength(1);
  });

  it('should_still_skip_an_add_it_knows_nothing_about', async () => {
    // no file and no answer from rTorrent: an older shim that has not been
    // re-rendered. Guessing would either block a private torrent or wave a
    // public one through.
    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      name: 'x',
    });

    expect(await c.torrents.findByInfoHash(alice, HASH)).toBeUndefined();
    expect(c.control.stopped).toHaveLength(0);
  });

  it('should_ignore_an_event_whose_torrent_file_is_outside_the_user_home', async () => {
    // A shell user could point the shim at any absolute path; the root worker
    // must never read outside /home/<user>/ (defense of the privilege seam).
    const outside = '/root/secret.torrent';
    c.meta.preload(outside, metainfo(true));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: outside,
    });

    expect(await c.torrents.findByInfoHash(alice, HASH)).toBeUndefined();
  });

  it('should_ignore_a_finished_event_whose_paths_escape_the_user_home', async () => {
    await c.handleEvent.execute({
      username: alice,
      event: 'finished',
      infoHash: HASH,
      name: 'x',
      basePath: '/home/bob/rtorrent/complete/x',
    });

    expect(await c.torrents.findByInfoHash(alice, HASH)).toBeUndefined();
    expect(c.scripts.runs).toHaveLength(0);
  });

  it('should_accept_a_private_torrent_and_record_it_loaded', async () => {
    c.meta.preload(TORRENT_FILE, metainfo(true));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: TORRENT_FILE,
      label: Label.parse('films'),
    });

    const torrent = await c.torrents.findByInfoHash(alice, HASH);
    expect(torrent?.state.value).toBe('loaded');
    expect(torrent?.label?.value).toBe('films');
    expect(torrent?.name).toBe('x'); // name from metainfo
    // not a watch folder: whoever added it chose whether it starts
    expect(c.control.started).toHaveLength(0);
  });

  it('should_start_an_admitted_torrent_dropped_into_a_watch_folder', async () => {
    // rTorrent loads watched files stopped so the tracker can be vetted first;
    // once admitted, starting it is the hook's job, as it was on MySB.
    const dropped = '/home/alice/rtorrent/watch/films/x.torrent';
    c.meta.preload(dropped, metainfo(true));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: dropped,
      label: Label.parse('films'),
    });

    expect(c.control.started).toEqual([{ scgiPort: 51101, infoHash: HASH.value }]);
  });

  // asked by a member: watch is a drop box, as on MySB. Once added, the file
  // is filed under torrents/, and Nextcloud is told to look again
  it('should_file_an_admitted_torrent_under_torrents_and_have_nextcloud_see_it', async () => {
    const dropped = '/home/alice/rtorrent/watch/x.torrent';
    c.meta.preload(dropped, metainfo(true));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: dropped,
    });

    expect(c.filing.filed).toEqual([{ file: dropped, folder: '/home/alice/rtorrent/torrents' }]);
    expect(c.fileIndex.refreshed).toEqual(['alice']);
  });

  it('should_tell_the_member_why_their_torrent_was_taken_out', async () => {
    // a torrent that vanishes without a word reads as a bug. The removal was
    // already correct; nobody was told about it.
    c.meta.preload(TORRENT_FILE, metainfo(false));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      name: 'Some Public Release',
      torrentFile: TORRENT_FILE,
    });

    const [mail] = await c.outbox.listRecent(10);
    expect(mail?.recipient).toBe('alice@example.org');
    expect(mail?.body).toContain('Some Public Release');
    expect(mail?.body).toContain('public tracker');
  });

  it('should_reject_a_public_torrent_unless_the_user_flag_allows_it', async () => {
    c.meta.preload(TORRENT_FILE, metainfo(false));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: TORRENT_FILE,
    });

    expect((await c.torrents.findByInfoHash(alice, HASH))?.state.value).toBe('rejected');
    expect(c.control.stopped).toEqual([{ scgiPort: 51101, infoHash: HASH.value }]);

    await c.setAllowPublicTracker.execute({ username: alice, allowed: true });
    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: TORRENT_FILE,
    });
    expect((await c.torrents.findByInfoHash(alice, HASH))?.state.value).toBe('loaded');
  });

  it('should_still_record_the_rejection_when_rtorrent_control_fails', async () => {
    c.meta.preload(TORRENT_FILE, metainfo(false));
    c.control.failWith = new Error('scgi down');

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: TORRENT_FILE,
    });

    expect((await c.torrents.findByInfoHash(alice, HASH))?.state.value).toBe('rejected');
  });

  it('should_complete_on_finished_and_fan_out_user_scripts', async () => {
    await c.handleEvent.execute({
      username: alice,
      event: 'finished',
      infoHash: HASH,
      name: 'x',
      basePath: '/home/alice/rtorrent/complete/x',
      directory: '/home/alice/rtorrent/complete',
      label: Label.parse('films'),
    });

    const torrent = await c.torrents.findByInfoHash(alice, HASH);
    expect(torrent?.state.value).toBe('completed');
    expect(torrent?.tree).toBe('/home/alice/rtorrent/complete/x');
    // the finished download shows in Nextcloud without anyone rescanning
    expect(c.fileIndex.refreshed).toEqual(['alice']);
    expect(c.scripts.runs).toEqual([
      {
        username: 'alice',
        basePath: '/home/alice/rtorrent/complete/x',
        directory: '/home/alice/rtorrent/complete',
        label: 'films',
        name: 'x',
      },
    ]);
  });

  it('should_respect_sync_disabled_by_skipping_the_fan_out', async () => {
    await c.setSyncDisabled.execute({ username: alice, disabled: true });

    await c.handleEvent.execute({
      username: alice,
      event: 'finished',
      infoHash: HASH,
      name: 'x',
      basePath: '/home/alice/rtorrent/complete/x',
    });

    expect((await c.torrents.findByInfoHash(alice, HASH))?.state.value).toBe('completed');
    expect(c.scripts.runs).toHaveLength(0);
  });

  it('should_delete_the_row_on_erased_idempotently', async () => {
    c.meta.preload(TORRENT_FILE, metainfo(true));
    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: TORRENT_FILE,
    });

    await c.handleEvent.execute({ username: alice, event: 'erased', infoHash: HASH });
    await c.handleEvent.execute({ username: alice, event: 'erased', infoHash: HASH });

    expect(await c.torrents.findByInfoHash(alice, HASH)).toBeUndefined();
  });

  it('should_require_a_provisioned_instance_for_events', async () => {
    await expect(
      c.handleEvent.execute({ username: Username.parse('ghost'), event: 'erased', infoHash: HASH }),
    ).rejects.toThrow(TorrentInstanceNotFoundError);
  });
});

describe('DeprovisionRtorrentInstance', () => {
  it('should_remove_unit_instance_and_torrent_rows_idempotently', async () => {
    await c.provision.execute({ username: alice });
    c.meta.preload(TORRENT_FILE, metainfo(true));
    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: TORRENT_FILE,
    });

    await c.deprovision.execute({ username: alice });
    await c.deprovision.execute({ username: alice }); // idempotent

    expect(c.services.unitContentFor(alice)).toBeUndefined();
    expect(await c.instances.findByUsername(alice)).toBeUndefined();
    expect(await c.torrents.listFor(alice)).toHaveLength(0);
  });
});

describe('HandleTorrentEvent announcer publication (Torrent -> Tracker seam)', () => {
  const insertedNew = {
    username: alice,
    event: 'inserted_new' as const,
    infoHash: HASH,
    torrentFile: TORRENT_FILE,
  };

  it('should_publish_announcers_once_for_an_accepted_torrent', async () => {
    await c.provision.execute({ username: alice });
    c.meta.preload(TORRENT_FILE, metainfo(true));

    await c.handleEvent.execute(insertedNew);

    expect(c.announcers.publications).toEqual([
      {
        urls: ['https://tracker.example.org:2710/announce'],
        privacy: 'private',
      },
    ]);
  });

  it('should_publish_announcers_even_when_the_torrent_is_rejected', async () => {
    // the legacy discovered trackers on every insert — rejection is about the
    // user's policy, not about tracker knowledge
    await c.provision.execute({ username: alice });
    c.meta.preload(TORRENT_FILE, metainfo(false)); // public, not allowed

    await c.handleEvent.execute(insertedNew);

    expect(c.announcers.publications).toHaveLength(1);
    expect(c.announcers.publications[0]?.privacy).toBe('public');
  });

  it('should_not_publish_on_the_xmlrpc_early_exit', async () => {
    await c.provision.execute({ username: alice });

    await c.handleEvent.execute({ username: alice, event: 'inserted_new', infoHash: HASH });

    expect(c.announcers.publications).toHaveLength(0);
  });

  it('should_not_fail_the_event_when_the_sink_throws', async () => {
    await c.provision.execute({ username: alice });
    c.meta.preload(TORRENT_FILE, metainfo(true));
    const failing = new HandleTorrentEvent({
      instances: c.instances,
      torrents: c.torrents,
      metainfo: c.meta,
      control: c.control,
      scripts: c.scripts,
      recycler: c.recycler,
      users: c.users,
      outbox: c.outbox,
      filing: c.filing,
      fileIndex: c.fileIndex,
      clock: () => '2026-08-17 12:00:00',
      announcers: {
        publish: () => Promise.reject(new Error('queue down')),
      },
    });

    await expect(failing.execute(insertedNew)).resolves.toBeUndefined();
    expect(await c.torrents.findByInfoHash(alice, HASH)).toBeDefined();
  });
});

describe('recycling content another member already has', () => {
  const bob = Username.parse('bob');

  it('should_leave_a_torrent_to_download_normally_when_recycling_is_off', async () => {
    await c.provision.execute({ username: alice });
    c.meta.preload(TORRENT_FILE, metainfo(true));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      torrentFile: TORRENT_FILE,
      directory: '/home/alice/rtorrent/complete',
    });

    expect(c.recycler.replications).toEqual([]);
  });

  it('should_put_an_existing_copy_where_rtorrent_expects_it_rather_than_downloading_again', async () => {
    await c.users.save(aUser().withUsername('bob').withScgiPort(51102).withRtorrentPort(45002).build());
    await c.provision.execute({ username: alice });
    await c.provision.execute({ username: bob });
    const withRecycling = await c.instances.findByUsername(alice);
    if (withRecycling === undefined) throw new Error('alice should be provisioned');
    await c.instances.save(withRecycling.setRecycling(RecyclingMode.hardlink));
    // bob already finished the same content
    await c.torrents.upsert(
      bob,
      Torrent.load({ infoHash: HASH, name: 'Some Release' }).complete('/home/bob/rtorrent/complete/Some Release'),
    );
    c.meta.preload(TORRENT_FILE, metainfo(true));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      name: 'Some Release',
      torrentFile: TORRENT_FILE,
      directory: '/home/alice/rtorrent/complete',
    });

    expect(c.recycler.replications).toEqual([
      {
        source: '/home/bob/rtorrent/complete/Some Release',
        targetDir: '/home/alice/rtorrent/complete',
        mode: 'hardlink',
      },
    ]);
  });

  it('should_never_recycle_from_the_member_own_earlier_copy', async () => {
    await c.provision.execute({ username: alice });
    const withRecycling = await c.instances.findByUsername(alice);
    if (withRecycling === undefined) throw new Error('alice should be provisioned');
    await c.instances.save(withRecycling.setRecycling(RecyclingMode.copy));
    await c.torrents.upsert(
      alice,
      Torrent.load({ infoHash: HASH, name: 'Some Release' }).complete('/home/alice/rtorrent/complete/Some Release'),
    );
    c.meta.preload(TORRENT_FILE, metainfo(true));

    await c.handleEvent.execute({
      username: alice,
      event: 'inserted_new',
      infoHash: HASH,
      name: 'Some Release',
      torrentFile: TORRENT_FILE,
      directory: '/home/alice/rtorrent/complete',
    });

    expect(c.recycler.replications).toEqual([]);
  });
});
