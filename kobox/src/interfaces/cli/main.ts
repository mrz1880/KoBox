#!/usr/bin/env node
import { messageOf } from '../../domain/shared/errorMessage.js';
import { Command } from 'commander';
import { EventHook } from '../../domain/torrent/EventHook.js';
import { InfoHash } from '../../domain/torrent/InfoHash.js';
import { LABEL_PATTERN, Label } from '../../domain/torrent/Label.js';
import { SyncMode } from '../../domain/torrent/SyncMode.js';
import { LoneFilePlacement } from '../../domain/sync/LoneFilePlacement.js';
import { RemoteAccount } from '../../domain/sync/RemoteAccount.js';
import { RemoteHost } from '../../domain/sync/RemoteHost.js';
import { RemotePassword } from '../../domain/sync/RemotePassword.js';
import { RemotePath } from '../../domain/sync/RemotePath.js';
import { RemotePort } from '../../domain/sync/RemotePort.js';
import { SendHour } from '../../domain/sync/SendHour.js';
import { DEFAULT_TRANSFER_MAILS, parseTransferMails } from '../../domain/sync/TransferMails.js';
import { TransferBatchSize } from '../../domain/sync/TransferBatchSize.js';
import { ROLES, parseRole } from '../../domain/portal/Role.js';
import { EmailAddress } from '../../domain/user/EmailAddress.js';
import { Password } from '../../domain/user/Password.js';
import { Quota } from '../../domain/user/Quota.js';
import { Username } from '../../domain/user/Username.js';
import { RestoreBackup } from '../../application/maintenance/RestoreBackup.js';
import { ProbeSeedboxHealth } from '../../application/user/ProbeSeedboxHealth.js';
import { BackupHostAdapter } from '../../infrastructure/system/BackupHostAdapter.js';
import { ExecFileRunner } from '../../infrastructure/system/CommandRunner.js';
import { SystemdAdapter } from '../../infrastructure/system/SystemdAdapter.js';
import { TorrentEventSpoolWriter } from '../../infrastructure/spool/TorrentEventSpool.js';
import {
  buildBootCheck,
  buildContainer,
  buildInstallation,
  buildMigrateFromMysb,
  buildUpgrade,
  buildWeeklyMaintenance,
  nowStamp,
  spoolDir,
  DEFAULT_DB_PATH,
  type Container,
} from '../composition.js';
import { buildJob } from './buildJob.js';
import { readFileSync } from 'node:fs';
import { loadWorkerEnvInto } from '../envSnapshot.js';
import { diskUsagePassWarnings, warningLine } from '../diskUsagePassWarnings.js';
import { TwoStepSetup } from '../../application/portal/TwoStepSetup.js';
import { CryptoTotp } from '../../infrastructure/system/CryptoTotp.js';

// before anything reads process.env: the CLI runs as root and must see the
// box's own configuration, not just whatever the operator happened to export
loadWorkerEnvInto(process.env, readWorkerEnvFile());

function readWorkerEnvFile(): string | undefined {
  try {
    return readFileSync('/etc/kobox/worker.env', 'utf8');
  } catch {
    return undefined; // not installed yet, or not running as root
  }
}

async function readStdin(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) {
    data += String(chunk);
  }
  return data.trim();
}

async function readPassword(): Promise<Password> {
  return Password.parse(await readStdin());
}

interface GlobalOptions {
  readonly direct?: boolean;
}

function container(): Container {
  return buildContainer('kobox-cli');
}

async function done(c: Container, message: string): Promise<void> {
  await Promise.resolve();
  c.db.close();
  process.stdout.write(`${message}\n`);
}

const program = new Command('kobox')
  .description('KoBox seedbox manager')
  .option('--direct', 'execute immediately in-process instead of enqueueing a job (requires root)');

program
  .command('create-user')
  .argument('<username>')
  .requiredOption('--email <email>')
  .option('--quota-gib <number>', 'disk quota in GiB', '500')
  .option('--proxy-port <port>', 'shared proxy port', '8080')
  .option('--admin', 'grant the portal admin role')
  .description(
    'create a seedbox user with a password you set, read from stdin (scripts and tests: invite-member lets them choose their own)',
  )
  .action(async (username: string, options: Record<string, string>) => {
    const { direct } = program.opts<GlobalOptions>();
    const password = await readPassword();
    const c = container();
    const job = await buildJob.createUser(
      {
        username,
        email: options.email ?? '',
        quotaGib: Number(options.quotaGib ?? '500'),
        proxyPort: Number(options.proxyPort ?? '8080'),
        role: options.admin === undefined ? 'user' : 'admin',
      },
      password,
      c.passwords,
    );
    if (direct) {
      await c.direct.run(job);
      await done(c, `user ${username} created`);
      return;
    }
    const id = await c.queue.enqueue(job);
    await done(c, `job ${String(id)} enqueued: create-user ${username}`);
  });

