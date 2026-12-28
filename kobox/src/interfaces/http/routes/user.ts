import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AwaitJob } from '../../../application/jobs/AwaitJob.js';
import type { JobQueuePort } from '../../../application/jobs/JobQueuePort.js';
import type { VpnProfileStorePort } from '../../../application/portal/ports.js';

import { MediaPath, type MediaFile } from '../../../domain/media/MediaFile.js';
import { MediaOrder } from '../views/mediaOrder.js';
import type { MediaRepository } from '../../../domain/media/ports.js';
import { ComponentName } from '../../../domain/installation/ComponentName.js';
import type { ComponentRegistry } from '../../../domain/installation/ports.js';
import { Label } from '../../../domain/torrent/Label.js';
import { SshPublicKey } from '../../../domain/user/SshPublicKey.js';
import type {
  DiskUsageRepository,
  SshKeyRepository,
  VolumeSampleRepository,
} from '../../../domain/user/ports.js';
import { SyncMode } from '../../../domain/torrent/SyncMode.js';
import type {
  CleanupReportRepository,
  CleanupSnapshotRepository,
  SeedRuleRepository,
  SpacePreferenceRepository,
} from '../../../domain/space/ports.js';
import { AUTOMATIC_CLEANUPS, type AutomaticCleanup } from '../../../domain/space/AutomaticCleanup.js';
import { CLEANUP_TIMINGS, type CleanupTiming } from '../../../domain/space/CleanupTiming.js';
import type { CleanupReport } from '../../../domain/space/CleanupReport.js';
import { SEED_RULE_LIMITS, type SeedRule } from '../../../domain/space/SeedRule.js';
import { typedSeedRule } from '../typedSeedRule.js';
import { formatRatioBound } from '../views/ratio.js';
import type { TorrentInstanceRepository } from '../../../domain/torrent/ports.js';
import type { SyncDestinationRepository, SyncTransferRepository } from '../../../domain/sync/ports.js';
import type { SetSyncDestination } from '../../../application/sync/SetSyncDestination.js';
import { departureOf, type Departure } from '../../../domain/sync/Departure.js';
import { LoneFilePlacement } from '../../../domain/sync/LoneFilePlacement.js';
import { RemoteAccount } from '../../../domain/sync/RemoteAccount.js';
import { RemoteHost } from '../../../domain/sync/RemoteHost.js';
import { RemotePassword } from '../../../domain/sync/RemotePassword.js';
import { RemotePath } from '../../../domain/sync/RemotePath.js';
import { RemotePort } from '../../../domain/sync/RemotePort.js';
import { SendHour } from '../../../domain/sync/SendHour.js';
import { TransferBatchSize } from '../../../domain/sync/TransferBatchSize.js';
import type { Username } from '../../../domain/user/Username.js';
import type { PortalCredentials, PortalCredentialsPort } from '../../../domain/portal/ports.js';
import type { AuthenticatedSession as PortalSession } from '../../../application/portal/Authenticate.js';
import type { IssueAppToken } from '../../../application/portal/IssueAppToken.js';
import type { AppToken } from '../../../domain/portal/AppToken.js';
import { AppTokenId } from '../../../domain/portal/AppTokenId.js';
import { AppTokenName, InvalidAppTokenNameError } from '../../../domain/portal/AppTokenName.js';
import { AppTokenNameTakenError, TooManyAppTokensError } from '../../../domain/portal/MemberAppTokens.js';
import { DomainError } from '../../../domain/shared/DomainError.js';
import type { DynDnsBindingRepository, FairUseRepository } from '../../../domain/security/ports.js';
import { VPN_VARIANTS, type VpnVariant } from '../../../domain/security/vpn.js';
import type {
  PasswordSealerPort,
  UserRepository,
} from '../../../domain/user/ports.js';
import type { SeedboxUser } from '../../../domain/user/SeedboxUser.js';
import { buildJob } from '../../cli/buildJob.js';
import { CLEANUP_MAX_TORRENTS } from '../../../application/jobs/contract.js';
import { InfoHash } from '../../../domain/torrent/InfoHash.js';
import { passwordField } from '../passwordField.js';
import { flashOf, redirectWithFlash, viewerOf, type Guards, redirectOnceApplied } from '../guards.js';
import type { Viewer } from '../views/layout.js';
import {
  accessPage,
  twoStepSetupPage,
  adminHomePage,
  filesPage,
  mediaPage,
  mediaWatchPage,
  passwordPage,
  rutorrentPage,
  userHomePage,
  type AccessFacts,
  type FleetRow,
  type MemberHostname,
  type SignalRow,
} from '../views/userPages.js';
import { measuredSpace } from '../views/space.js';
import { syncPage } from '../views/syncPage.js';
import { spaceCleanupPage } from '../views/spaceCleanupPage.js';
import { cleanupListOf } from './cleanupList.js';
import { LANGUAGES, Language } from '../../../domain/portal/Language.js';
import { BROWSER_CHOICE } from '../browserLanguage.js';
import { IPV4_PATTERN, IpAddress } from '../../../domain/shared/IpAddress.js';
import { DynDnsHost, InvalidDynDnsHostError } from '../../../domain/security/DynDnsHost.js';
import { DEFAULT_TRANSFER_MAILS, TRANSFER_MAILS } from '../../../domain/sync/TransferMails.js';
import type { BlocklistRepository, UserAddressRepository } from '../../../domain/tracker/ports.js';
import { blocklistCoverage } from '../../../domain/tracker/BlocklistCoverage.js';
import type { TwoStepSetup } from '../../../application/portal/TwoStepSetup.js';
import type { ConfirmCurrentPassword } from '../../../application/portal/ConfirmCurrentPassword.js';
import type { Logger } from '../../../infrastructure/logging/logger.js';
import { CLEANUP_PAGE, CLEANUP_RECALCULATE } from '../../../application/space/cleanupPage.js';

const categorySchema = z.object({ label: z.string().min(1).max(64) });
const appTokenSchema = z.object({ name: z.string().max(200) });

