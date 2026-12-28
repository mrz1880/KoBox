import { beforeEach, describe, expect, it } from 'vitest';
import { parseJob } from '../../../../src/application/jobs/contract.js';
import { ImportFromMysb } from '../../../../src/application/migration/ImportFromMysb.js';
import type {
  MysbAddress,
  MysbBlocklist,
  MysbSource,
  MysbTorrent,
  MysbTracker,
  MysbUser,
} from '../../../../src/application/migration/MysbSourcePort.js';
import { CreateUser } from '../../../../src/application/user/CreateUser.js';
import { SuspendUser } from '../../../../src/application/user/SuspendUser.js';
import { Password } from '../../../../src/domain/user/Password.js';
import { RtorrentPort, ScgiPort } from '../../../../src/domain/user/Port.js';
import type { PortAllocatorPort } from '../../../../src/domain/user/PortAllocatorPort.js';
import { PortAlreadyClaimedError } from '../../../../src/domain/user/PortAllocatorPort.js';
import { Username } from '../../../../src/domain/user/Username.js';
import { InMemoryBlocklistRepository } from '../../../../src/infrastructure/persistence/InMemoryBlocklistRepository.js';
import { InMemoryJobQueue } from '../../../../src/infrastructure/persistence/InMemoryJobQueue.js';
import { InMemoryMailOutbox } from '../../../../src/infrastructure/persistence/InMemoryMailOutbox.js';
import { InMemoryPortalCredentialsRepository } from '../../../../src/infrastructure/persistence/InMemoryPortalCredentialsRepository.js';
import { InMemoryPortalSessionRepository } from '../../../../src/infrastructure/persistence/InMemoryPortalSessionRepository.js';
import { InMemoryTorrentInstanceRepository } from '../../../../src/infrastructure/persistence/InMemoryTorrentInstanceRepository.js';
import { InMemoryTorrentRepository } from '../../../../src/infrastructure/persistence/InMemoryTorrentRepository.js';
import { InMemoryTrackerRepository } from '../../../../src/infrastructure/persistence/InMemoryTrackerRepository.js';
import { InMemoryUserAddressRepository } from '../../../../src/infrastructure/persistence/InMemoryUserAddressRepository.js';
import { InMemoryUserRepository } from '../../../../src/infrastructure/persistence/InMemoryUserRepository.js';
import { FakeNotifications } from '../../../../src/infrastructure/system/fakes/FakeNotifications.js';
import { FakeQuota } from '../../../../src/infrastructure/system/fakes/FakeQuota.js';
import { FakeServiceControl } from '../../../../src/infrastructure/system/fakes/FakeServiceControl.js';
import { FakePasswordHasher } from '../../../../src/infrastructure/system/fakes/FakePasswordHasher.js';
import { FakeSftp } from '../../../../src/infrastructure/system/fakes/FakeSftp.js';
import { FakeSystemAccounts } from '../../../../src/infrastructure/system/fakes/FakeSystemAccounts.js';

class SequentialPortAllocator implements PortAllocatorPort {
  private nextScgi = 51101;
  private nextRtorrent = 45000;
  private readonly claimed = new Set<number>();

  allocateScgiPort(): Promise<ScgiPort> {
    while (this.claimed.has(this.nextScgi)) this.nextScgi += 1;
    return Promise.resolve(ScgiPort.parse(this.nextScgi++));
  }

  allocateRtorrentPort(): Promise<RtorrentPort> {
    while (this.claimed.has(this.nextRtorrent)) this.nextRtorrent += 1;
    return Promise.resolve(RtorrentPort.parse(this.nextRtorrent++));
  }

  releaseScgiPort(port: ScgiPort): Promise<void> {
    this.claimed.delete(port.value);
    return Promise.resolve();
  }

  releaseRtorrentPort(port: RtorrentPort): Promise<void> {
    this.claimed.delete(port.value);
    return Promise.resolve();
  }

  claimScgiPort(port: ScgiPort): Promise<void> {
    return this.claim(port.value);
  }

  claimRtorrentPort(port: RtorrentPort): Promise<void> {
    return this.claim(port.value);
  }

  private claim(value: number): Promise<void> {
    if (this.claimed.has(value)) return Promise.reject(new PortAlreadyClaimedError(value));
    this.claimed.add(value);
    return Promise.resolve();
  }
}