program
  .command('invite-member')
  .argument('<username>')
  .requiredOption('--email <email>')
  .option('--quota-gib <number>', 'disk quota in GiB', '500')
  .option('--admin', 'grant the portal admin role')
  .description('invite a member, who chooses their own password through the link mailed to them')
  .action(async (username: string, options: Record<string, string>) => {
    const c = container();
    const invitation = await c.inviteMember.execute({
      username: Username.parse(username),
      email: EmailAddress.parse(options.email ?? ''),
      quota: Quota.gib(Number(options.quotaGib ?? '500')),
      role: options.admin === undefined ? 'user' : 'admin',
    });
    // the link opens the account: printed for the operator, never logged
    await done(c, `invitation sent to ${username}; the link, valid 7 days and once: ${invitation.url}`);
  });

program
  .command('reset-two-step')
  .argument('<username>')
  .description("turn a member's two-step sign-in off, for one who lost their phone")
  .action(async (username: string) => {
    const c = container();
    // the code would be the proof, and the code is what was lost: root on
    // the box is the authority here, as for every other recovery
    const found = await new TwoStepSetup({
      credentials: c.credentials,
      attempts: c.loginAttempts,
      totp: new CryptoTotp(),
    }).reset(Username.parse(username), nowStamp());
    await done(
      c,
      found
        ? `two-step sign-in is off for ${username}; they set it up again from Account`
        : `no portal login named ${username}`,
    );
  });

const USERNAME_JOB_BUILDERS = {
  'delete-user': (input: { username: string }) => buildJob.deleteUser(input),
  'suspend-user': (input: { username: string }) => buildJob.suspendUser(input),
  'resume-user': (input: { username: string }) => buildJob.resumeUser(input),
  'provision-rtorrent': (input: { username: string }) => buildJob.provisionRtorrent(input),
  'restart-rtorrent': (input: { username: string }) => buildJob.restartRtorrent(input),
  'render-rtorrent-config': (input: { username: string }) => buildJob.renderRtorrentConfig(input),
} as const;

function usernameCommand(name: keyof typeof USERNAME_JOB_BUILDERS, description: string): void {
  program
    .command(name)
    .argument('<username>')
    .description(description)
    .action(async (raw: string) => {
      const { direct } = program.opts<GlobalOptions>();
      const username = Username.parse(raw);
      const c = container();
      const job = USERNAME_JOB_BUILDERS[name]({ username: username.value });
      if (direct) {
        await c.direct.run(job);
        await done(c, `${name} ${username.value}: done`);
        return;
      }
      const id = await c.queue.enqueue(job);
      await done(c, `job ${String(id)} enqueued: ${name} ${username.value}`);
    });
}

usernameCommand('delete-user', 'delete a seedbox user and its resources');
usernameCommand('restart-rtorrent', 'restart a user rtorrent instance');
usernameCommand('suspend-user', 'reversibly cut SSH/SFTP/rtorrent for a user');
usernameCommand('resume-user', 'restore a suspended user to full service');
usernameCommand(
  'provision-rtorrent',
  'provision the per-user rtorrent instance (config, dirs, systemd unit)',
);
usernameCommand(
  'render-rtorrent-config',
  're-render managed rtorrent files, restart only if changed and running',
);

program
  .command('set-sync-destination')
  .argument('<username>')
  .argument('<host>')
  .argument('<port>')
  .argument('<account>')
  .argument('<path>', 'absolute directory on the member\'s own machine')
  .option('--batch-size <n>', 'files per pass, 0 for everything waiting', '0')
  .option('--lone-file <placement>', 'beside-the-others | in-its-own-folder', 'beside-the-others')
  .option('--send-hour <h>', 'hour of day the scheduled folders go out', '2')
  .option('--transfer-mails <choice>', 'never | failures | every', DEFAULT_TRANSFER_MAILS)
  .description("set where a member's finished downloads are copied (password on stdin)")
  .action(
    async (
      rawUser: string,
      rawHost: string,
      rawPort: string,
      rawAccount: string,
      rawPath: string,
      options: { batchSize: string; loneFile: string; sendHour: string; transferMails: string },
    ) => {
      // stdin, never an argument: a password on the command line is readable in
      // `ps` by every other member of the box
      const secret = (await readStdin()).trim();
      const c = container();
      const check = await c.setDestination.execute({
        username: Username.parse(rawUser),
        host: RemoteHost.parse(rawHost),
        port: RemotePort.parse(Number(rawPort)),
        account: RemoteAccount.parse(rawAccount),
        path: RemotePath.parse(rawPath),
        batchSize: TransferBatchSize.parse(Number(options.batchSize)),
        placement: LoneFilePlacement.parse(options.loneFile),
        sendHour: SendHour.parse(Number(options.sendHour)),
        transferMails: parseTransferMails(options.transferMails),
        ...(secret !== '' && { password: RemotePassword.parse(secret) }),
      });
      await done(
        c,
        check === undefined
          ? `destination set for ${rawUser}, a check is already pending`
          : `destination set for ${rawUser}, job ${String(check)} enqueued: check-sync-destination ${rawUser}`,
      );
    },
  );

