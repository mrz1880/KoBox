import type { IpAddress } from '../shared/IpAddress.js';
import type { Username } from '../user/Username.js';
import type { Blocklist } from './Blocklist.js';
import type { BlocklistSource } from './BlocklistSource.js';
import type { Tracker } from './Tracker.js';
import type { TrackerHost } from './TrackerHost.js';
import type { TrackerPort } from './TrackerPort.js';
import type { TrackerEvent } from './events.js';

export interface TrackerRepository {
  findByHost(host: TrackerHost): Promise<Tracker | undefined>;
  listAll(): Promise<readonly Tracker[]>;
  listNeedingCertCheck(today: string): Promise<readonly Tracker[]>;
  save(tracker: Tracker): Promise<Tracker>;
}

export interface BlocklistRepository {
  listAll(): Promise<readonly Blocklist[]>;
  listEnabled(): Promise<readonly Blocklist[]>;
  findBySourceAuthorName(
    source: BlocklistSource,
    author: string,
    name: string,
  ): Promise<Blocklist | undefined>;
  save(blocklist: Blocklist): Promise<Blocklist>;
}

export interface UserAddress {
  readonly username: Username;
  readonly ip: IpAddress;
}

export interface UserAddressRepository {
  listAll(): Promise<readonly UserAddress[]>;
  add(username: Username, ip: IpAddress): Promise<void>;
  remove(username: Username, ip: IpAddress): Promise<void>;
}

export interface FetchedCert {
  readonly pem: string;
  readonly expiresOn: string; // ISO YYYY-MM-DD
}

// undefined = no TLS answer (timeout, refused, no certificate presented) —
// a normal outcome for plain-http trackers, NOT an exception path. The address
// is the one the caller checked: looking the name up again could give another.
export interface TrackerCertPort {
  fetch(
    host: TrackerHost,
    port: TrackerPort,
    address: IpAddress,
  ): Promise<FetchedCert | undefined>;
}

export interface CertStorePort {
  install(host: TrackerHost, pem: string): Promise<void>;
  remove(host: TrackerHost): Promise<void>;
  rehash(): Promise<void>;
}

// [] = NXDOMAIN / no A record — the "tracker is dead" signal.
export interface DnsResolverPort {
  resolveA(host: TrackerHost): Promise<readonly IpAddress[]>;
}

export interface DownloadedList {
  readonly ranges: readonly string[];
  readonly sha256: string;
}

// A download or integrity failure, saying why in words an admin can act on.
// Callers isolate per-list so one expired subscription never blocks the
// other lists (issue #117).
export interface DownloadFailure {
  readonly failure: string;
}

export interface BlocklistDownloadPort {
  fetch(url: string): Promise<DownloadedList | DownloadFailure>;
}

export interface CatalogEntry {
  readonly name: string;
  readonly author: string;
  readonly listId: string;
  readonly url: string;
  readonly subscription: boolean;
}

export interface IblocklistCatalogPort {
  fetchCatalog(): Promise<readonly CatalogEntry[]>;
}

// Durable merged-ranges cache: update-blocklists writes it, the per-user
// filter render reads it — the two jobs stay decoupled through disk state.
// Per-list entries keep each list's LAST GOOD ranges so a failing list
// (expired subscription) still contributes yesterday's data (issue #117).
export interface BlocklistCachePort {
  write(ranges: readonly string[]): Promise<void>;
  read(): Promise<readonly string[]>;
  writeList(stem: string, ranges: readonly string[]): Promise<void>;
  readList(stem: string): Promise<readonly string[] | undefined>;
}

export interface TrackerNotificationPort {
  notify(event: TrackerEvent): Promise<void>;
}

// Partnership seam with the Security context: Phase 2 renders the
// files; reloading the services is best-effort until Phase 3 owns them.
export interface NetworkServiceReloadPort {
  reloadDns(): Promise<void>;
}

// Kernel-level blocklist enforcement (pgl successor, Phase 5): ensure the
// live set exists (false = kernel without ip_set, honest degradation) and
// load a rendered restore file (staging + swap, atomic).
export interface IpsetPort {
  ensureBlocklistSet(): Promise<boolean>;
  restore(filePath: string): Promise<void>;
}