// What the Access page says when a token cannot be made; undefined for an
// error that is not a refusal.
function appTokenRefusal(error: unknown): string | undefined {
  if (error instanceof InvalidAppTokenNameError) {
    return 'Give the token a name of 40 characters at most, such as the app it is for.';
  }
  if (error instanceof AppTokenNameTakenError) {
    return 'You already have a token with that name. Pick another name, or throw the old one away first.';
  }
  if (error instanceof TooManyAppTokensError) {
    return 'You have as many tokens as allowed. Throw away one you no longer use first.';
  }
  return undefined;
}
const categoryRenameSchema = z.object({
  label: z.string().min(1).max(64),
  to: z.string().min(1).max(64),
});
const retrySchema = z.object({ id: z.coerce.number().int().positive() });
// what putting a transfer back in the queue tells the member, by when it leaves
const REQUEUED: Readonly<Record<Departure, string>> = {
  'straight-away': 'Back in the queue. It goes out now.',
  'at-send-hour': 'Back in the queue. It goes out at your send hour.',
};
const destinationSchema = z.object({
  host: z.string().min(1).max(253),
  port: z.coerce.number().int().min(1).max(65535),
  account: z.string().min(1).max(64),
  // empty means "keep the stored one": a form cannot show a password back
  password: z.string().max(256).optional(),
  path: z.string().min(1).max(512),
  batchSize: z.coerce.number().int().min(0).max(1000),
  placement: z.string().min(1).max(32),
  sendHour: z.coerce.number().int().min(0).max(23),
  transferMails: z.enum(TRANSFER_MAILS).default(DEFAULT_TRANSFER_MAILS),
});
const categoryModeSchema = z.object({
  label: z.string().min(1).max(64),
  mode: z.string().min(1).max(16),
});

// The boxes a member left checked: one `pick` arrives as a string, several
// as a list. Never more than one cleanup job can carry.
const pickSchema = z.object({
  pick: z.union([z.string(), z.array(z.string()).max(CLEANUP_MAX_TORRENTS)]).optional(),
});

// The info hashes a member left checked, or undefined when the form is not one
// this page sends.
function pickedFrom(body: unknown): readonly InfoHash[] | undefined {
  const parsed = pickSchema.safeParse(body);
  if (!parsed.success) {
    return undefined;
  }
  try {
    return [parsed.data.pick ?? []].flat().map((raw) => InfoHash.parse(raw));
  } catch (error) {
    if (error instanceof DomainError) {
      return undefined;
    }
    throw error;
  }
}

const LOCKED_OUT = 'Too many attempts: account temporarily locked.';

const passwordSchema = z.object({
  current: z.string().min(1).max(1024),
  next: passwordField,
});

// "Same as my browser": the member's credentials with no stored language.
function withoutLanguageChoice({
  language: _previous,
  ...rest
}: PortalCredentials): PortalCredentials {
  return rest;
}

function isVpnVariant(raw: string): raw is VpnVariant {
  return (VPN_VARIANTS as readonly string[]).includes(raw);
}

// A file is served only when it parses as a relative path AND appears in this
// user's own index. Two independent gates: a crafted path cannot escape, and a
// valid-looking path belonging to someone else is simply not found.
async function ownFile(
  deps: Pick<UserRoutesDeps, 'media'>,
  session: { readonly username: Username },
  request: { readonly query: unknown },
): Promise<MediaFile | undefined> {
  const raw = (request.query as Record<string, unknown>).path;
  if (typeof raw !== 'string') {
    return undefined;
  }
  let path: MediaPath;
  try {
    path = MediaPath.parse(raw);
  } catch (error) {
    if (error instanceof DomainError) {
      return undefined;
    }
    throw error;
  }
  return deps.media.find(session.username, path);
}

export interface UserRoutesDeps {
  readonly now: () => string;
  readonly sshKeys: SshKeyRepository;
  readonly components: ComponentRegistry;
  // the box's own address in the usual tunnel, where the network share lives
  readonly boxInVpn: string;
  // where SFTP answers, shown beside the member's key
  readonly sshPort: number;
  // Nextcloud's SSO app is in place: it opens the session of the member signed
  // in here, but only from its own login page
  readonly nextcloudSignsInFromPortal: boolean;
  readonly users: UserRepository;
  readonly addresses: UserAddressRepository;
  readonly bindings: DynDnsBindingRepository;
  readonly blocklists: BlocklistRepository;
  readonly twoStepSetup: TwoStepSetup;
  readonly nowMs: () => number;
  readonly fairUse: FairUseRepository;
  readonly queue: JobQueuePort;
  readonly awaitJob: AwaitJob;
  readonly confirmCurrentPassword: ConfirmCurrentPassword;
  readonly logger?: Logger;
  readonly passwords: PasswordSealerPort;
  readonly credentials: PortalCredentialsPort;
  readonly issueAppToken: IssueAppToken;
  readonly profiles: VpnProfileStorePort;
  readonly media: MediaRepository;
  readonly instances: TorrentInstanceRepository;
  readonly destinations: SyncDestinationRepository;
  // seals with the PUBLIC half of the host key; it can never open one back
  readonly setDestination: SetSyncDestination;
  readonly transfers: SyncTransferRepository;
  // what the hourly pass measured of the member's space and of the disk
  readonly diskSamples: DiskUsageRepository;
  readonly volumeSamples: VolumeSampleRepository;
  // what the hourly pass judged the member could clean
  readonly cleanupSnapshots: CleanupSnapshotRepository;
  // what the member's last cleanups deleted and kept, by hand and on its own
  readonly cleanupReports: CleanupReportRepository;
  // what the member lets KoBox delete on its own, and the rule they answer to
  readonly spacePreferences: Pick<SpacePreferenceRepository, 'find' | 'findSeedRule' | 'findFolderSeedRules'>;
  // the box's rule, which a member keeps until they set their own
  readonly seedRule: Pick<SeedRuleRepository, 'get'>;
}

// One channel of the console, assembled from what the portal can read in the
// database alone: the fair-use verdict and the last usage sample.
async function signalRowFor(
  deps: Pick<UserRoutesDeps, 'fairUse'>,
  user: SeedboxUser,
): Promise<SignalRow> {
  const state = await deps.fairUse.getState(user.username);
  const sample = await deps.fairUse.lastSample(user.username);
  return {
    username: user.username.value,
    suspended: user.status.isSuspended(),
    healthy: state.healthState === 'healthy',
    level: state.level,
    egressBytes: sample?.egressBytes ?? 0,
    quotaGib: user.quota.toGib(),
  };
}