program
  .command('send-pending-transfers')
  .description('carry waiting downloads to members whose hour has come (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.sendPendingTransfers());
    await done(
      c,
      id === undefined
        ? 'send-pending-transfers already pending'
        : `job ${String(id)} enqueued: send-pending-transfers`,
    );
  });

program
  .command('check-sync-destination')
  .argument('<username>')
  .option(
    '--trust <trust>',
    'keep-recorded | accept-presented (accept the identity the machine presents now)',
    'keep-recorded',
  )
  .description("test a member's destination from the root worker and record the verdict")
  .action(async (rawUser: string, options: { trust: string }) => {
    const { direct } = program.opts<GlobalOptions>();
    const username = Username.parse(rawUser);
    const c = container();
    const job = buildJob.checkSyncDestination({ username: username.value, trust: options.trust });
    if (direct) {
      await c.direct.run(job);
      await done(c, `destination checked for ${username.value}`);
      return;
    }
    const id = await c.queue.enqueueUnique(job);
    await done(
      c,
      id === undefined
        ? 'a check is already pending'
        : `job ${String(id)} enqueued: check-sync-destination ${username.value}`,
    );
  });

program
  .command('set-category-sync-mode')
  .argument('<username>')
  .argument('<label>')
  .argument('<mode>', 'off | scheduled | immediate')
  .description('choose what happens to a finished download in that category')
  .action(async (rawUser: string, rawLabel: string, rawMode: string) => {
    const { direct } = program.opts<GlobalOptions>();
    const username = Username.parse(rawUser);
    const label = Label.parse(rawLabel);
    const mode = SyncMode.parse(rawMode);
    const c = container();
    const job = buildJob.setCategorySyncMode({
      username: username.value,
      label: label.value,
      mode: mode.value,
    });
    if (direct) {
      await c.direct.run(job);
      await done(c, `${label.value} set to ${mode.value} for ${username.value}`);
      return;
    }
    const id = await c.queue.enqueue(job);
    await done(
      c,
      `job ${String(id)} enqueued: set-category-sync-mode ${username.value} ${label.value}`,
    );
  });

program
  .command('add-watch-dir')
  .argument('<username>')
  .argument('<label>')
  .description('add a labeled watch directory (custom1) to a user instance')
  .action(async (rawUser: string, rawLabel: string) => {
    const { direct } = program.opts<GlobalOptions>();
    const username = Username.parse(rawUser);
    const label = Label.parse(rawLabel);
    const c = container();
    const job = buildJob.addWatchDir({ username: username.value, label: label.value });
    if (direct) {
      await c.direct.run(job);
      await done(c, `watch dir ${label.value} added for ${username.value}`);
      return;
    }
    const id = await c.queue.enqueue(job);
    await done(c, `job ${String(id)} enqueued: add-watch-dir ${username.value} ${label.value}`);
  });

function flagCommand(
  name: 'set-sync-disabled' | 'set-allow-public-tracker',
  description: string,
): void {
  program
    .command(name)
    .argument('<username>')
    .argument('<state>', 'on|off')
    .description(description)
    .action(async (rawUser: string, rawState: string) => {
      if (rawState !== 'on' && rawState !== 'off') {
        throw new Error(`state must be "on" or "off", got ${JSON.stringify(rawState)}`);
      }
      const { direct } = program.opts<GlobalOptions>();
      const username = Username.parse(rawUser);
      const value = rawState === 'on';
      const c = container();
      const job =
        name === 'set-sync-disabled'
          ? buildJob.setSyncDisabled({ username: username.value, disabled: value })
          : buildJob.setAllowPublicTracker({ username: username.value, allowed: value });
      if (direct) {
        await c.direct.run(job);
        await done(c, `${name} ${username.value}: ${rawState}`);
        return;
      }
      const id = await c.queue.enqueue(job);
      await done(c, `job ${String(id)} enqueued: ${name} ${username.value} ${rawState}`);
    });
}

flagCommand(
  'set-sync-disabled',
  'per-user DB flag: skip the post-download script fan-out (survives restarts)',
);
flagCommand(
  'set-allow-public-tracker',
  'per-user DB flag: accept torrents from public trackers (survives restarts)',
);

