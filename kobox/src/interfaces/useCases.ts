import type { RutorrentProfilePort } from '../domain/torrent/ports.js';
import { DiscoverTrackerFromTorrent } from '../application/tracker/DiscoverTrackerFromTorrent.js';
import { FetchTrackerCert } from '../application/tracker/FetchTrackerCert.js';
import { ImportBlocklistCatalog } from '../application/tracker/ImportBlocklistCatalog.js';
import { ApplyIpset } from '../application/tracker/ApplyIpset.js';
import { ManageUserAddress } from '../application/tracker/ManageUserAddress.js';
import { MarkTrackerDead } from '../application/tracker/MarkTrackerDead.js';
import { RebuildBlocklistCache } from '../application/tracker/RebuildBlocklistCache.js';
import { SetBlocklistEnabled } from '../application/tracker/SetBlocklistEnabled.js';
import { RenderBlocklistFilters } from '../application/tracker/RenderBlocklistFilters.js';
import { RenderWhitelist } from '../application/tracker/RenderWhitelist.js';
import { RenewTrackerCerts } from '../application/tracker/RenewTrackerCerts.js';
import { UpdateBlocklists, type IblocklistCredentials } from '../application/tracker/UpdateBlocklists.js';
import { AddWatchDir } from '../application/torrent/AddWatchDir.js';
import { RemoveWatchDir, RenameWatchDir } from '../application/torrent/ReshapeWatchDir.js';
import { SetCategorySyncMode } from '../application/torrent/SetCategorySyncMode.js';
import { CheckSyncDestination } from '../application/sync/CheckSyncDestination.js';
import { QueueFinishedDownload } from '../application/sync/QueueFinishedDownload.js';
import { QueueFolderBacklog } from '../application/sync/QueueFolderBacklog.js';
import { RequeueTransfer } from '../application/sync/RequeueTransfer.js';
import { ResumeInterruptedTransfers } from '../application/sync/ResumeInterruptedTransfers.js';
import { SendPendingTransfers } from '../application/sync/SendPendingTransfers.js';
import type {
  FileTransferPort,
  LocalFileFactsPort,
  RemotePasswordOpenerPort,
  RemoteProbePort,
  SyncDestinationRepository,
  SyncTransferRepository,
} from '../domain/sync/ports.js';
import { DeprovisionRtorrentInstance } from '../application/torrent/DeprovisionRtorrentInstance.js';
import { HandleTorrentEvent } from '../application/torrent/HandleTorrentEvent.js';
import { RunFinishedScripts } from '../application/torrent/RunFinishedScripts.js';
import { RestartRtorrentInstance } from '../application/torrent/RestartRtorrentInstance.js';
import { IndexUserMedia } from '../application/media/IndexUserMedia.js';
import type { MediaRepository, MediaScanPort } from '../domain/media/ports.js';
import { ProvisionRtorrentInstance } from '../application/torrent/ProvisionRtorrentInstance.js';
import { RenderEveryRtorrentConfig } from '../application/torrent/RenderEveryRtorrentConfig.js';
import { RenderRtorrentConfig } from '../application/torrent/RenderRtorrentConfig.js';
import { RenderRutorrentUsers } from '../application/torrent/RenderRutorrentUsers.js';
import { SetRecycling } from '../application/torrent/SetRecycling.js';
import { SetAllowPublicTracker } from '../application/torrent/SetAllowPublicTracker.js';
import { SetSyncDisabled } from '../application/torrent/SetSyncDisabled.js';
import type { BackupHostPort } from '../application/maintenance/BackupHostPort.js';
import type { InstallHostPort } from '../domain/installation/ports.js';
import type { ContentRecyclerPort } from '../domain/torrent/ports.js';
import type { MailOutboxPort } from '../application/maintenance/MailOutboxPort.js';
import type { MailTransportPort } from '../application/maintenance/MailTransportPort.js';
import { RunBackup, type BackupSettings } from '../application/maintenance/RunBackup.js';
import { RunSpeedtest } from '../application/maintenance/RunSpeedtest.js';
import { RestartService } from '../application/maintenance/RestartService.js';
import {
  ApplyPackageUpdates,
  CaptureServiceLog,
  CheckPackageUpdates,
} from '../application/maintenance/CaptureDiagnostics.js';
import { ReportNightlyUpgrades } from '../application/maintenance/ReportNightlyUpgrades.js';
import { AnnounceRestart, type RestartAnnouncementsPort } from '../application/maintenance/AnnounceRestart.js';
import type {
  MaintenanceNotificationPort,
  NightlyReportsPort,
  RebootRequiredPort,
  UnattendedUpgradesLogPort,
} from '../application/maintenance/NightlyUpgradePorts.js';
import type {
  DiagnosticsRepositoryPort,
  PackageUpdatePort,
  ServiceLogPort,
} from '../application/maintenance/DiagnosticsPort.js';
import type { SystemdPort } from '../domain/installation/ports.js';
import type {
  SpeedtestPort,
  SpeedtestRepositoryPort,
} from '../application/maintenance/SpeedtestPort.js';
import {
  ApplyStoredMailRelay,
  ConfigureMailRelay,
  type MailRelayRepository,
} from '../application/maintenance/ConfigureMailRelay.js';
import { SendMails } from '../application/maintenance/SendMails.js';
import { ApplyFirewall } from '../application/security/ApplyFirewall.js';
import { DeprovisionVpnUser } from '../application/security/DeprovisionVpnUser.js';
import { EvaluateFairUse } from '../application/security/EvaluateFairUse.js';
import { RenderNfsExports } from '../application/security/RenderNfsExports.js';
import { SetFairUseOverride } from '../application/security/SetFairUseOverride.js';
import { ProvisionVpnUser } from '../application/security/ProvisionVpnUser.js';
import { ManageUserHostname } from '../application/security/ManageUserHostname.js';
import { RenderFail2ban } from '../application/security/RenderFail2ban.js';
import { RenderOpenVpn } from '../application/security/RenderOpenVpn.js';
import { ResolveDynDns } from '../application/security/ResolveDynDns.js';
import type { SecuritySettings } from '../application/security/settings.js';
import { ChangePassword } from '../application/user/ChangePassword.js';
import { RemoveSshKey, SetSshKey } from '../application/user/SetSshKey.js';
import { SampleDiskUsage } from '../application/user/SampleDiskUsage.js';
import { CleanUpSpace } from '../application/space/CleanUpSpace.js';
import { TakeCleanupSnapshot } from '../application/space/TakeCleanupSnapshot.js';
import { SpaceMailer, type SpaceMailerDeps } from '../application/space/SpaceMailer.js';
import { RestartStalledHashChecks } from '../application/torrent/RestartStalledHashChecks.js';
import { WatchMemberSpace } from '../application/space/WatchMemberSpace.js';
import { SetAutomaticCleanup } from '../application/space/SetAutomaticCleanup.js';
import { PauseDownloadsWhenFull } from '../application/space/PauseDownloadsWhenFull.js';
import { SetFolderSeedRule } from '../application/space/SetFolderSeedRule.js';
import { SetOwnSeedRule } from '../application/space/SetOwnSeedRule.js';
import { SetSeedRule } from '../application/space/SetSeedRule.js';
import type { JobQueuePort } from '../application/jobs/JobQueuePort.js';
import type {
  CleanupReportRepository,
  CleanupSnapshotRepository,
  MemberDownloadsPort,
  MemberTorrentsPort,
  PausedDownloadRepository,
  SpaceNotificationPort,
  SeedRuleRepository,
  SpacePreferenceRepository,
  TorrentDataPort,
} from '../domain/space/ports.js';
import { SetUserQuota } from '../application/user/SetUserQuota.js';
import { ChangeRole } from '../application/user/ChangeRole.js';
import { CreateUser } from '../application/user/CreateUser.js';
import { DeleteUser } from '../application/user/DeleteUser.js';
import {
  ReserveMemberPorts,
  type AllocatedPortsPort,
  type KernelSettingsPort,
} from '../application/user/ReserveMemberPorts.js';
import { ResumeUser } from '../application/user/ResumeUser.js';
import { SuspendUser } from '../application/user/SuspendUser.js';
import type {
  AnnouncerSink,
  RtorrentConfigPort,
  HashQueuePort,
  RtorrentControlPort,
  StalledHashCheckRepository,
  TorrentInstanceRepository,
  TorrentMetainfoPort,
  TorrentRepository,
  FinishedScriptsPort,
  UserScriptRunnerPort,
  WatchDirPort,
  FileIndexPort,
  RutorrentPoolsPort,
  TorrentFilingPort,
} from '../domain/torrent/ports.js';
import type { ManagedFilesPort } from '../domain/shared/files.js';
import type {
  BlocklistCachePort,
  BlocklistDownloadPort,
  BlocklistRepository,
  CertStorePort,
  DnsResolverPort,
  IblocklistCatalogPort,
  IpsetPort,
  NetworkServiceReloadPort,
  TrackerCertPort,
  TrackerNotificationPort,
  TrackerRepository,
  UserAddressRepository,
} from '../domain/tracker/ports.js';
import type { FairUsePolicy } from '../domain/security/FairUsePolicy.js';
import type {
  DynDnsBindingRepository,
  DynDnsResolverPort,
  FairUseRepository,
  FirewallApplyPort,
  NetworkServicePort,
  SecurityNotificationPort,
  ShapingPort,
  SshAuthLogPort,
  ServiceRestartsPort,
  UsageMeterPort,
  UserIdentityPort,
  VpnPkiPort,
  VpnPkiProvisionPort,
} from '../domain/security/ports.js';
import type { RenderSettings, RtorrentTemplates } from '../domain/torrent/rendering.js';
import type {
  AppTokenRepository,
  PortalCredentialsPort,
  SessionStorePort,
} from '../domain/portal/ports.js';
import type { WallClockHour } from '../domain/sync/WallClockHour.js';
import type { PortAllocatorPort } from '../domain/user/PortAllocatorPort.js';
import type { NextcloudPort } from '../domain/installation/NextcloudPort.js';
import type { ComponentRegistry } from '../domain/installation/ports.js';
import type { PasswordLinkRepository } from '../domain/portal/ports.js';
import type {
  HealthProbePort,
  NotificationPort,
  PasswordHasherPort,
  ServiceLoginPort,
  MemberRecordsPort,
  AuthorizedKeysPort,
  DiskUsageRepository,
  QuotaGaugePort,
  SshKeyRepository,
  QuotaPort,
  ServiceControlPort,
  SftpPort,
  SystemAccountPort,
  UserRepository,
  VolumePort,
  VolumeSampleRepository,
} from '../domain/user/ports.js';

