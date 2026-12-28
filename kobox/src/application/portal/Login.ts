import type { Role } from '../../domain/portal/Role.js';
import { sessionExpiry } from '../../domain/portal/policy.js';
import { checkPassword } from './guesses.js';
import type {
  LoginAttemptsPort,
  PortalCredentialsPort,
  SessionStorePort,
  SessionTokenPort,
} from '../../domain/portal/ports.js';
import { HashedPassword } from '../../domain/user/HashedPassword.js';
import type { Password } from '../../domain/user/Password.js';
import type { Username } from '../../domain/user/Username.js';
import type { PasswordHasherPort, UserRepository } from '../../domain/user/ports.js';

// A well-formed sha512-crypt hash no real password maps to: verified against on
// the unknown-user path so an attacker cannot distinguish a missing account
// from a wrong password by response timing.
const DUMMY_HASH = HashedPassword.parse(`$6$koboxdummy$${'.'.repeat(43)}`);

export interface LoginCommand {
  readonly username: Username;
  readonly password: Password;
  readonly now: string;
}

export type LoginResult =
  | {
      readonly ok: true;
      readonly token: string;
      readonly csrfToken: string;
      readonly role: Role;
      // the session waits for a two-step code before it opens anything
      readonly awaitingCode: boolean;
    }
  | { readonly ok: false; readonly reason: 'invalid-credentials' | 'locked' | 'suspended' };

interface Deps {
  readonly users: UserRepository;
  readonly credentials: PortalCredentialsPort;
  readonly sessions: SessionStorePort;
  readonly attempts: LoginAttemptsPort;
  readonly tokens: SessionTokenPort;
  readonly hasher: PasswordHasherPort;
}

// The application replacement for the legacy shared Basic Auth:
// per-user verification, timed lockout, server-side session, CSRF secret.
export class Login {
  constructor(private readonly deps: Deps) {}

  async execute(command: LoginCommand): Promise<LoginResult> {
    const { users, credentials, sessions, attempts, tokens, hasher } = this.deps;
    const { username, password, now } = command;

    const user = await users.findByUsername(username);
    const stored = await credentials.find(username);

    // Always run a verify — against the real hash if the account exists, a dummy
    // otherwise — so an unknown username costs the same as a wrong password and
    // cannot be enumerated by timing.
    const known = user === undefined ? undefined : stored;
    const against = known?.passwordHash ?? DUMMY_HASH;
    const check = await checkPassword({ attempts, hasher }, { username, password, against, now });
    if (check === 'locked') {
      return { ok: false, reason: 'locked' };
    }
    if (user === undefined || known === undefined || check === 'wrong') {
      return { ok: false, reason: 'invalid-credentials' };
    }

    // Only reveal suspension AFTER the password is proven: an unauthenticated
    // caller must not be able to probe account state (anti-§5.5).
    if (user.status.isSuspended()) {
      return { ok: false, reason: 'suspended' };
    }

    const awaitingCode = known.twoStep !== undefined;
    // half a sign-in clears nothing: whoever knows the password would wipe
    // their wrong codes by signing in again
    if (!awaitingCode) {
      await attempts.clear(username);
    }
    const token = tokens.generate();
    const csrfToken = tokens.generate();
    await sessions.create({
      id: tokens.hashToken(token),
      username,
      csrfToken,
      createdAt: now,
      expiresAt: sessionExpiry(now),
      // the password alone opens nothing for a member with two-step sign-in
      awaitingCode,
    });
    return { ok: true, token, csrfToken, role: known.role, awaitingCode };
  }
}