class FakeMysbSource implements MysbSource {
  constructor(
    private readonly data: {
      users?: readonly MysbUser[];
      trackers?: readonly MysbTracker[];
      blocklists?: readonly MysbBlocklist[];
      torrents?: readonly MysbTorrent[];
      addresses?: readonly MysbAddress[];
    },
  ) {}

  users(): Promise<readonly MysbUser[]> {
    return Promise.resolve(this.data.users ?? []);
  }

  trackers(): Promise<readonly MysbTracker[]> {
    return Promise.resolve(this.data.trackers ?? []);
  }

  blocklists(): Promise<readonly MysbBlocklist[]> {
    return Promise.resolve(this.data.blocklists ?? []);
  }

  torrents(): Promise<readonly MysbTorrent[]> {
    return Promise.resolve(this.data.torrents ?? []);
  }

  addresses(): Promise<readonly MysbAddress[]> {
    return Promise.resolve(this.data.addresses ?? []);
  }
}

const aliceDto: MysbUser = {
  username: 'alice',
  email: 'alice@example.org',
  scgiPort: 51101,
  rtorrentPort: 45000,
  proxyPort: 8080,
  quotaBytes: 442_381_107_200,
  active: true,
  syncDisabled: false,
  categories: [],
};
const trackerDto: MysbTracker = {
  host: 'tracker.example.org',
  proto: 'https',
  port: 443,
  privacy: 'private',
  isActive: true,
  isDead: false,
  isSsl: true,
  ipv4: ['192.0.2.10'],
};
const blocklistDto: MysbBlocklist = {
  source: 'iblocklist',
  author: 'level1',
  name: 'Level 1',
  url: 'https://lists.example.net/level1.gz',
  subscription: true,
  enabled: true,
};
const torrentDto: MysbTorrent = {
  username: 'alice',
  infoHash: 'a'.repeat(40),
  name: 'Some.Neutral.Release',
  label: 'movies',
  state: 'completed',
};
const addressDto: MysbAddress = { username: 'alice', value: '192.0.2.50', kind: 'ipv4' };

function buildWorld(source: MysbSource) {
  const users = new InMemoryUserRepository();
  const accounts = new FakeSystemAccounts();
  const quota = new FakeQuota();
  const sftp = new FakeSftp();
  const services = new FakeServiceControl();
  const notifications = new FakeNotifications();
  const credentials = new InMemoryPortalCredentialsRepository();
  const sessions = new InMemoryPortalSessionRepository();
  const allocator = new SequentialPortAllocator();
  const clock = (): string => '2026-07-26 12:00:00';
  const createUser = new CreateUser({
    hasher: new FakePasswordHasher(),
    logins: [],
    repo: users,
    accounts,
    quota,
    sftp,
    notifications,
    allocator,
    credentials,
    clock,
  });
  const suspendUser = new SuspendUser({ repo: users, accounts, sftp, services, notifications, sessions, logins: [] });
  const instances = new InMemoryTorrentInstanceRepository();
  const trackers = new InMemoryTrackerRepository();
  const blocklists = new InMemoryBlocklistRepository();
  const torrents = new InMemoryTorrentRepository();
  const addresses = new InMemoryUserAddressRepository();
  const outbox = new InMemoryMailOutbox();
  const queue = new InMemoryJobQueue();
  const importer = new ImportFromMysb({
    source,
    users,
    createUser,
    suspendUser,
    instances,
    trackers,
    blocklists,
    torrents,
    addresses,
    bindings: addresses,
    newTemporaryPassword: () => Password.parse('temp-secret-9x'),
    outbox,
    queue,
    clock,
  });
  return { users, credentials, instances, trackers, blocklists, torrents, addresses, outbox, queue, importer };
}

const alice = Username.parse('alice');