export interface UseCaseDeps {
  readonly repo: UserRepository;
  readonly accounts: SystemAccountPort;
  readonly quota: QuotaPort;
  readonly diskSamples: DiskUsageRepository;
  // the filesystem holding the members' homes, and its latest reading
  readonly volume: VolumePort;
  readonly volumeSamples: VolumeSampleRepository;
  readonly quotaGauges: QuotaGaugePort;
  // what each member can clean, read in the same hourly pass as their usage
  readonly cleanupSnapshot: Pick<TakeCleanupSnapshot, 'execute'>;
  // and, past the critical line, mails the member or cleans up for them
  readonly spaceWatch: Pick<WatchMemberSpace, 'execute'>;
  readonly nextcloud: NextcloudPort;
  readonly components: ComponentRegistry;
  readonly outbox: MailOutboxPort;
  readonly sshKeys: SshKeyRepository;
  readonly authorizedKeys: AuthorizedKeysPort;
  readonly sftp: SftpPort;
  readonly services: ServiceControlPort;
  readonly notifications: NotificationPort;
  readonly allocator: PortAllocatorPort;
  // the ports handed to members, which the kernel must never lend out
  readonly portLedger: AllocatedPortsPort;
  readonly files: ManagedFilesPort;
  readonly kernel: KernelSettingsPort;
  readonly credentials: PortalCredentialsPort;
  readonly appTokens: Pick<AppTokenRepository, 'removeAllFor'>;
  readonly sessions: SessionStorePort;
  readonly hasher: PasswordHasherPort;
  // every service keeping its own copy of a member's password
  readonly logins: readonly ServiceLoginPort[];
  readonly records: MemberRecordsPort;
  readonly links: PasswordLinkRepository;
  readonly clock: () => string;
}