// The unprivileged event path: rtorrent shims call this AS the seedbox user.
// It never opens the database — it drops an owner-authenticated file into the
// spool; the root worker derives the username from the file owner.
program
  .command('torrent-event')
  .argument('<type>', 'inserted_new|finished|erased')
  .requiredOption('--hash <infoHash>')
  .option('--name <name>')
  .option('--directory <path>')
  .option('--base-path <path>')
  .option('--torrent-file <path>')
  .option('--label <label>')
  // rTorrent's d.is_private, as "1" or "0": the only privacy source that exists
  // for an XMLRPC add, which carries no .torrent file
  .option('--is-private <flag>')
  .description('report an rtorrent event (called by the KoBox shims)')
  .action((rawType: string, options: Record<string, string | undefined>) => {
    const hook = EventHook.parse(rawType);
    const submission: Record<string, string | boolean> = {
      event: hook.type,
      infoHash: InfoHash.parse(options.hash ?? '').value,
    };
    const optional: Record<string, string | undefined> = {
      name: options.name,
      directory: options.directory,
      basePath: options.basePath,
      torrentFile: options.torrentFile,
    };
    for (const [key, value] of Object.entries(optional)) {
      if (value !== undefined && value !== '') {
        submission[key] = value;
      }
    }
    // rTorrent prints d.is_private as 1 or 0. Anything else (an older shim, an
    // empty value) is left out rather than guessed: the handler would rather
    // skip the torrent than decide wrongly about somebody's tracker.
    if (options.isPrivate === '1' || options.isPrivate === '0') {
      // a real boolean into the spool: the job contract asks for one, and the
      // "1"/"0" that rTorrent prints is this boundary's business, not the
      // worker's
      submission.isPrivate = options.isPrivate === '1';
    }
    // labels can come from ruTorrent free text: forward only what the
    // contract will accept, dropping the field beats dropping the event
    if (options.label !== undefined && LABEL_PATTERN.test(options.label)) {
      submission.label = options.label;
    }
    const path = new TorrentEventSpoolWriter(spoolDir()).submit(submission);
    process.stdout.write(`event spooled: ${path}\n`);
  });

// ---- Tracker & Blocklist (Phase 2) --------------------------------------

program
  .command('discover-tracker')
  .argument('<url>', 'announce URL (http/https/udp)')
  .option('--privacy <privacy>', 'public|private', 'private')
  .description('register a tracker from an announce URL (resolves DNS, schedules cert check)')
  .action(async (url: string, options: Record<string, string>) => {
    const c = container();
    const id = await c.queue.enqueue(
      buildJob.discoverTracker({ url, privacy: options.privacy ?? 'private' }),
    );
    await done(c, `job ${String(id)} enqueued: discover-tracker ${url}`);
  });

function trackerHostCommand(
  name: 'fetch-tracker-cert' | 'mark-tracker-dead',
  description: string,
): void {
  program
    .command(name)
    .argument('<host>')
    .description(description)
    .action(async (host: string) => {
      const c = container();
      const job =
        name === 'fetch-tracker-cert'
          ? buildJob.fetchTrackerCert({ host })
          : buildJob.markTrackerDead({ host });
      const id = await c.queue.enqueue(job);
      await done(c, `job ${String(id)} enqueued: ${name} ${host}`);
    });
}

trackerHostCommand('fetch-tracker-cert', 'probe a tracker over TLS and install its certificate');
trackerHostCommand(
  'mark-tracker-dead',
  'deactivate a tracker (blacklisted in DNS, removed from allow.p2p)',
);

program
  .command('renew-tracker-certs')
  .description('check every tracker whose certificate is due (cron entry point)')
  .action(async () => {
    const c = container();
    const today = new Date().toISOString().slice(0, 10);
    const id = await c.queue.enqueueUnique(buildJob.renewTrackerCerts({ today }));
    await done(
      c,
      id === undefined
        ? `renew-tracker-certs ${today} already pending`
        : `job ${String(id)} enqueued: renew-tracker-certs ${today}`,
    );
  });

// cron re-runs these blindly every tick: enqueueUnique keeps a stopped
// worker from accumulating a duplicate backlog (they are all idempotent)
function parameterlessTrackerCommand(
  name: 'import-blocklist-catalog' | 'update-blocklists' | 'render-whitelist',
  description: string,
  build: () => ReturnType<typeof buildJob.renderWhitelist>,
): void {
  program
    .command(name)
    .description(description)
    .action(async () => {
      const c = container();
      const id = await c.queue.enqueueUnique(build());
      await done(
        c,
        id === undefined ? `${name} already pending` : `job ${String(id)} enqueued: ${name}`,
      );
    });
}