describe('ImportFromMysb', () => {
  let world: ReturnType<typeof buildWorld>;

  describe('dry-run', () => {
    beforeEach(() => {
      world = buildWorld(
        new FakeMysbSource({
          users: [aliceDto],
          trackers: [trackerDto],
          blocklists: [blocklistDto],
          torrents: [torrentDto],
          addresses: [addressDto],
        }),
      );
    });

    it('should_report_without_writing_anything', async () => {
      const report = await world.importer.execute({ apply: false });

      expect(report.apply).toBe(false);
      expect(report.users.created).toEqual(['alice']);
      expect(await world.users.findByUsername(alice)).toBeUndefined();
      expect(await world.trackers.listAll()).toHaveLength(0);
      expect(world.queue.pending()).toHaveLength(0);
      expect(await world.outbox.listRecent(10)).toHaveLength(0);
    });
  });

  describe('apply', () => {
    it('should_provision_a_user_with_preserved_ports_a_forced_reset_and_the_sync_flag', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [{ ...aliceDto, scgiPort: 51105, rtorrentPort: 45005, syncDisabled: true }],
        }),
      );

      const report = await world.importer.execute({ apply: true });

      expect(report.users.created).toEqual(['alice']);
      const user = await world.users.findByUsername(alice);
      expect(user?.scgiPort.value).toBe(51105);
      expect(user?.rtorrentPort.value).toBe(45005);
      expect((await world.credentials.find(alice))?.mustChangePassword).toBe(true);
      const instance = await world.instances.findByUsername(alice);
      expect(instance?.syncDisabled).toBe(true);
      expect(instance?.scgiPort.value).toBe(51105);
    });

    it('should_enqueue_provisioning_and_mail_a_temporary_password', async () => {
      world = buildWorld(new FakeMysbSource({ users: [aliceDto] }));

      await world.importer.execute({ apply: true });

      const jobTypes = world.queue.pending().map((job) => job.type);
      expect(jobTypes).toContain('provision-rtorrent');
      expect(jobTypes).toContain('provision-vpn-user');
      expect(jobTypes).toContain('render-nfs-exports');
      const mails = await world.outbox.listRecent(10);
      expect(mails).toHaveLength(1);
      expect(mails[0]?.recipient).toBe('alice@example.org');
      // owner decision: the temporary password is mailed (never in the jobs DB)
      expect(mails[0]?.body).toContain('temp-secret-9x');
    });

    it('should_reserve_an_imported_members_kept_ports_before_their_rtorrent_starts', async () => {
      // the ports a member keeps from MySB may lie anywhere, not only in the pools
      world = buildWorld(
        new FakeMysbSource({ users: [{ ...aliceDto, scgiPort: 36001, rtorrentPort: 36000 }] }),
      );

      await world.importer.execute({ apply: true });

      const jobTypes = world.queue.pending().map((job) => job.type);
      expect(jobTypes).toContain('reserve-member-ports');
      expect(jobTypes.indexOf('reserve-member-ports')).toBeLessThan(
        jobTypes.indexOf('provision-rtorrent'),
      );
    });

    it('should_import_trackers_and_blocklists', async () => {
      world = buildWorld(new FakeMysbSource({ trackers: [trackerDto], blocklists: [blocklistDto] }));

      await world.importer.execute({ apply: true });

      expect(await world.trackers.listAll()).toHaveLength(1);
      expect(await world.blocklists.listAll()).toHaveLength(1);
    });

    it('should_import_data_only_for_known_users_and_flag_orphans', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [aliceDto],
          torrents: [torrentDto, { ...torrentDto, username: 'ghost' }],
          addresses: [addressDto],
        }),
      );

      const report = await world.importer.execute({ apply: true });

      expect(await world.torrents.listFor(alice)).toHaveLength(1);
      expect(report.torrents.conflicts.some((c) => c.key.includes('ghost'))).toBe(true);
    });

    it('should_suspend_an_inactive_user_after_creating_it', async () => {
      world = buildWorld(new FakeMysbSource({ users: [{ ...aliceDto, active: false }] }));

      await world.importer.execute({ apply: true });

      expect((await world.users.findByUsername(alice))?.status.isSuspended()).toBe(true);
    });

    it('should_flag_a_conflicting_row_and_import_the_rest', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [
            aliceDto,
            { ...aliceDto, username: 'root', email: 'root@example.org', scgiPort: 51106, rtorrentPort: 45006 },
          ],
        }),
      );

      const report = await world.importer.execute({ apply: true });

      expect(report.users.created).toEqual(['alice']);
      expect(report.users.conflicts).toHaveLength(1);
      expect(report.users.conflicts[0]?.key).toBe('root');
      expect(await world.users.findByUsername(alice)).toBeDefined();
    });

    it('should_reprovision_but_never_recreate_or_remail_on_a_second_apply', async () => {
      world = buildWorld(new FakeMysbSource({ users: [aliceDto] }));

      await world.importer.execute({ apply: true });
      const provisions = (): number =>
        world.queue.pending().filter((job) => job.type === 'provision-rtorrent').length;
      const firstProvisions = provisions();
      const firstMails = (await world.outbox.listRecent(50)).length;

      const report = await world.importer.execute({ apply: true });

      expect(report.users.created).toEqual([]);
      expect(report.users.alreadyImported).toEqual(['alice']);
      // re-run repairs: idempotent provisioning is re-enqueued so a half-imported
      // user converges — but the account and the temp-password mail happen once
      expect(provisions()).toBeGreaterThan(firstProvisions);
      expect((await world.outbox.listRecent(50)).length).toBe(firstMails);
    });

    it('should_isolate_a_failing_user_and_still_import_the_rest', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [
            aliceDto,
            // bob collides on alice's SCGI port: his CreateUser throws mid-import
            { ...aliceDto, username: 'bob', email: 'bob@example.org', rtorrentPort: 45001 },
          ],
        }),
      );

      const report = await world.importer.execute({ apply: true });

      expect(report.users.created).toEqual(['alice']);
      expect(report.users.conflicts.map((c) => c.key)).toContain('bob');
      // the run completed and alice is fully imported despite bob failing
      expect(await world.users.findByUsername(alice)).toBeDefined();
      expect(await world.users.findByUsername(Username.parse('bob'))).toBeUndefined();
    });
  });
  describe('what each run writes and reports', () => {
    it('should_never_enqueue_anything_on_a_dry_run_over_an_already_imported_user', async () => {
      world = buildWorld(new FakeMysbSource({ users: [aliceDto] }));
      await world.importer.execute({ apply: true });
      const jobsAfterApply = world.queue.pending().length;

      await world.importer.execute({ apply: false });

      expect(world.queue.pending()).toHaveLength(jobsAfterApply);
    });

    it('should_have_the_whitelist_and_the_firewall_rendered_after_an_apply', async () => {
      world = buildWorld(new FakeMysbSource({}));

      await world.importer.execute({ apply: true });

      expect(world.queue.pending().map((job) => job.type)).toEqual([
        'render-whitelist',
        'apply-firewall',
      ]);
    });

    // each imported member gets what follows a member created in KoBox: one
    // port reservation joined by every member, then their own provisioning
    it('should_queue_for_each_imported_member_what_follows_a_new_member', async () => {
      const bobDto = {
        ...aliceDto,
        username: 'bob',
        email: 'bob@example.org',
        scgiPort: 51102,
        rtorrentPort: 45001,
        proxyPort: 8081,
      };
      world = buildWorld(new FakeMysbSource({ users: [aliceDto, bobDto] }));

      await world.importer.execute({ apply: true });

      expect(world.queue.pending()).toEqual([
        parseJob('reserve-member-ports', {}),
        parseJob('provision-rtorrent', { username: 'alice' }),
        parseJob('provision-vpn-user', { username: 'alice' }),
        parseJob('render-nfs-exports', {}),
        parseJob('provision-rtorrent', { username: 'bob' }),
        parseJob('provision-vpn-user', { username: 'bob' }),
        parseJob('render-nfs-exports', {}),
        parseJob('render-whitelist', {}),
        parseJob('apply-firewall', {}),
      ]);
    });

    it('should_queue_the_same_provisioning_again_when_a_rerun_repairs_a_member', async () => {
      world = buildWorld(new FakeMysbSource({ users: [aliceDto] }));
      await world.importer.execute({ apply: true });
      const firstRun = world.queue.pending();

      await world.importer.execute({ apply: true });

      // the reservation still waiting is joined, every other job queued again
      expect(world.queue.pending().slice(firstRun.length)).toEqual([
        parseJob('provision-rtorrent', { username: 'alice' }),
        parseJob('provision-vpn-user', { username: 'alice' }),
        parseJob('render-nfs-exports', {}),
        parseJob('render-whitelist', {}),
        parseJob('apply-firewall', {}),
      ]);
    });

    it('should_bring_nobody_in_with_the_public_tracker_bypass_or_suspended_when_active', async () => {
      world = buildWorld(new FakeMysbSource({ users: [aliceDto] }));

      await world.importer.execute({ apply: true });

      expect((await world.instances.findByUsername(alice))?.allowPublicTracker).toBe(false);
      expect((await world.users.findByUsername(alice))?.status.isSuspended()).toBe(false);
    });

    it('should_mail_the_member_their_username_and_temporary_password', async () => {
      world = buildWorld(new FakeMysbSource({ users: [aliceDto] }));

      await world.importer.execute({ apply: true });

      const [mail] = await world.outbox.listRecent(1);
      expect(mail?.subject).toBe('Your KoBox seedbox is ready: set your password');
      expect(mail?.body).toBe(
        [
          'Hello alice,',
          '',
          'Your seedbox has moved to KoBox. Sign in to the portal with:',
          '  username: alice',
          '  temporary password: temp-secret-9x',
          '',
          'You will be asked to choose a new password immediately after signing in.',
        ].join('\n'),
      );
    });

    it('should_count_every_catalogue_row_on_a_dry_run_without_writing_any', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [aliceDto],
          trackers: [trackerDto],
          blocklists: [blocklistDto],
          torrents: [torrentDto],
          addresses: [addressDto, { username: 'alice', value: 'dyn.example.org', kind: 'hostname' }],
        }),
      );

      const report = await world.importer.execute({ apply: false });

      expect(report.trackers).toEqual({ imported: 1, conflicts: [] });
      expect(report.blocklists).toEqual({ imported: 1, conflicts: [] });
      expect(report.torrents).toEqual({ imported: 1, conflicts: [] });
      expect(report.addresses).toEqual({ imported: 2, conflicts: [] });
      expect(await world.blocklists.listAll()).toHaveLength(0);
      expect(await world.torrents.listFor(alice)).toHaveLength(0);
      expect(await world.addresses.listAll()).toHaveLength(0);
      expect(await world.addresses.listHostnames()).toHaveLength(0);
    });

    it('should_store_a_static_address_and_a_dyndns_name_each_where_it_belongs', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [aliceDto],
          addresses: [addressDto, { username: 'alice', value: 'dyn.example.org', kind: 'hostname' }],
        }),
      );

      const report = await world.importer.execute({ apply: true });

      expect(report.addresses.imported).toBe(2);
      expect((await world.addresses.listAll()).map((entry) => entry.ip.value)).toEqual([
        '192.0.2.50',
      ]);
      expect((await world.addresses.listHostnames()).map((binding) => binding.host.value)).toEqual([
        'dyn.example.org',
      ]);
    });

    it('should_key_each_refused_catalogue_row_and_say_why', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [aliceDto],
          trackers: [trackerDto, { ...trackerDto, host: 'bad;host' }],
          blocklists: [blocklistDto, { ...blocklistDto, name: 'Broken', url: 'not a url' }],
          torrents: [torrentDto, { ...torrentDto, infoHash: 'not-a-hash' }],
          addresses: [addressDto, { username: 'alice', value: '192.0.2.999', kind: 'ipv4' }],
        }),
      );

      const report = await world.importer.execute({ apply: true });

      expect(report.trackers.imported).toBe(1);
      expect(report.trackers.conflicts).toEqual([
        { key: 'bad;host', reason: expect.stringContaining('invalid tracker host') as string },
      ]);
      expect(report.blocklists.imported).toBe(1);
      expect(report.blocklists.conflicts.map((c) => c.key)).toEqual(['iblocklist/level1/Broken']);
      expect(report.blocklists.conflicts[0]?.reason).not.toBe('');
      expect(report.torrents.imported).toBe(1);
      expect(report.torrents.conflicts.map((c) => c.key)).toEqual(['alice/not-a-hash']);
      expect(report.torrents.conflicts[0]?.reason).not.toBe('');
      expect(report.addresses.imported).toBe(1);
      expect(report.addresses.conflicts.map((c) => c.key)).toEqual(['alice/192.0.2.999']);
      expect(report.addresses.conflicts[0]?.reason).not.toBe('');
    });

    it('should_refuse_rows_of_a_user_that_was_not_imported_as_unknown', async () => {
      world = buildWorld(
        new FakeMysbSource({
          users: [aliceDto],
          torrents: [{ ...torrentDto, username: 'ghost' }],
          addresses: [{ ...addressDto, username: 'ghost' }],
        }),
      );

      const report = await world.importer.execute({ apply: true });

      expect(report.torrents).toEqual({
        imported: 0,
        conflicts: [{ key: `ghost/${'a'.repeat(40)}`, reason: 'unknown user' }],
      });
      expect(report.addresses).toEqual({
        imported: 0,
        conflicts: [{ key: 'ghost/192.0.2.50', reason: 'unknown user' }],
      });
      expect(await world.addresses.listAll()).toHaveLength(0);
    });
  });
});
