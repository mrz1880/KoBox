import type { AppTokenId } from './AppTokenId.js';
import type { AppTokenName } from './AppTokenName.js';
import type { IssuedAppToken } from './MemberAppTokens.js';
import type { PasswordLink } from './PasswordLink.js';
import type { HashedPassword } from '../user/HashedPassword.js';
import type { Username } from '../user/Username.js';
import type { Language } from './Language.js';
import type { Role } from './Role.js';
import type { TotpSecret } from './TotpSecret.js';

// Portal login credentials: the same crypt(3) sha512 hash the system account
// receives, mirrored by the ROOT WORKER on create-user/change-password (the
// unprivileged portal only ever reads it to verify a login).
export interface PortalCredentials {
  readonly username: Username;
  // absent for an invited member until they choose a password through their
  // link: such a login exists, holds its role, and no password opens it
  readonly passwordHash?: HashedPassword;
  readonly role: Role;
  // Phase 7: set when a migrated user is given a temporary password — the
  // portal forces a password change before granting access. Defaults to false.
  readonly mustChangePassword?: boolean;
  // the member's own choice of language; absent means their browser decides
  readonly language?: Language;
  // two-step sign-in, once its first code confirmed it
  readonly twoStep?: TwoStep;
  // a secret shown to the member, waiting for that first code
  readonly twoStepPending?: TotpSecret;
}

export interface TwoStep {
  readonly secret: TotpSecret;
  // the step of the last code accepted: a code at or before it is refused,
  // so one seen over a shoulder cannot be used again
  readonly lastStep?: number;
}

export interface PortalCredentialsPort {
  find(username: Username): Promise<PortalCredentials | undefined>;
  save(credentials: PortalCredentials, now: string): Promise<void>;
  delete(username: Username): Promise<void>;
}

// Server-side session row. `id` is the sha256 hex of the bearer token — the
// raw token only ever lives in the user's cookie, so a DB read never yields a
// usable session (the legacy kept its sessions in clear).
export interface PortalSessionRecord {
  readonly id: string;
  readonly username: Username;
  readonly csrfToken: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  // a password was proven, the two-step code not yet: the session opens
  // nothing but the code page
  readonly awaitingCode: boolean;
}

export interface SessionStorePort {
  create(session: PortalSessionRecord): Promise<void>;
  find(id: string): Promise<PortalSessionRecord | undefined>;
  delete(id: string): Promise<void>;
  markCodeEntered(id: string): Promise<void>;
  deleteForUser(username: Username): Promise<void>;
  purgeExpired(now: string): Promise<number>;
}

export interface LoginAttempt {
  readonly username: Username;
  readonly failures: number;
  readonly lockedUntil?: string;
}

export interface LoginAttemptsPort {
  get(username: Username): Promise<LoginAttempt | undefined>;
  // one failure more, in a single step: guesses sent at once each count
  recordFailure(username: Username, now: string): Promise<void>;
  clear(username: Username): Promise<void>;
}

// Token material: generation needs a CSPRNG and hashing needs sha256, both
// infrastructure concerns behind this port. The raw token goes to the cookie;
// only its hash is ever stored or looked up.
export interface SessionTokenPort {
  generate(): string;
  hashToken(token: string): string;
}

// The links members follow to choose their password. `now` on save is when a
// new link was issued (what the hourly limit counts), or when a used one was
// written back.
export interface PasswordLinkRepository {
  save(link: PasswordLink, now: string): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<PasswordLink | undefined>;
  // a new link replaces whatever the member still had open
  closeOpen(username: Username, now: string): Promise<void>;
  countIssuedSince(username: Username, since: string): Promise<number>;
  latest(username: Username): Promise<PasswordLink | undefined>;
  deleteForUser(username: Username): Promise<void>;
}

// Time-based one-time codes (RFC 6238: SHA-1, 6 digits, 30 seconds).
export interface TotpPort {
  newSecret(): TotpSecret;
  // the time step a code belongs to, within one step either side of now, or
  // undefined when it matches none: the step is what stops a code being
  // replayed
  stepOf(secret: TotpSecret, code: string, nowMs: number): number | undefined;
}

// A token being added: its sha256, never the token itself.
export interface NewAppToken {
  readonly username: Username;
  readonly name: AppTokenName;
  readonly tokenHash: string;
  readonly issuedAt: string;
}

// The tokens members give to programs. Only hashes are stored, so a database
// read never yields a usable credential.
export interface AppTokenRepository {
  listFor(username: Username): Promise<readonly IssuedAppToken[]>;
  add(token: NewAppToken): Promise<AppTokenId>;
  // the member a presented token belongs to, and which of their tokens it is
  findByHash(
    tokenHash: string,
  ): Promise<{ readonly username: Username; readonly token: IssuedAppToken } | undefined>;
  recordUse(id: AppTokenId, at: string): Promise<void>;
  // false when the member holds no token with that id
  remove(username: Username, id: AppTokenId): Promise<boolean>;
  removeAllFor(username: Username): Promise<void>;
}