export interface UseCases {
  readonly createUser: CreateUser;
  readonly deleteUser: DeleteUser;
  readonly reserveMemberPorts: ReserveMemberPorts;
  readonly changePassword: ChangePassword;
  readonly setUserQuota: SetUserQuota;
  readonly changeRole: ChangeRole;
  readonly sampleDiskUsage: SampleDiskUsage;
  readonly setSshKey: SetSshKey;
  readonly removeSshKey: RemoveSshKey;
  readonly suspendUser: SuspendUser;
  readonly resumeUser: ResumeUser;
}

export function buildUseCases(deps: UseCaseDeps): UseCases {
  return {
    createUser: new CreateUser(deps),
    deleteUser: new DeleteUser(deps),
    reserveMemberPorts: new ReserveMemberPorts({ ...deps, ledger: deps.portLedger }),
    changePassword: new ChangePassword(deps),
    setUserQuota: new SetUserQuota(deps),
    changeRole: new ChangeRole(deps),
    sampleDiskUsage: new SampleDiskUsage({
      ...deps,
      samples: deps.diskSamples,
      gauges: deps.quotaGauges,
    }),
    setSshKey: new SetSshKey({ ...deps, keys: deps.sshKeys, authorizedKeys: deps.authorizedKeys }),
    removeSshKey: new RemoveSshKey({ ...deps, keys: deps.sshKeys, authorizedKeys: deps.authorizedKeys }),
    suspendUser: new SuspendUser(deps),
    resumeUser: new ResumeUser(deps),
  };
}