parameterlessTrackerCommand(
  'import-blocklist-catalog',
  'import/refresh the iblocklist catalog into the database',
  () => buildJob.importBlocklistCatalog(),
);
parameterlessTrackerCommand(
  'update-blocklists',
  'download every enabled blocklist (verified) and refresh the merged cache',
  () => buildJob.updateBlocklists(),
);
parameterlessTrackerCommand(
  'render-whitelist',
  're-render the BIND blacklist zones and dnscrypt blocked-names',
  () => buildJob.renderWhitelist(),
);

program
  .command('apply-ipset')
  .description('load the merged blocklist into the kernel kobox-bl ipset (atomic swap)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.applyIpset());
    await done(
      c,
      id === undefined ? 'apply-ipset already pending' : `job ${String(id)} enqueued: apply-ipset`,
    );
  });

program
  .command('render-blocklist-filters')
  .argument('[username]')
  .description('re-render per-user rtorrent ipv4 filter files from the merged cache')
  .action(async (rawUser: string | undefined) => {
    const c = container();
    const username = rawUser === undefined ? undefined : Username.parse(rawUser).value;
    const id = await c.queue.enqueue(
      buildJob.renderBlocklistFilters(username === undefined ? {} : { username }),
    );
    await done(c, `job ${String(id)} enqueued: render-blocklist-filters ${username ?? '(all)'}`);
  });

function userAddressCommand(name: 'add-user-address' | 'remove-user-address'): void {
  program
    .command(name)
    .argument('<username>')
    .argument('<ipv4>')
    .description(`${name === 'add-user-address' ? 'allow' : 'revoke'} a user IPv4 in the whitelist`)
    .action(async (rawUser: string, ipv4: string) => {
      const c = container();
      const input = { username: Username.parse(rawUser).value, ipv4 };
      const job =
        name === 'add-user-address'
          ? buildJob.addUserAddress(input)
          : buildJob.removeUserAddress(input);
      const id = await c.queue.enqueue(job);
      await done(c, `job ${String(id)} enqueued: ${name} ${input.username} ${ipv4}`);
    });
}

userAddressCommand('add-user-address');
userAddressCommand('remove-user-address');

// ---- Security & Network (Phase 3) ---------------------------------------

program
  .command('apply-firewall')
  .description('reconcile the declarative default-deny firewall (guarded iptables-restore)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueue(buildJob.applyFirewall());
    await done(c, `job ${String(id)} enqueued: apply-firewall`);
  });

program
  .command('render-fail2ban')
  .description('re-render fail2ban jails (incl. publickey-flood) and reload when changed')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueue(buildJob.renderFail2ban());
    await done(c, `job ${String(id)} enqueued: render-fail2ban`);
  });

program
  .command('render-nfs-exports')
  .description("re-render the members' NFS home exports and reload when changed")
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueue(buildJob.renderNfsExports());
    await done(c, `job ${String(id)} enqueued: render-nfs-exports`);
  });

function userHostnameCommand(name: 'add-user-hostname' | 'remove-user-hostname'): void {
  program
    .command(name)
    .argument('<username>')
    .argument('<hostname>')
    .description(
      `${name === 'add-user-hostname' ? 'track' : 'stop tracking'} a DynDNS hostname for a user (restrict IP)`,
    )
    .action(async (rawUser: string, hostname: string) => {
      const c = container();
      const input = { username: Username.parse(rawUser).value, hostname };
      const job =
        name === 'add-user-hostname'
          ? buildJob.addUserHostname(input)
          : buildJob.removeUserHostname(input);
      const id = await c.queue.enqueue(job);
      await done(c, `job ${String(id)} enqueued: ${name} ${input.username} ${hostname}`);
    });
}

userHostnameCommand('add-user-hostname');
userHostnameCommand('remove-user-hostname');

program
  .command('resolve-dyndns')
  .description('re-resolve DynDNS hostnames; refreshes whitelist/firewall/fail2ban on change')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.resolveDynDns());
    await done(
      c,
      id === undefined
        ? 'resolve-dyndns already pending'
        : `job ${String(id)} enqueued: resolve-dyndns`,
    );
  });

program
  .command('evaluate-fair-use')
  .description('meter usage per user and run the graduated response (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.evaluateFairUse());
    await done(
      c,
      id === undefined
        ? 'evaluate-fair-use already pending'
        : `job ${String(id)} enqueued: evaluate-fair-use`,
    );
  });

program
  .command('send-mails')
  .description('flush the pending mail outbox through the Postfix relay (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.sendMails());
    await done(
      c,
      id === undefined ? 'send-mails already pending' : `job ${String(id)} enqueued: send-mails`,
    );
  });

program
  .command('index-media')
  .description('refresh the per-user media listing (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.indexMedia());
    await done(
      c,
      id === undefined ? 'index-media already pending' : `job ${String(id)} enqueued: index-media`,
    );
  });