// The latest of what KoBox deleted on its own for the member, once their space
// ran short or as their rule allowed, while the home still shows it.
async function automaticReportOf(
  deps: Pick<UserRoutesDeps, 'cleanupReports' | 'now'>,
  username: Username,
): Promise<CleanupReport | undefined> {
  const reports = await Promise.all([
    deps.cleanupReports.findTriggeredBy(username, 'automatic'),
    deps.cleanupReports.findTriggeredBy(username, 'ruleMet'),
  ]);
  // stamps compare as strings in time
  const [latest] = reports
    .filter((report) => report !== undefined)
    .sort((a, b) => b.at.localeCompare(a.at));
  return latest?.isShownOnHome(deps.now()) === true ? latest : undefined;
}

// What the member lets KoBox delete on its own, and when.
async function automaticCleanupFacts(
  deps: Pick<UserRoutesDeps, 'spacePreferences'>,
  username: Username,
): Promise<{ readonly automaticCleanup: AutomaticCleanup; readonly cleanupTiming: CleanupTiming }> {
  const { automatic, timing } = await deps.spacePreferences.find(username);
  return { automaticCleanup: automatic, cleanupTiming: timing };
}

// The rule a member's torrents answer to, and the box's they may keep.
async function seedRuleFacts(
  deps: Pick<UserRoutesDeps, 'spacePreferences' | 'seedRule' | 'instances'>,
  username: Username,
): Promise<AccessFacts['seedRule']> {
  const instance = await deps.instances.findByUsername(username);
  return {
    box: await deps.seedRule.get(),
    choice: await deps.spacePreferences.findSeedRule(username),
    folders: await deps.spacePreferences.findFolderSeedRules(username),
    // the folders the member named; the root watch dir has no label
    memberFolders: (instance?.watchDirs ?? []).flatMap((dir) => (dir.label === undefined ? [] : [dir.label])),
  };
}

// The name members reach the box by over SFTP: only known when the operator
// configured one, so a page shows it rather than guessing.
// The firewall filters IPv4 only, so an IPv6 visitor has nothing to declare.
function visitorAddress(raw: string): IpAddress | undefined {
  return IPV4_PATTERN.test(raw) ? IpAddress.parse(raw) : undefined;
}

// A folder name from a form: undefined when it could not be a directory name.
function parseLabel(raw: string): Label | undefined {
  try {
    return Label.parse(raw);
  } catch (error) {
    if (error instanceof DomainError) {
      return undefined;
    }
    throw error;
  }
}

function sftpHostName(): string | undefined {
  const host = process.env.KOBOX_VPN_REMOTE;
  return host === undefined || host === '' ? undefined : host;
}

// The cookie ruTorrent's lang/langs.js reads its language from.
const RUTORRENT_LANGUAGE_COOKIE = 'Language';