export interface SpaceUseCaseDeps {
  readonly instances: TorrentInstanceRepository;
  readonly torrents: MemberTorrentsPort;
  readonly transfers: SyncTransferRepository;
  readonly seedRule: SeedRuleRepository;
  readonly snapshots: CleanupSnapshotRepository;
  readonly data: TorrentDataPort;
  readonly reports: CleanupReportRepository;
  readonly quota: QuotaPort;
  readonly samples: DiskUsageRepository;
  readonly users: UserRepository;
  readonly gauges: QuotaGaugePort;
  readonly preferences: SpacePreferenceRepository;
  // where the hourly pass queues an automatic cleanup
  readonly queue: Pick<JobQueuePort, 'enqueue'>;
  readonly mail: SpaceMailerDeps;
  readonly downloads: MemberDownloadsPort;
  readonly pausedDownloads: PausedDownloadRepository;
  readonly notifications: SpaceNotificationPort;
  readonly clock: () => string;
}

// Root-side only: reading a member's rTorrent and erasing their files both need
// privileges the portal does not have.
export interface SpaceUseCases {
  readonly takeCleanupSnapshot: TakeCleanupSnapshot;
  readonly cleanUpSpace: CleanUpSpace;
  readonly watchMemberSpace: WatchMemberSpace;
  readonly setAutomaticCleanup: SetAutomaticCleanup;
  readonly setSeedRule: SetSeedRule;
  readonly setOwnSeedRule: SetOwnSeedRule;
  readonly setFolderSeedRule: SetFolderSeedRule;
  readonly pauseDownloadsWhenFull: PauseDownloadsWhenFull;
}