program
  .command('restart-stalled-hash-checks')
  .description('restart what a member rTorrent left in a stalled hash queue (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.restartStalledHashChecks());
    await done(
      c,
      id === undefined
        ? 'restart-stalled-hash-checks already pending'
        : `job ${String(id)} enqueued: restart-stalled-hash-checks`,
    );
  });

program
  .command('pause-downloads-when-full')
  .description('pause the downloads of a member whose space is full (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.pauseDownloadsWhenFull());
    await done(
      c,
      id === undefined
        ? 'pause-downloads-when-full already pending'
        : `job ${String(id)} enqueued: pause-downloads-when-full`,
    );
  });

program
  .command('run-speedtest')
  .description('measure what the link can carry (saturates it: an admin action, never scheduled)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.runSpeedtest());
    await done(
      c,
      id === undefined
        ? 'a measurement is already running'
        : `job ${String(id)} enqueued: run-speedtest`,
    );
  });

program
  .command('check-package-updates')
  .description('record what apt considers upgradable (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.checkPackageUpdates());
    await done(
      c,
      id === undefined
        ? 'check-package-updates already pending'
        : `job ${String(id)} enqueued: check-package-updates`,
    );
  });

program
  .command('report-nightly-upgrades')
  .description("tell the operator what Debian's unattended upgrades did overnight (cron entry point)")
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.reportNightlyUpgrades());
    await done(
      c,
      id === undefined
        ? 'report-nightly-upgrades already pending'
        : `job ${String(id)} enqueued: report-nightly-upgrades`,
    );
  });

program
  .command('announce-restart')
  .description('tell the members the box restarts the next morning, when Debian awaits it (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.announceRestart());
    await done(
      c,
      id === undefined ? 'announce-restart already pending' : `job ${String(id)} enqueued: announce-restart`,
    );
  });

program
  .command('run-backup')
  .description('dump the database and KoBox configs into a TTL-rotated backup (cron entry point)')
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueueUnique(buildJob.runBackup());
    await done(
      c,
      id === undefined ? 'run-backup already pending' : `job ${String(id)} enqueued: run-backup`,
    );
  });

program
  .command('sample-disk-usage')
  .description('record what the disk holds for each member, for the portal to read')
  .action(async () => {
    const c = container();
    const pass = await c.useCases.sampleDiskUsage.execute();
    // informational: the pass went on, so the exit code stays 0
    for (const warning of diskUsagePassWarnings(pass)) {
      process.stderr.write(`${warningLine(warning)}\n`);
    }
    process.stdout.write('disk usage sampled\n');
  });

program
  .command('show-usage')
  .description('print per-user usage, fair-use state and recent audit events as JSON')
  .action(async () => {
    const c = container();
    const counters = new Map(
      (await c.usageMeter.readCounters()).map((counter) => [counter.username, counter]),
    );
    const rows = [];
    for (const user of await c.repo.listAll()) {
      const state = await c.fairUseRepo.getState(user.username);
      const events = await c.fairUseRepo.listEvents(user.username);
      rows.push({
        username: user.username.value,
        status: user.status.value,
        level: state.level,
        signIns: state.signInState,
        health: state.healthState,
        egressBytes: counters.get(user.username.value)?.egressBytes ?? 0,
        ingressBytes: counters.get(user.username.value)?.ingressBytes ?? 0,
        recentEvents: events.slice(-5),
      });
    }
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    c.db.close();
  });

// "clear" resets that budget dimension to the installation default; a number
// overrides it for this user only.
function parseOverride(raw: string | undefined): number | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === 'clear') {
    return null;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`expected a positive integer or "clear", got ${JSON.stringify(raw)}`);
  }
  return value;
}

program
  .command('set-fair-use-override')
  .argument('<username>')
  .option('--egress-bps <n|clear>', 'sustained egress budget override, bits per second')
  .option('--auth-per-hour <n|clear>', 'SSH auth rate budget override')
  .option('--throttle-bps <n|clear>', 'throttle target override, bits per second')
  .description('override the fair-use budget for one user (audited)')
  .action(async (username: string, options: Record<string, string>) => {
    const c = container();
    const egressLimitBps = parseOverride(options.egressBps);
    const authRatePerHour = parseOverride(options.authPerHour);
    const throttleToBps = parseOverride(options.throttleBps);
    const id = await c.queue.enqueue(
      buildJob.setFairUseOverride({
        username,
        ...(egressLimitBps !== undefined && { egressLimitBps }),
        ...(authRatePerHour !== undefined && { authRatePerHour }),
        ...(throttleToBps !== undefined && { throttleToBps }),
      }),
    );
    await done(c, `job ${String(id)} enqueued: set-fair-use-override ${username}`);
  });

program
  .command('render-openvpn')
  .description(
    're-render OpenVPN server configs and client profiles (no restart: tunnels stay up)',
  )
  .action(async () => {
    const c = container();
    const id = await c.queue.enqueue(buildJob.renderOpenVpn());
    await done(c, `job ${String(id)} enqueued: render-openvpn`);
  });