export function registerUserRoutes(
  server: FastifyInstance,
  deps: UserRoutesDeps,
  guards: Guards,
): void {
  // Everyone's own seedbox, admins included: an admin is a member too.
  server.get('/', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const user = await deps.users.findByUsername(session.username);
    if (user === undefined) {
      return reply.code(303).header('location', '/login').send();
    }
    return reply
      .type('text/html')
      .send(
        userHomePage(
          user,
          viewerOf(session, request),
          await signalRowFor(deps, user),
          measuredSpace(
            user,
            await deps.diskSamples.find(user.username),
            await deps.volumeSamples.find(),
          ),
          (await cleanupListOf(deps, user.username))?.proposal.freed(),
          await automaticReportOf(deps, user.username),
          deps.now(),
          flashOf(request),
        ),
      );
  });

  server.get(CLEANUP_PAGE, async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    return reply
      .type('text/html')
      .send(
        spaceCleanupPage(
          viewerOf(session, request),
          {
            list: await cleanupListOf(deps, session.username),
            report: await deps.cleanupReports.find(session.username),
          },
          flashOf(request),
        ),
      );
  });

  // Counts again what the boxes the member left checked would free. A POST,
  // since the form carries the CSRF token, which must never end up in an
  // address; and it draws the page itself, so no list of hashes travels in a
  // redirect either.
  server.post(CLEANUP_RECALCULATE, async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const picked = pickedFrom(request.body);
    if (picked === undefined) {
      return reply.code(400).send();
    }
    const list = await cleanupListOf(deps, session.username);
    return reply
      .type('text/html')
      .send(
        spaceCleanupPage(viewerOf(session, request), {
          list: list === undefined ? undefined : { ...list, proposal: list.proposal.pick(picked) },
          report: await deps.cleanupReports.find(session.username),
        }),
      );
  });

  // The username comes from the session, never from the form: a member only
  // ever cleans their own space. The worker judges each torrent again live.
  server.post(CLEANUP_PAGE, async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const picked = pickedFrom(request.body);
    if (picked === undefined) {
      return reply.code(400).send();
    }
    if (picked.length === 0) {
      return redirectWithFlash(reply, CLEANUP_PAGE, 'You did not choose anything to delete.');
    }
    const job = await deps.queue.enqueue(
      buildJob.cleanUpSpace({
        username: session.username.value,
        infoHashes: picked.map((infoHash) => infoHash.value),
      }),
    );
    return redirectOnceApplied(
      reply,
      deps.awaitJob,
      job,
      CLEANUP_PAGE,
      'Cleanup done. The list and your space are up to date.',
    );
  });

  server.get('/files', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const nextcloud = await deps.components.get(ComponentName.parse('nextcloud'));
    return reply.type('text/html').send(
      filesPage(viewerOf(session, request), {
        username: session.username.value,
        nextcloudInstalled: nextcloud?.state.value === 'installed',
        nextcloudHref: deps.nextcloudSignsInFromPortal
          ? // its login page reads the name nginx passes, then goes back to a
            // page of a domain Nextcloud trusts, the one the member came by
            `/nextcloud/index.php/apps/user_saml/saml/login?originalUrl=${encodeURIComponent(
              `https://${request.hostname}/nextcloud/index.php/apps/files/`,
            )}`
          : '/nextcloud/',
        // without a configured name, the one the portal was opened by is the box
        sftpHost: sftpHostName() ?? request.hostname,
        boxInVpn: deps.boxInVpn,
      }),
    );
  });

  // Where administration opens: the whole fleet at a glance.
  server.get('/admin', async (request, reply) => {
    const session = await guards.requireAdmin(request, reply);
    if (session === undefined) {
      return;
    }
    const rows: FleetRow[] = [];
    for (const user of await deps.users.listAll()) {
      rows.push(await signalRowFor(deps, user));
    }
    const coverage = blocklistCoverage(await deps.blocklists.listAll());
    return reply
      .type('text/html')
      .send(adminHomePage(rows, coverage, viewerOf(session, request), flashOf(request)));
  });

  server.get('/password', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    return reply.type('text/html').send(passwordPage(viewerOf(session, request)));
  });

  // the line a wrong sign-in leaves: fail2ban counts guesses made with a
  // session in hand like any other
  const logGuess = (request: FastifyRequest, who: string, reason: string): void => {
    deps.logger?.warn(`portal login failed for ${who} from ${request.ip} (${reason})`);
  };

  server.post('/password', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = passwordSchema.safeParse(request.body);
    if (!parsed.success) {
      const refusal = parsed.error.issues.find((issue) => issue.path[0] === 'next');
      const viewer = viewerOf(session, request);
      // the reason is the domain's own words, in English; the sentence around
      // it is filled here, and the page shows an unknown key as it is
      return reply
        .code(200)
        .type('text/html')
        .send(
          passwordPage(
            viewer,
            refusal === undefined
              ? 'Please fill in both passwords.'
              : viewer.t('Please choose another new password: {reason}.', {
                  reason: refusal.message,
                }),
          ),
        );
    }
    // a current password the domain would refuse cannot be the right one, and
    // must read as incorrect rather than throw into a 500
    const current = passwordField.safeParse(parsed.data.current);
    const check = current.success
      ? await deps.confirmCurrentPassword.execute({
          username: session.username,
          password: current.data,
          now: deps.now(),
        })
      : 'wrong';
    if (check !== 'right') {
      logGuess(request, session.username.value, check);
      return reply
        .code(200)
        .type('text/html')
        .send(
          passwordPage(
            viewerOf(session, request),
            check === 'locked' ? LOCKED_OUT : 'Your current password is incorrect.',
          ),
        );
    }
    const change = await buildJob.changePassword(
      { username: session.username.value },
      parsed.data.next,
      deps.passwords,
    );
    const job = await deps.queue.enqueue(change);
    return redirectOnceApplied(reply, deps.awaitJob, job, '/password', 'Password changed.');
  });

  // The folders a member actually has, read from their instance: the media page
  // groups by them, and must never disagree with Folders about what exists.
  const foldersOf = async (username: Username): Promise<readonly Label[]> => {
    const instance = await deps.instances.findByUsername(username);
    return (instance?.watchDirs ?? [])
      .map((dir) => dir.label)
      .filter((label): label is Label => label !== undefined);
  };

  // A member's own declared addresses and where this request comes from. The
  // list is filtered to the signed-in member: nobody sees anyone else's.
  const addressFacts = async (
    username: Username,
    requestIp: string,
  ): Promise<{
    addresses: readonly string[];
    hostnames: readonly MemberHostname[];
    currentAddress?: string;
  }> => {
    const current = visitorAddress(requestIp);
    const hostnames = (await deps.bindings.listHostnames())
      .filter((binding) => binding.username.equals(username))
      .map((binding) => ({
        host: binding.host.value,
        ...(binding.resolvedIp !== undefined && { pointsAt: binding.resolvedIp.value }),
      }));
    // an address a name points at is the name's: it comes and goes with it
    const named = new Set(hostnames.map((hostname) => hostname.pointsAt));
    const addresses = (await deps.addresses.listAll())
      .filter((address) => address.username.equals(username) && !named.has(address.ip.value))
      .map((address) => address.ip.value);
    return {
      addresses,
      hostnames,
      ...(current !== undefined && { currentAddress: current.value }),
    };
  };

  const addressSchema = z.object({ ipv4: z.string().max(15) });

  const sshKeySchema = z.object({ key: z.string().min(32).max(1024) });

  server.post('/access/ssh-key', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = sshKeySchema.safeParse(request.body);
    if (!parsed.success) {
      return redirectWithFlash(reply, '/access', 'That does not look like a public key.');
    }
    // parsed here so a bad paste is a form error rather than a job that fails
    // out of sight, and so the member sees why
    try {
      SshPublicKey.parse(parsed.data.key);
    } catch (error) {
      return redirectWithFlash(
        reply,
        '/access',
        error instanceof Error ? error.message : 'That does not look like a public key.',
      );
    }
    const job = await deps.queue.enqueue(
      buildJob.setSshKey({ username: session.username.value, key: parsed.data.key }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Key installed.');
  });

  // The address is the one the request came from, never one typed in: a member
  // can only open the box to a place they are actually standing in.
  server.post('/access/addresses/add-current', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const ip = visitorAddress(request.ip);
    if (ip === undefined) {
      return redirectWithFlash(
        reply,
        '/access',
        'You are connecting over IPv6. Only IPv4 addresses can be declared.',
      );
    }
    const job = await deps.queue.enqueue(
      buildJob.addUserAddress({ username: session.username.value, ipv4: ip.value }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Address added.');
  });

  // An address typed in, for a place the member is not at right now (the NAS
  // at home, the office). Only one the internet can connect from opens anything.
  server.post('/access/addresses/add', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = addressSchema.safeParse(request.body);
    if (!parsed.success || !IPV4_PATTERN.test(parsed.data.ipv4)) {
      return redirectWithFlash(reply, '/access', 'That is not an IPv4 address, like 203.0.113.20.');
    }
    const ip = IpAddress.parse(parsed.data.ipv4);
    if (!ip.isPublic) {
      return redirectWithFlash(
        reply,
        '/access',
        'That address only exists inside a home or office network. Declare the one that place shows to the internet.',
      );
    }
    const job = await deps.queue.enqueue(
      buildJob.addUserAddress({ username: session.username.value, ipv4: ip.value }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Address added.');
  });

  const hostnameSchema = z.object({ hostname: z.string().max(253) });

  // A name kept up to date by the member's router or a dynamic DNS service: the
  // box looks it up every few minutes and follows the address it points at.
  server.post('/access/hostnames/add', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = hostnameSchema.safeParse(request.body);
    let host: DynDnsHost;
    try {
      host = DynDnsHost.parse(parsed.success ? parsed.data.hostname : '');
    } catch (error) {
      if (!(error instanceof InvalidDynDnsHostError)) {
        throw error;
      }
      return redirectWithFlash(
        reply,
        '/access',
        'That is not a hostname, like myhome.duckdns.org. For a fixed address, use the field above.',
      );
    }
    const job = await deps.queue.enqueue(
      buildJob.addUserHostname({ username: session.username.value, hostname: host.value }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Hostname added. Its address opens within five minutes.');
  });

  server.post('/access/hostnames/remove', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = hostnameSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    // the same guard as for addresses: only a name of their own is queued
    const { hostnames } = await addressFacts(session.username, request.ip);
    if (!hostnames.some((hostname) => hostname.host === parsed.data.hostname)) {
      return reply.code(404).send();
    }
    const job = await deps.queue.enqueue(
      buildJob.removeUserHostname({
        username: session.username.value,
        hostname: parsed.data.hostname,
      }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Hostname removed.');
  });

  const twoStepCodeSchema = z.object({ code: z.string().regex(/^[0-9]{6}$/) });

  server.post('/access/two-step/start', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = twoStepCodeSchema.safeParse(request.body);
    const outcome = await deps.twoStepSetup.begin({
      username: session.username,
      now: deps.now(),
      nowMs: deps.nowMs(),
      ...(parsed.success && { code: parsed.data.code }),
    });
    if (outcome.ok) {
      return reply
        .type('text/html')
        .send(twoStepSetupPage(viewerOf(session, request), session.username.value, outcome.secret.value));
    }
    if (outcome.reason === 'no-login') {
      return reply.code(404).send();
    }
    logGuess(request, '<two-step>', outcome.reason);
    return redirectWithFlash(
      reply,
      '/access',
      outcome.reason === 'locked' ? LOCKED_OUT : 'That code did not work: your current app stays.',
    );
  });

  server.post('/access/two-step/confirm', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = twoStepCodeSchema.safeParse(request.body);
    // not counted: the key being confirmed was just shown to whoever types
    const ok =
      parsed.success &&
      (await deps.twoStepSetup.confirm({
        username: session.username,
        code: parsed.data.code,
        now: deps.now(),
        nowMs: deps.nowMs(),
      }));
    return redirectWithFlash(
      reply,
      '/access',
      ok ? 'Two-step sign-in is on.' : 'That code did not work. Set it up again.',
    );
  });

  server.post('/access/two-step/stop', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = twoStepCodeSchema.safeParse(request.body);
    const outcome = parsed.success
      ? await deps.twoStepSetup.turnOff({
          username: session.username,
          code: parsed.data.code,
          now: deps.now(),
          nowMs: deps.nowMs(),
        })
      : 'wrong-code';
    if (outcome === 'off' || outcome === 'not-on') {
      return redirectWithFlash(reply, '/access', 'Two-step sign-in is off.');
    }
    logGuess(request, '<two-step>', outcome);
    return redirectWithFlash(
      reply,
      '/access',
      outcome === 'locked' ? LOCKED_OUT : 'That code did not work: it stays on.',
    );
  });

  server.post('/access/addresses/remove', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = addressSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    // the job is keyed on the member, so another member's address could not be
    // touched anyway; refusing here keeps a forged form from queueing no-ops
    const { addresses } = await addressFacts(session.username, request.ip);
    if (!addresses.includes(parsed.data.ipv4)) {
      return reply.code(404).send();
    }
    const job = await deps.queue.enqueue(
      buildJob.removeUserAddress({ username: session.username.value, ipv4: parsed.data.ipv4 }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Address removed.');
  });

  server.post('/access/ssh-key/remove', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const job = await deps.queue.enqueue(buildJob.removeSshKey({ username: session.username.value }));
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Key removed.');
  });

  server.post('/rutorrent/restart', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    // the username comes from the session, never the body: a user can only
    // restart their own instance
    const job = await deps.queue.enqueue(buildJob.restartRtorrent({ username: session.username.value }));
    return redirectOnceApplied(reply, deps.awaitJob, job, '/rutorrent', 'Your rTorrent restarted.');
  });

  // The member's folders that hold a download, as the index last saw them. The
  // worker checks the disk again before it removes anything: this is what the
  // page explains, not what keeps the files safe.
  const foldersHoldingDownloads = async (username: Username): Promise<ReadonlySet<string>> =>
    new Set((await deps.media.listFor(username)).map((file) => file.path.category));

  // A flash naming a folder cannot be a fixed sentence looked up at render, so
  // it leaves already in the reader's language; a translated sentence matches no
  // key and renders as it came.
  const holdsDownloadsFlash = (label: Label, viewer: Viewer): string =>
    viewer.t('{folder} still holds downloads: they seed from its path. Remove them first, then the folder.', { folder: label.value });

  server.get('/sync', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const instance = await deps.instances.findByUsername(session.username);
    // the root watch dir is everything without a label: it is not a folder a
    // member named, and it cannot be synchronised
    const categories = (instance?.watchDirs ?? []).filter((dir) => dir.label !== undefined);
    const destination = await deps.destinations.findByUsername(session.username);
    const transfers = await deps.transfers.listRecent(session.username, 25);
    const holding = await foldersHoldingDownloads(session.username);
    return reply
      .type('text/html')
      .send(
        syncPage(
          { categories, holding },
          destination,
          transfers,
          viewerOf(session, request),
          flashOf(request),
        ),
      );
  });

  server.post('/sync/categories', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = categorySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    let label: Label;
    try {
      label = Label.parse(parsed.data.label);
    } catch (error) {
      if (error instanceof DomainError) {
        return reply.code(400).send();
      }
      throw error;
    }
    // the username comes from the session, never from the form: a member can
    // only ever create a folder for themselves
    const job = await deps.queue.enqueue(
      buildJob.addWatchDir({ username: session.username.value, label: label.value }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job,
      '/sync',
      viewerOf(session, request).t('{folder} folder created.', { folder: label.value }),
    );
  });

  server.post('/sync/categories/mode', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = categoryModeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    let label: Label;
    let mode: SyncMode;
    try {
      label = Label.parse(parsed.data.label);
      mode = SyncMode.parse(parsed.data.mode);
    } catch (error) {
      if (error instanceof DomainError) {
        return reply.code(400).send();
      }
      throw error;
    }
    const job = await deps.queue.enqueue(
      buildJob.setCategorySyncMode({
        username: session.username.value,
        label: label.value,
        mode: mode.value,
      }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job,
      '/sync',
      viewerOf(session, request).t('Saved what happens to {folder}.', { folder: label.value }),
    );
  });

  // A folder set to send only queues what finishes from then on; this sends
  // what it already held. The worker skips anything already queued or sent.
  server.post('/sync/categories/send-existing', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = categorySchema.safeParse(request.body);
    const label = parsed.success ? parseLabel(parsed.data.label) : undefined;
    if (label === undefined) {
      return reply.code(400).send();
    }
    const instance = await deps.instances.findByUsername(session.username);
    if (instance?.hasFolder(label) !== true) {
      return reply.code(404).send();
    }
    if (!instance.sendsFolder(label)) {
      return redirectWithFlash(
        reply,
        '/sync',
        viewerOf(session, request).t('{folder} keeps everything here. Choose when it goes out first.', {
          folder: label.value,
        }),
      );
    }
    const job = await deps.queue.enqueue(
      buildJob.queueFolderBacklog({ username: session.username.value, label: label.value }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job,
      '/sync',
      viewerOf(session, request).t(
        'What {folder} already held is queued. Anything already sent stays as it is.',
        { folder: label.value },
      ),
    );
  });

  server.post('/sync/categories/remove', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = categorySchema.safeParse(request.body);
    const label = parsed.success ? parseLabel(parsed.data.label) : undefined;
    if (label === undefined) {
      return reply.code(400).send();
    }
    const instance = await deps.instances.findByUsername(session.username);
    if (instance?.hasFolder(label) !== true) {
      return reply.code(404).send();
    }
    if ((await foldersHoldingDownloads(session.username)).has(label.value)) {
      return redirectWithFlash(reply, '/sync', holdsDownloadsFlash(label, viewerOf(session, request)));
    }
    const job = await deps.queue.enqueue(
      buildJob.removeWatchDir({ username: session.username.value, label: label.value }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job,
      '/sync',
      viewerOf(session, request).t('{folder} folder removed.', { folder: label.value }),
    );
  });

  server.post('/sync/categories/rename', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = categoryRenameSchema.safeParse(request.body);
    const label = parsed.success ? parseLabel(parsed.data.label) : undefined;
    const to = parsed.success ? parseLabel(parsed.data.to) : undefined;
    if (label === undefined || to === undefined) {
      return reply.code(400).send();
    }
    const instance = await deps.instances.findByUsername(session.username);
    if (instance?.hasFolder(label) !== true) {
      return reply.code(404).send();
    }
    const viewer = viewerOf(session, request);
    if (instance.hasFolder(to)) {
      return redirectWithFlash(
        reply,
        '/sync',
        viewer.t('There is already a folder named {folder}.', { folder: to.value }),
      );
    }
    if ((await foldersHoldingDownloads(session.username)).has(label.value)) {
      return redirectWithFlash(reply, '/sync', holdsDownloadsFlash(label, viewer));
    }
    const job = await deps.queue.enqueue(
      buildJob.renameWatchDir({
        username: session.username.value,
        label: label.value,
        to: to.value,
      }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job,
      '/sync',
      viewer.t('{from} renamed to {to}.', { from: label.value, to: to.value }),
    );
  });

  server.post('/sync/destination', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = destinationSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    const form = parsed.data;
    let check: number | undefined;
    try {
      // every field becomes a value object before it can reach a command line:
      // a host starting with a dash would be an ssh option, not a host
      check = await deps.setDestination.execute({
        username: session.username,
        host: RemoteHost.parse(form.host),
        port: RemotePort.parse(form.port),
        account: RemoteAccount.parse(form.account),
        path: RemotePath.parse(form.path),
        batchSize: TransferBatchSize.parse(form.batchSize),
        placement: LoneFilePlacement.parse(form.placement),
        sendHour: SendHour.parse(form.sendHour),
        transferMails: form.transferMails,
        ...(form.password !== undefined &&
          form.password !== '' && { password: RemotePassword.parse(form.password) }),
      });
    } catch (error) {
      if (error instanceof DomainError) {
        return redirectWithFlash(reply, '/sync', error.message);
      }
      throw error;
    }
    // saving tests the connection: the page waits for what it found
    if (check === undefined) {
      return redirectWithFlash(reply, '/sync', 'Saved. A test is already running.');
    }
    return redirectOnceApplied(reply, deps.awaitJob, check, '/sync', 'Saved, and the connection tested.');
  });

  server.post('/sync/destination/test', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    // the portal cannot open the sealed password, so it cannot run this itself:
    // it asks the root worker, which holds the private half of the host key
    // the member testing it may accept a reinstalled machine's new identity:
    // the one place that ever does (see HostKeyTrust)
    const id = await deps.queue.enqueueUnique(
      buildJob.checkSyncDestination({ username: session.username.value, trust: 'accept-presented' }),
    );
    // like saving, the page waits for what the test found
    if (id === undefined) {
      return redirectWithFlash(reply, '/sync', 'A test is already running.');
    }
    return redirectOnceApplied(reply, deps.awaitJob, id, '/sync', 'Connection tested.');
  });

  server.post('/sync/transfers/retry', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = retrySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    // the worker owns the queue; ownership of the row is checked there too,
    // against the username from THIS session rather than from the form
    const job = await deps.queue.enqueue(
      buildJob.requeueTransfer({ username: session.username.value, id: parsed.data.id }),
    );
    // the page must not promise the hour for a transfer leaving now, nor the
    // reverse: the same rule the worker follows says which it is
    const transfer = await deps.transfers.findById(parsed.data.id);
    const departure: Departure =
      transfer?.username.equals(session.username) === true
        ? departureOf(await deps.instances.findByUsername(session.username), transfer.label)
        : 'at-send-hour';
    return redirectOnceApplied(reply, deps.awaitJob, job, '/sync', REQUEUED[departure]);
  });

  server.get('/media', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const files = await deps.media.listFor(session.username);
    return reply
      .type('text/html')
      .send(
        mediaPage(
          viewerOf(session, request),
          files,
          await foldersOf(session.username),
          MediaOrder.fromQuery(request.query),
          flashOf(request),
        ),
      );
  });

  server.get('/media/watch', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const file = await ownFile(deps, session, request);
    if (file === undefined) {
      return reply.code(404).send();
    }
    return reply.type('text/html').send(mediaWatchPage(viewerOf(session, request), file));
  });

  // The bytes themselves. The portal only AUTHORISES: it hands nginx an internal
  // path and nginx streams the file, which is what makes seeking work (range
  // requests) and keeps this process without any disk access of its own.
  server.get('/media/file', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const file = await ownFile(deps, session, request);
    if (file === undefined) {
      return reply.code(404).send();
    }
    return reply
      .header('x-accel-redirect', `/internal-media/${session.username.value}/${file.path.value}`)
      // only what the player shows opens in place: a page or an image from a
      // torrent would run on the portal's own address, signed in as the member
      .header(
        'content-disposition',
        `${file.playback === 'in-browser' ? 'inline' : 'attachment'}; filename="${file.path.name}"`,
      )
      .code(200)
      .send();
  });

  const languageSchema = z.object({ language: z.enum([BROWSER_CHOICE, ...LANGUAGES]) });

  server.post('/access/language', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = languageSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    // a preference on the member's own account, written straight through: it
    // touches nothing privileged, so it needs no job
    const existing = await deps.credentials.find(session.username);
    if (existing === undefined) {
      return reply.code(400).send();
    }
    const choice = parsed.data.language;
    await deps.credentials.save(
      choice === BROWSER_CHOICE
        ? withoutLanguageChoice(existing)
        : { ...existing, language: Language.parse(choice) },
      deps.now(),
    );
    return redirectWithFlash(reply, '/access', 'Saved.');
  });

  const automaticCleanupSchema = z.object({
    automatic: z.enum(AUTOMATIC_CLEANUPS),
    timing: z.enum(CLEANUP_TIMINGS),
  });

  // The username comes from the session: a member only ever chooses for
  // themselves. The worker writes it, the portal only reads it back.
  server.post('/access/automatic-cleanup', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = automaticCleanupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    const job = await deps.queue.enqueue(
      buildJob.setAutomaticCleanup({
        username: session.username.value,
        scope: parsed.data.automatic,
        timing: parsed.data.timing,
      }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', 'Saved.');
  });

  // A member keeps the box's rule or sets their own, from days and a ratio
  // that may be left empty. The value object decides what is valid.
  // The fields of a rule a member types: the ratio and the most days kept
  // may be left empty.
  const memberRuleFields = {
    days: z.coerce.number(),
    ratio: z.string(),
    atMostDays: z.string().optional(),
  };
  const ownSeedRuleSchema = z.discriminatedUnion('rule', [
    z.object({ rule: z.literal('box') }),
    z.object({ rule: z.literal('own'), ...memberRuleFields }),
  ]);
  // an unticked box sends nothing: the member empties the folder by hand
  const folderSeedRuleSchema = z.object({
    label: z.string(),
    ...memberRuleFields,
    feed: z.literal('importer').optional(),
  });
  const folderSchema = z.object({ label: z.string() });

  // The rule a member typed, or the flash saying which bound it broke. The
  // most days kept get their own words: they depend on the days asked.
  function memberRuleFrom(
    form: { readonly days: number; readonly ratio: string; readonly atMostDays?: string | undefined },
    viewer: Viewer,
  ): { readonly rule: SeedRule } | { readonly refusal: string } {
    const typed = { days: form.days, ratio: form.ratio === '' ? undefined : Number(form.ratio) };
    const atMostDays =
      form.atMostDays === undefined || form.atMostDays === '' ? undefined : Number(form.atMostDays);
    const rule = typedSeedRule({ ...typed, atMostDays });
    if (rule !== undefined) {
      return { rule };
    }
    const { ratio, days } = SEED_RULE_LIMITS;
    if (atMostDays !== undefined && typedSeedRule(typed) !== undefined) {
      return {
        refusal: viewer.t(
          'Nothing was saved: a torrent is kept at most from the days asked to {daysMax} days.',
          { daysMax: String(days.max) },
        ),
      };
    }
    return {
      refusal: viewer.t(
        'Nothing was saved: the days go from {daysMin} to {daysMax}, the ratio, when you set one, from {ratioMin} to {ratioMax}.',
        {
          daysMin: String(days.min),
          daysMax: String(days.max),
          ratioMin: formatRatioBound(ratio.min, viewer),
          ratioMax: formatRatioBound(ratio.max, viewer),
        },
      ),
    };
  }

  // a rule as the job carries it: a null ratio is a rule on days alone
  function wireRuleOf(rule: SeedRule): { ratio: number | null; days: number; atMostDays?: number } {
    return {
      ratio: rule.ratio ?? null,
      days: rule.days,
      ...(rule.atMostDays !== undefined && { atMostDays: rule.atMostDays }),
    };
  }

  // The username comes from the session: a member only ever sets their own.
  server.post('/access/seed-rule', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = ownSeedRuleSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    const viewer = viewerOf(session, request);
    const form = parsed.data;
    let rule: SeedRule | null = null;
    if (form.rule === 'own') {
      const typed = memberRuleFrom(form, viewer);
      if ('refusal' in typed) {
        return redirectWithFlash(reply, '/access', typed.refusal);
      }
      rule = typed.rule;
    }
    const job = await deps.queue.enqueue(
      buildJob.setOwnSeedRule({
        username: session.username.value,
        rule: rule === null ? null : wireRuleOf(rule),
      }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', viewer.t('Saved. The next hourly pass applies it.'));
  });

  // A member sets one of their folders apart from their usual rule, or
  // replaces the rule of one set apart already.
  server.post('/access/seed-rule/folders', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = folderSeedRuleSchema.safeParse(request.body);
    const label = parsed.success ? parseLabel(parsed.data.label) : undefined;
    if (!parsed.success || label === undefined) {
      return reply.code(400).send();
    }
    const viewer = viewerOf(session, request);
    const typed = memberRuleFrom(parsed.data, viewer);
    if ('refusal' in typed) {
      return redirectWithFlash(reply, '/access', typed.refusal);
    }
    const job = await deps.queue.enqueue(
      buildJob.setFolderSeedRule({
        username: session.username.value,
        label: label.value,
        rule: wireRuleOf(typed.rule),
        ...(parsed.data.feed !== undefined && { feed: parsed.data.feed }),
      }),
    );
    return redirectOnceApplied(reply, deps.awaitJob, job, '/access', viewer.t('Saved. The next hourly pass applies it.'));
  });

  server.post('/access/seed-rule/folders/remove', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = folderSchema.safeParse(request.body);
    const label = parsed.success ? parseLabel(parsed.data.label) : undefined;
    if (label === undefined) {
      return reply.code(400).send();
    }
    const job = await deps.queue.enqueue(
      buildJob.removeFolderSeedRule({ username: session.username.value, label: label.value }),
    );
    return redirectOnceApplied(
      reply,
      deps.awaitJob,
      job,
      '/access',
      viewerOf(session, request).t('Saved. The next hourly pass applies it.'),
    );
  });

  // what the Access page shows; the page that issues a token adds it, once
  async function accessFacts(
    session: PortalSession,
    request: FastifyRequest,
    user: { readonly username: Username; readonly rtorrentPort: { readonly value: number } },
  ): Promise<AccessFacts> {
    const sftpHost = sftpHostName();
    const stored = await deps.sshKeys.find(session.username);
    return {
      username: user.username.value,
      appTokens: (await deps.issueAppToken.list(session.username)).map((token) => ({
        id: token.id.value,
        name: token.name.value,
        issuedAt: token.issuedAt,
        ...(token.lastUsedAt !== undefined && { lastUsedAt: token.lastUsedAt }),
      })),
      ...(sftpHost !== undefined && { sftpHost }),
      sshPort: deps.sshPort,
      rtorrentPort: user.rtorrentPort.value,
      ...(stored !== undefined && { sshKey: stored.key, sshKeyAddedAt: stored.addedAt }),
      ...(await addressFacts(session.username, request.ip)),
      hasTwoStep: session.hasTwoStep,
      ...(session.chosenLanguage !== undefined && { chosenLanguage: session.chosenLanguage }),
      ...(await automaticCleanupFacts(deps, session.username)),
      seedRule: await seedRuleFacts(deps, session.username),
    };
  }

  server.get('/access', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const user = await deps.users.findByUsername(session.username);
    if (user === undefined) {
      return reply.code(303).header('location', '/login').send();
    }
    return reply
      .type('text/html')
      .send(accessPage(viewerOf(session, request), await accessFacts(session, request, user), flashOf(request)));
  });

  server.post('/access/app-tokens', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    const parsed = appTokenSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send();
    }
    let token: AppToken | undefined;
    try {
      token = await deps.issueAppToken.execute(session.username, AppTokenName.parse(parsed.data.name));
    } catch (error) {
      const refusal = appTokenRefusal(error);
      if (refusal === undefined) {
        throw error;
      }
      return redirectWithFlash(reply, '/access', refusal);
    }
    const user = await deps.users.findByUsername(session.username);
    if (token === undefined || user === undefined) {
      return reply.code(404).send();
    }
    // rendered straight into THIS response and nowhere else: only its hash is
    // stored, so no redirect could show it afterwards
    return reply.type('text/html').send(
      accessPage(viewerOf(session, request), {
        ...(await accessFacts(session, request, user)),
        freshToken: { name: parsed.data.name.trim(), value: token.reveal() },
      }),
    );
  });

  server.post('/access/app-tokens/:id/revoke', async (request, reply) => {
    const session = await guards.requireCsrf(request, reply);
    if (session === undefined) {
      return;
    }
    let id: AppTokenId;
    try {
      id = AppTokenId.parse(Number((request.params as { id?: string }).id));
    } catch {
      return reply.code(404).send();
    }
    // the session names the member: another member's id revokes nothing
    if (!(await deps.issueAppToken.revoke(session.username, id))) {
      return reply.code(404).send();
    }
    return redirectWithFlash(reply, '/access', 'That token no longer works anywhere.');
  });

  server.get('/access/ovpn/:variant', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    const variant = (request.params as { variant?: string }).variant ?? '';
    if (!isVpnVariant(variant)) {
      return reply.code(404).send();
    }
    const content = await deps.profiles.read(session.username, variant);
    if (content === undefined) {
      return reply.code(404).send();
    }
    return reply
      .type('application/x-openvpn-profile')
      .header('content-disposition', `attachment; filename="kobox-${variant}.ovpn"`)
      .send(content);
  });

  server.get('/rutorrent', async (request, reply) => {
    const session = await guards.requireSession(request, reply);
    if (session === undefined) {
      return;
    }
    // ruTorrent reads its language from this cookie, before the browser's. It
    // is set only to a language the member chose on the portal: without a
    // choice the portal's English default would override their browser, so it
    // is taken back instead. Read by ruTorrent's script, so never httpOnly.
    const chosen = (await deps.credentials.find(session.username))?.language;
    const cookie = { secure: true, sameSite: 'lax', path: '/' } as const;
    if (chosen === undefined) {
      reply.clearCookie(RUTORRENT_LANGUAGE_COOKIE, cookie);
    } else {
      reply.setCookie(RUTORRENT_LANGUAGE_COOKIE, chosen.value, cookie);
    }
    return reply
      .type('text/html')
      .send(rutorrentPage(viewerOf(session, request), flashOf(request)));
  });
}