export function buildSpaceUseCases(deps: SpaceUseCaseDeps): SpaceUseCases {
  const takeCleanupSnapshot = new TakeCleanupSnapshot(deps);
  return {
    takeCleanupSnapshot,
    cleanUpSpace: new CleanUpSpace({ ...deps, snapshot: takeCleanupSnapshot }),
    watchMemberSpace: new WatchMemberSpace(deps),
    setAutomaticCleanup: new SetAutomaticCleanup(deps),
    setSeedRule: new SetSeedRule(deps),
    setOwnSeedRule: new SetOwnSeedRule(deps),
    setFolderSeedRule: new SetFolderSeedRule(deps),
    pauseDownloadsWhenFull: new PauseDownloadsWhenFull({
      ...deps,
      paused: deps.pausedDownloads,
      mailer: new SpaceMailer(deps.mail),
    }),
  };
}

export interface MaintenanceUseCaseDeps {
  readonly outbox: MailOutboxPort;
  readonly transport: MailTransportPort;
  readonly backupHost: BackupHostPort;
  readonly users: UserRepository;
  readonly backupSettings: BackupSettings;
  readonly speedtest: SpeedtestPort;
  readonly systemd: SystemdPort;
  readonly logs: ServiceLogPort;
  readonly packageUpdates: PackageUpdatePort;
  readonly diagnostics: DiagnosticsRepositoryPort;
  readonly speedtests: SpeedtestRepositoryPort;
  readonly mailRelay: MailRelayRepository;
  readonly opener: RemotePasswordOpenerPort;
  readonly files: ManagedFilesPort;
  readonly installHost: InstallHostPort;
  readonly nightlyUpgrades: UnattendedUpgradesLogPort & RebootRequiredPort & NightlyReportsPort;
  readonly maintenanceNotifications: MaintenanceNotificationPort;
  readonly credentials: PortalCredentialsPort;
  readonly restartAnnouncements: RestartAnnouncementsPort;
  // the box's calendar day, 'YYYY-MM-DD'
  readonly today: () => string;
  readonly clock: () => string;
}

export interface MaintenanceUseCases {
  readonly sendMails: SendMails;
  readonly applyMailRelay: ApplyStoredMailRelay;
  readonly runBackup: RunBackup;
  readonly runSpeedtest: RunSpeedtest;
  readonly restartService: RestartService;
  readonly captureServiceLog: CaptureServiceLog;
  readonly checkPackageUpdates: CheckPackageUpdates;
  readonly applyPackageUpdates: ApplyPackageUpdates;
  readonly reportNightlyUpgrades: ReportNightlyUpgrades;
  readonly announceRestart: AnnounceRestart;
}

export function buildMaintenanceUseCases(deps: MaintenanceUseCaseDeps): MaintenanceUseCases {
  return {
    sendMails: new SendMails(deps),
    applyMailRelay: new ApplyStoredMailRelay({
      settings: deps.mailRelay,
      opener: deps.opener,
      configure: new ConfigureMailRelay({
        files: deps.files,
        host: deps.installHost,
        systemd: deps.systemd,
      }),
    }),
    runBackup: new RunBackup({
      backupHost: deps.backupHost,
      users: deps.users,
      settings: deps.backupSettings,
    }),
    restartService: new RestartService({ systemd: deps.systemd }),
    captureServiceLog: new CaptureServiceLog({
      logs: deps.logs,
      repo: deps.diagnostics,
      clock: deps.clock,
    }),
    checkPackageUpdates: new CheckPackageUpdates({
      packages: deps.packageUpdates,
      repo: deps.diagnostics,
      clock: deps.clock,
    }),
    applyPackageUpdates: new ApplyPackageUpdates({
      packages: deps.packageUpdates,
      repo: deps.diagnostics,
      clock: deps.clock,
    }),
    reportNightlyUpgrades: new ReportNightlyUpgrades({
      log: deps.nightlyUpgrades,
      reboot: deps.nightlyUpgrades,
      reports: deps.nightlyUpgrades,
      notifications: deps.maintenanceNotifications,
      clock: deps.clock,
    }),
    announceRestart: new AnnounceRestart({
      reboot: deps.nightlyUpgrades,
      users: deps.users,
      credentials: deps.credentials,
      outbox: deps.outbox,
      announcements: deps.restartAnnouncements,
      today: deps.today,
      clock: deps.clock,
    }),
    runSpeedtest: new RunSpeedtest({
      speedtest: deps.speedtest,
      repo: deps.speedtests,
      clock: deps.clock,
    }),
  };
}