program
  .command('list-trackers')
  .description('print the tracker whitelist as JSON (operator view)')
  .action(async () => {
    const c = container();
    const rows = (await c.trackerRepo.listAll()).map((tracker) => ({
      host: tracker.host.value,
      proto: tracker.proto.value,
      port: tracker.port.value,
      privacy: tracker.privacy.value,
      active: tracker.isActive,
      dead: tracker.isDead,
      ssl: tracker.isSsl,
      checkState: tracker.checkState.value,
      certExpiration: tracker.certExpiry?.value ?? null,
      lastCheck: tracker.lastCheck ?? null,
      ipv4: tracker.ipv4.map((ip) => ip.value),
    }));
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    c.db.close();
  });

program
  .command('change-password')
  .argument('<username>')
  .description('change a user password (password read from stdin)')
  .action(async (raw: string) => {
    const { direct } = program.opts<GlobalOptions>();
    const username = Username.parse(raw);
    const password = await readPassword();
    const c = container();
    const job = await buildJob.changePassword({ username: username.value }, password, c.passwords);
    if (direct) {
      await c.direct.run(job);
      await done(c, `password changed for ${username.value}`);
      return;
    }
    const id = await c.queue.enqueue(job);
    await done(c, `job ${String(id)} enqueued: change-password ${username.value}`);
  });

program
  .command('set-user-role')
  .argument('<username>')
  .argument('<role>', ROLES.join(' | '))
  .description('move an existing user between portal admin and plain user')
  .action(async (rawUser: string, rawRole: string) => {
    const { direct } = program.opts<GlobalOptions>();
    const username = Username.parse(rawUser);
    const role = parseRole(rawRole);
    const c = container();
    const job = buildJob.setUserRole({ username: username.value, role });
    if (direct) {
      await c.direct.run(job);
      await done(c, `${username.value} is now ${role}`);
      return;
    }
    const id = await c.queue.enqueue(job);
    await done(c, `job ${String(id)} enqueued: set-user-role ${username.value} ${role}`);
  });

// ---- Installation & Provisioning (Phase 4) ------------------------------

program
  .command('install')
  .option('--allow-non-ext4', 'proceed on a non-ext4 root filesystem (containers/VMs)')
  .option('--manage-apt-sources', 'let KoBox own the apt sources (canonical deb822 for the target Debian release)')
  .description('install the KoBox stack on this host (direct root execution, resumable)')
  .action(async (options: Record<string, boolean | undefined>) => {
    const c = container();
    try {
      const wiring = await buildInstallation(c, {
        allowNonExt4: options.allowNonExt4 === true,
        manageAptSources: options.manageAptSources === true,
      });
      const report = await wiring.run.execute({ allowNonExt4: options.allowNonExt4 === true });
      const summary = {
        installed: report.installed,
        skipped: report.skipped,
        alreadyInstalled: report.alreadyInstalled,
        convergenceJobs: report.drainedJobs,
      };
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } finally {
      c.db.close();
    }
  });

program
  .command('migrate-from-mysb')
  .requiredOption('--dump <dir>', 'directory holding the frozen MySB dump (mysb.sqlite + sync/)')
  .option('--apply', 'write the import (default is a read-only dry-run)')
  .option('--dry-run', 'preview only, writing nothing (the default)')
  .description('import users and data from a frozen MySB dump (dry-run by default)')
  .action(async (options: { dump: string; apply?: boolean; dryRun?: boolean }) => {
    const c = container();
    try {
      const importer = buildMigrateFromMysb(c, { dumpDir: options.dump });
      const report = await importer.execute({ apply: options.apply === true });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } finally {
      c.db.close();
    }
  });

program
  .command('install-status')
  .description('print the component registry as JSON')
  .action(async () => {
    const c = container();
    try {
      const wiring = await buildInstallation(c, { allowNonExt4: false, manageAptSources: false });
      const rows = (await wiring.registry.list()).map((record) => ({
        name: record.name.value,
        state: record.state.value,
        version: record.version?.value ?? null,
        reason: record.reason ?? null,
        installedAt: record.installedAt ?? null,
      }));
      process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    } finally {
      c.db.close();
    }
  });

program
  .command('uninstall')
  .option('--yes', 'confirm the teardown')
  .description('uninstall KoBox-managed units and files (keeps packages, user data and the DB)')
  .action(async (options: Record<string, boolean | undefined>) => {
    if (options.yes !== true) {
      throw new Error('refusing to uninstall without --yes');
    }
    const c = container();
    try {
      const wiring = await buildInstallation(c, { allowNonExt4: false, manageAptSources: false });
      const report = await wiring.uninstall.execute();
      process.stdout.write(`${JSON.stringify({ uninstalled: report.uninstalled }, null, 2)}\n`);
    } finally {
      c.db.close();
    }
  });

