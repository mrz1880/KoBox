import type { HashedPassword } from './HashedPassword.js';
import type { Password } from './Password.js';
import type { Quota } from './Quota.js';
import type { SeedboxUser } from './SeedboxUser.js';
import type { UserEvent } from './events.js';
import type { SshPublicKey } from './SshPublicKey.js';
import type { Username } from './Username.js';
import type { VolumeSpace } from './VolumeSpace.js';

export interface UserRepository {
  findByUsername(username: Username): Promise<SeedboxUser | undefined>;
  listAll(): Promise<readonly SeedboxUser[]>;
  save(user: SeedboxUser): Promise<SeedboxUser>;
  delete(username: Username): Promise<void>;
}

// Plaintext never crosses this boundary: passwords arrive pre-hashed so the
// persisted job queue and process argv only ever see crypt(3) hashes.
export interface SystemAccountPort {
  createAccount(username: Username): Promise<void>;
  deleteAccount(username: Username): Promise<void>;
  setPassword(username: Username, hash: HashedPassword): Promise<void>;
  // lock must block ALL auth paths (password AND ssh keys) — reversibly
  lockAccount(username: Username): Promise<void>;
  unlockAccount(username: Username): Promise<void>;
  terminateSessions(username: Username): Promise<void>;
  accountExists(username: Username): Promise<boolean>;
  isLocked(username: Username): Promise<boolean>;
}

export interface QuotaPort {
  setQuota(username: Username, quota: Quota): Promise<void>;
  getUsage(username: Username): Promise<Quota>;
}

// What the disk actually held for a member, last time somebody with the
// privilege to ask looked. The portal runs non-root and cannot read another
// account's quota, so it reads the sample rather than the disk.
export interface DiskUsageSample {
  readonly username: Username;
  readonly used: Quota;
  readonly sampledAt: string;
}

// The free and total space of the filesystem that holds the members' homes.
// One reading for the whole box: every member draws on the same disk.
export interface VolumePort {
  measure(): Promise<VolumeSpace>;
}

// The last volume reading, written by the privileged pass for the portal.
export interface VolumeSample {
  readonly space: VolumeSpace;
  readonly measuredAt: string;
}

export interface VolumeSampleRepository {
  // replaces the previous reading: only the latest one is ever shown
  save(sample: VolumeSample): Promise<void>;
  find(): Promise<VolumeSample | undefined>;
}

// What a member's own tools show of the space they hold: ruTorrent's meter
// read the whole disk, so each member's gauge is given their quota instead.
export interface QuotaGaugePort {
  show(username: Username, used: Quota, quota: Quota): Promise<void>;
}

export interface DiskUsageRepository {
  save(sample: DiskUsageSample): Promise<void>;
  find(username: Username): Promise<DiskUsageSample | undefined>;
}

// Writes a member's authorized_keys. Root-only: the file lives in their home
// and must end up owned by them with 0600, which the portal process cannot do.
export interface AuthorizedKeysPort {
  write(username: Username, line: string): Promise<void>;
  clear(username: Username): Promise<void>;
}

export interface StoredSshKey {
  readonly username: Username;
  readonly key: SshPublicKey;
  readonly addedAt: string;
}

export interface SshKeyRepository {
  find(username: Username): Promise<StoredSshKey | undefined>;
  save(stored: StoredSshKey): Promise<void>;
  remove(username: Username): Promise<void>;
}

export interface SftpPort {
  enableChrootAccess(username: Username): Promise<void>;
  disableChrootAccess(username: Username): Promise<void>;
  isChrootAccessEnabled(username: Username): Promise<boolean>;
}

// Owned jointly with the Torrent Lifecycle context: Phase 0 drives
// stop/start on suspend/resume, Phase 1 provisions the unit itself
// (install/remove/restart with declarative, write-if-changed content).
export interface ServiceControlPort {
  stopUserService(username: Username): Promise<void>;
  startUserService(username: Username): Promise<void>;
  isUserServiceRunning(username: Username): Promise<boolean>;
  // true when the unit changed: systemd then runs the new one at the next start
  installUserService(username: Username, unitContent: string): Promise<boolean>;
  removeUserService(username: Username): Promise<void>;
  restartUserService(username: Username): Promise<void>;
}

// Hashing happens at the unprivileged boundary (CLI/web) so plaintext dies there.
// verify() re-hashes the candidate with the stored salt and compares in
// constant time — the portal login path (Phase 6).
export interface PasswordHasherPort {
  hash(password: Password): Promise<HashedPassword>;
  verify(password: Password, hash: HashedPassword): Promise<boolean>;
}

// A member has one password for every service, but Samba and Nextcloud each
// keep their own copy, so the root worker needs it in clear once. It crosses the
// privilege boundary sealed: the non-root portal holds the public half and can
// only seal, the root worker holds the private half and opens.
export interface PasswordSealerPort {
  seal(password: Password): Promise<string>;
}

export interface PasswordOpenerPort {
  open(sealed: string): Promise<Password>;
}

// A service that keeps its own copy of a member's password (Samba, Nextcloud):
// whatever the member signs in to the portal with must open it too. All calls
// are idempotent, and a service that is not installed accepts them as no-ops.
export interface ServiceLoginPort {
  setPassword(username: Username, password: Password): Promise<void>;
  remove(username: Username): Promise<void>;
  // the login stops opening until resume, and keeps its password
  suspend(username: Username): Promise<void>;
  resume(username: Username): Promise<void>;
}

// What the other contexts recorded under a member's name (their machine, their
// addresses, their history): none of it may greet whoever takes the name next.
export interface MemberRecordsPort {
  forget(username: Username): Promise<void>;
}

export interface NotificationPort {
  notify(event: UserEvent): Promise<void>;
}

export type HealthState = 'healthy' | 'unhealthy';

export interface HealthCheckResult {
  readonly name: string;
  readonly state: HealthState;
  readonly detail?: string;
}

// Real probes (process alive, socket connects) — systemd "active" is not proof
// (crashed rtorrent still "active", Minio failed silently for 10 h).
export interface HealthProbePort {
  checkProcess(processName: string): Promise<HealthCheckResult>;
  checkSocket(host: string, port: number): Promise<HealthCheckResult>;
}