export interface TorrentUseCaseDeps {
  readonly users: UserRepository;
  readonly rutorrentProfiles: RutorrentProfilePort;
  readonly rutorrentPools: RutorrentPoolsPort;
  readonly mediaScanner: MediaScanPort;
  readonly media: MediaRepository;
  readonly clock: () => string;
  readonly instances: TorrentInstanceRepository;
  readonly torrents: TorrentRepository;
  readonly config: RtorrentConfigPort;
  readonly watchDirs: WatchDirPort;
  readonly fileIndex: FileIndexPort;
  readonly filing: TorrentFilingPort;
  readonly services: ServiceControlPort;
  readonly metainfo: TorrentMetainfoPort;
  readonly control: RtorrentControlPort;
  readonly hashQueue: HashQueuePort;
  readonly stalledHashChecks: StalledHashCheckRepository;
  readonly scripts: FinishedScriptsPort;
  readonly scriptRunner: UserScriptRunnerPort;
  readonly outbox: MailOutboxPort;
  readonly recycler: ContentRecyclerPort;
  readonly announcers: AnnouncerSink;
  readonly templates: RtorrentTemplates;
  readonly settings: RenderSettings;
  // nginx reload for the per-user /RPC-<USER> SCGI mounts (Phase 6)
  readonly nginx: NetworkServicePort;
}

export interface TorrentUseCases {
  readonly provision: ProvisionRtorrentInstance;
  readonly deprovision: DeprovisionRtorrentInstance;
  readonly render: RenderRtorrentConfig;
  readonly renderEvery: RenderEveryRtorrentConfig;
  readonly addWatchDir: AddWatchDir;
  readonly removeWatchDir: RemoveWatchDir;
  readonly renameWatchDir: RenameWatchDir;
  readonly setCategorySyncMode: SetCategorySyncMode;
  readonly setSyncDisabled: SetSyncDisabled;
  readonly setAllowPublicTracker: SetAllowPublicTracker;
  readonly setRecycling: SetRecycling;
  readonly handleEvent: HandleTorrentEvent;
  readonly runFinishedScripts: RunFinishedScripts;
  readonly renderRutorrentUsers: RenderRutorrentUsers;
  readonly restart: RestartRtorrentInstance;
  readonly indexMedia: IndexUserMedia;
  readonly restartStalledHashChecks: RestartStalledHashChecks;
}

export interface TrackerUseCaseDeps {
  readonly trackers: TrackerRepository;
  readonly blocklists: BlocklistRepository;
  readonly addresses: UserAddressRepository;
  readonly users: UserRepository;
  readonly instances: TorrentInstanceRepository;
  readonly dns: DnsResolverPort;
  readonly certPort: TrackerCertPort;
  readonly certStore: CertStorePort;
  readonly download: BlocklistDownloadPort;
  readonly catalog: IblocklistCatalogPort;
  readonly cache: BlocklistCachePort;
  readonly files: ManagedFilesPort;
  readonly reload: NetworkServiceReloadPort;
  readonly ipset: IpsetPort;
  readonly notifications: TrackerNotificationPort;
  readonly credentials?: IblocklistCredentials;
}

export interface TrackerUseCases {
  readonly discover: DiscoverTrackerFromTorrent;
  readonly fetchCert: FetchTrackerCert;
  readonly renewCerts: RenewTrackerCerts;
  readonly markDead: MarkTrackerDead;
  readonly importCatalog: ImportBlocklistCatalog;
  readonly updateBlocklists: UpdateBlocklists;
  readonly renderWhitelist: RenderWhitelist;
  readonly renderBlocklistFilters: RenderBlocklistFilters;
  readonly setBlocklistEnabled: SetBlocklistEnabled;
  readonly rebuildBlocklistCache: RebuildBlocklistCache;
  readonly applyIpset: ApplyIpset;
  readonly manageUserAddress: ManageUserAddress;
}