program
  .command('configure-mail-relay')
  .requiredOption('--host <fqdn>', 'SMTP relay hostname')
  .requiredOption('--port <port>', 'SMTP relay port (e.g. 587)')
  .requiredOption('--user <login>', 'SASL login (password read from stdin)')
  .description('wire Postfix to an authenticated SMTP relay (direct root, secret stays on disk 0600)')
  .action(async (options: Record<string, string>) => {
    // stored the way the settings page stores it, so the page shows the relay
    // the box uses, then applied at once (root: it opens the sealed password)
    const password = RemotePassword.parse(await readStdin());
    const c = container();
    await c.saveMailRelay.execute({
      host: options.host ?? '',
      port: Number(options.port ?? '0'),
      user: options.user ?? '',
      password,
    });
    await c.maintenanceUseCases.applyMailRelay.execute();
    await done(c, 'postfix relay stored and configured (sasl_passwd 0600, postmap, reload)');
  });

program
  .command('migrate')
  .description('apply pending database migrations and exit (used by kobox upgrade)')
  .action(async () => {
    // migrations run inside KoboxDatabase.open — reaching this line means
    // the schema is current
    const c = container();
    await done(c, 'database schema is up to date');
  });

program
  .command('upgrade')
  .option('--to <ref>', 'git tag or commit to upgrade to (pinned, verified to exist)')
  .option('--rollback', 'switch back to the previous release')
  .option('--offline', 'skip git fetch (air-gapped or already-fetched repos)')
  .description('transactional upgrade: staged worktree, build, backup, migrate, atomic switch')
  .action(async (options: Record<string, string | boolean | undefined>) => {
    const c = container();
    try {
      const upgrade = buildUpgrade(c);
      const now = nowStamp();
      if (options.rollback === true) {
        const report = await upgrade.rollback({ now });
        process.stdout.write(`rolled back to ${report.to} (${report.path})\n`);
        return;
      }
      const to = typeof options.to === 'string' ? options.to : '';
      if (to === '') {
        throw new Error('kobox upgrade requires --to <ref> (or --rollback)');
      }
      const report = await upgrade.execute({
        to,
        now,
        ...(options.offline === true && { offline: true }),
      });
      process.stdout.write(
        `upgraded ${report.from ?? '(unrecorded)'} -> ${report.to} (${report.sha})\nDB backup: ${report.backupDir}\n`,
      );
    } finally {
      c.db.close();
    }
  });

program
  .command('weekly-maintenance')
  .description(
    'the Tuesday window: move to the newest green release, install it, restart the box if the members were told (cron entry point)',
  )
  .action(async () => {
    const c = container();
    try {
      await buildWeeklyMaintenance(c).execute();
    } finally {
      c.db.close();
    }
  });

program
  .command('boot-check')
  .description('say whether the box came back whole after starting (systemd timer entry point)')
  .action(async () => {
    const c = container();
    try {
      await buildBootCheck(c).execute();
    } finally {
      c.db.close();
    }
  });

program
  .command('restore-backup')
  .argument('<backupDir>', 'backup directory (e.g. /var/backups/kobox/20260725T053000Z)')
  .option('--yes', 'confirm the restore')
  .description('restore the database from a backup (stops the worker; old DB kept aside)')
  .action(async (backupDir: string, options: Record<string, boolean | undefined>) => {
    if (options.yes !== true) {
      throw new Error('refusing to restore without --yes');
    }
    // no container: opening the live DB here would hold the file we replace
    const runner = new ExecFileRunner();
    const restore = new RestoreBackup({
      backupHost: new BackupHostAdapter(runner),
      systemd: new SystemdAdapter(runner),
      liveDbPath: process.env.KOBOX_DB ?? DEFAULT_DB_PATH,
    });
    const report = await restore.execute({ backupDir });
    process.stdout.write(
      `restored ${report.restoredFrom}\nprevious database kept at ${report.asidePath}\n`,
    );
  });

program
  .command('doctor')
  .description('run health probes and print JSON results')
  .action(async () => {
    const c = container();
    // the printed shape stays the probes alone: scripts read this JSON
    const checks = (await new ProbeSeedboxHealth({ repo: c.repo, health: c.healthProbe }).execute()).map(
      ({ member: _member, ...check }) => check,
    );
    const healthy = checks.every((check) => check.state === 'healthy');
    process.stdout.write(`${JSON.stringify({ healthy, checks }, null, 2)}\n`);
    c.db.close();
    process.exitCode = healthy ? 0 : 1;
  });

program.parseAsync().catch((error: unknown) => {
  process.stderr.write(`${messageOf(error)}\n`);
  process.exitCode = 1;
});