export function buildTrackerUseCases(deps: TrackerUseCaseDeps): TrackerUseCases {
  const fetchCert = new FetchTrackerCert(deps);
  return {
    discover: new DiscoverTrackerFromTorrent(deps),
    fetchCert,
    renewCerts: new RenewTrackerCerts({ trackers: deps.trackers, fetchCert }),
    markDead: new MarkTrackerDead(deps),
    importCatalog: new ImportBlocklistCatalog(deps),
    updateBlocklists: new UpdateBlocklists(deps),
    renderWhitelist: new RenderWhitelist(deps),
    renderBlocklistFilters: new RenderBlocklistFilters(deps),
    setBlocklistEnabled: new SetBlocklistEnabled(deps),
    rebuildBlocklistCache: new RebuildBlocklistCache(deps),
    applyIpset: new ApplyIpset(deps),
    manageUserAddress: new ManageUserAddress(deps),
  };
}

export interface SecurityUseCaseDeps {
  readonly users: UserRepository;
  readonly addresses: UserAddressRepository;
  readonly bindings: DynDnsBindingRepository;
  readonly identity: UserIdentityPort;
  readonly firewall: FirewallApplyPort;
  readonly files: ManagedFilesPort;
  readonly reload: NetworkServicePort;
  readonly ipset: Pick<IpsetPort, 'ensureBlocklistSet'>;
  readonly resolver: DynDnsResolverPort;
  readonly pki: VpnPkiPort;
  readonly pkiProvision: VpnPkiProvisionPort;
  readonly fairUse: FairUseRepository;
  readonly meter: UsageMeterPort;
  readonly authLog: SshAuthLogPort;
  readonly shaping: ShapingPort;
  readonly health: HealthProbePort;
  readonly restarts: ServiceRestartsPort;
  readonly quota: Pick<QuotaPort, 'getUsage'>;
  readonly policy: FairUsePolicy;
  readonly notifications: SecurityNotificationPort;
  readonly settings: SecuritySettings;
}

export interface SecurityUseCases {
  readonly applyFirewall: ApplyFirewall;
  readonly setFairUseOverride: SetFairUseOverride;
  readonly renderFail2ban: RenderFail2ban;
  readonly manageUserHostname: ManageUserHostname;
  readonly resolveDynDns: ResolveDynDns;
  readonly renderOpenVpn: RenderOpenVpn;
  readonly provisionVpnUser: ProvisionVpnUser;
  readonly deprovisionVpnUser: DeprovisionVpnUser;
  readonly evaluateFairUse: EvaluateFairUse;
  readonly renderNfsExports: RenderNfsExports;
}

export function buildSecurityUseCases(deps: SecurityUseCaseDeps): SecurityUseCases {
  return {
    applyFirewall: new ApplyFirewall(deps),
    renderFail2ban: new RenderFail2ban(deps),
    manageUserHostname: new ManageUserHostname(deps),
    resolveDynDns: new ResolveDynDns(deps),
    renderOpenVpn: new RenderOpenVpn(deps),
    provisionVpnUser: new ProvisionVpnUser(deps),
    deprovisionVpnUser: new DeprovisionVpnUser(deps),
    evaluateFairUse: new EvaluateFairUse(deps),
    setFairUseOverride: new SetFairUseOverride(deps),
    renderNfsExports: new RenderNfsExports(deps),
  };
}

export function buildTorrentUseCases(deps: TorrentUseCaseDeps): TorrentUseCases {
  const render = new RenderRtorrentConfig(deps);
  return {
    provision: new ProvisionRtorrentInstance(deps),
    deprovision: new DeprovisionRtorrentInstance(deps),
    render,
    renderEvery: new RenderEveryRtorrentConfig({ users: deps.users, instances: deps.instances, render }),
    addWatchDir: new AddWatchDir({ instances: deps.instances }),
    removeWatchDir: new RemoveWatchDir(deps),
    renameWatchDir: new RenameWatchDir(deps),
    setCategorySyncMode: new SetCategorySyncMode({ instances: deps.instances }),
    setSyncDisabled: new SetSyncDisabled(deps),
    setAllowPublicTracker: new SetAllowPublicTracker(deps),
    setRecycling: new SetRecycling(deps),
    handleEvent: new HandleTorrentEvent(deps),
    runFinishedScripts: new RunFinishedScripts({ users: deps.users, runner: deps.scriptRunner }),
    renderRutorrentUsers: new RenderRutorrentUsers({
      users: deps.users,
      files: deps.config,
      reload: deps.nginx,
      profiles: deps.rutorrentProfiles,
      pools: deps.rutorrentPools,
    }),
    restart: new RestartRtorrentInstance({ users: deps.users, services: deps.services }),
    indexMedia: new IndexUserMedia({
      users: deps.users,
      scanner: deps.mediaScanner,
      repo: deps.media,
      clock: deps.clock,
    }),
    restartStalledHashChecks: new RestartStalledHashChecks({
      users: deps.users,
      instances: deps.instances,
      hashQueue: deps.hashQueue,
      stalls: deps.stalledHashChecks,
    }),
  };
}

export interface SyncUseCaseDeps {
  readonly queue: Pick<JobQueuePort, 'enqueue'>;
  readonly users: UserRepository;
  // where each member's choice of language is kept, for the transfer mails
  readonly credentials: Pick<PortalCredentialsPort, 'find'>;
  readonly instances: TorrentInstanceRepository;
  readonly destinations: SyncDestinationRepository;
  readonly transfers: SyncTransferRepository;
  readonly outbox: MailOutboxPort;
  readonly opener: RemotePasswordOpenerPort;
  readonly probe: RemoteProbePort;
  readonly transport: FileTransferPort;
  readonly facts: LocalFileFactsPort;
  readonly torrents: TorrentRepository;
  readonly clock: () => string;
  // the box's clock, the one a member's send hour is read on
  readonly wallClock: () => WallClockHour;
}

// Root-side only. Sealing lives in the portal container: it needs the public
// half of the host key, opening needs the private one, and no single process
// should hold both.
export interface SyncUseCases {
  readonly checkDestination: CheckSyncDestination;
  readonly queueFinished: QueueFinishedDownload;
  readonly queueBacklog: QueueFolderBacklog;
  readonly sendPending: SendPendingTransfers;
  readonly requeue: RequeueTransfer;
  readonly resumeInterrupted: ResumeInterruptedTransfers;
}

export function buildSyncUseCases(deps: SyncUseCaseDeps): SyncUseCases {
  const requeue = new RequeueTransfer({
    transfers: deps.transfers,
    instances: deps.instances,
    clock: deps.clock,
  });
  const queueFinished = new QueueFinishedDownload({
    instances: deps.instances,
    transfers: deps.transfers,
    clock: deps.clock,
  });
  return {
    checkDestination: new CheckSyncDestination({
      destinations: deps.destinations,
      transfers: deps.transfers,
      instances: deps.instances,
      opener: deps.opener,
      probe: deps.probe,
      clock: deps.clock,
    }),
    queueFinished,
    queueBacklog: new QueueFolderBacklog({
      torrents: deps.torrents,
      files: deps.facts,
      queueFinished,
    }),
    sendPending: new SendPendingTransfers({
      users: deps.users,
      credentials: deps.credentials,
      destinations: deps.destinations,
      transfers: deps.transfers,
      instances: deps.instances,
      outbox: deps.outbox,
      opener: deps.opener,
      transport: deps.transport,
      facts: deps.facts,
      clock: deps.clock,
      wallClock: deps.wallClock,
    }),
    requeue,
    resumeInterrupted: new ResumeInterruptedTransfers({
      transfers: deps.transfers,
      requeue,
      queue: deps.queue,
    }),
  };
}
