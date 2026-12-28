import { AppToken } from '../../domain/portal/AppToken.js';
import { isUseWorthRecording } from '../../domain/portal/MemberAppTokens.js';
import type {
  AppTokenRepository,
  PortalCredentialsPort,
  SessionTokenPort,
} from '../../domain/portal/ports.js';
import { Username } from '../../domain/user/Username.js';
import type { UserRepository } from '../../domain/user/ports.js';

// The member a token stands for, and nothing of their role: a token opens its
// own member's rTorrent, whoever that member is.
export type AppAuthentication =
  | { readonly ok: true; readonly username: Username }
  | {
      readonly ok: false;
      // unknown-token: well formed, and nobody's or someone else's
      // not-now: the right token of a member who may not come in at present
      readonly reason: 'malformed' | 'unknown-token' | 'not-now';
    };

interface Deps {
  readonly users: Pick<UserRepository, 'findByUsername'>;
  readonly credentials: PortalCredentialsPort;
  readonly appTokens: Pick<AppTokenRepository, 'findByHash' | 'recordUse'>;
  readonly tokens: SessionTokenPort;
  readonly clock: () => string;
}

// A machine presenting HTTP Basic: Radarr and Sonarr drive rTorrent through
// ruTorrent's httprpc endpoint, and a download client has no cookie and no way
// to get one. MySB accepted the account password here; KoBox accepts a token
// instead, so a leaked client config costs the member that token and not their
// portal account.
//
// The token is compared by its sha256, the same treatment sessions get: it is
// 32 bytes of CSPRNG, so a fast hash is right: a slow KDF protects a guessable
// secret, and this one is not guessable. For the same reason a wrong token
// never touches the sign-in lockout: counting it would guard nothing and let
// anyone lock a member out, and a right one says nothing about who is typing
// passwords.
export class AuthenticateApp {
  constructor(private readonly deps: Deps) {}

  async execute(command: { readonly username: string; readonly token: string }): Promise<AppAuthentication> {
    let username: Username;
    let token: AppToken;
    try {
      username = Username.parse(command.username);
      token = AppToken.parse(command.token);
    } catch {
      return { ok: false, reason: 'malformed' };
    }

    const issued = await this.deps.appTokens.findByHash(this.deps.tokens.hashToken(token.reveal()));
    // a token is the credential of ONE member: presented under another
    // username, it is as wrong as no token at all
    if (issued?.username.equals(username) !== true) {
      return { ok: false, reason: 'unknown-token' };
    }
    const user = await this.deps.users.findByUsername(username);
    const stored = await this.deps.credentials.find(username);
    // a member still on a temporary password has not proven who they are yet
    if (user === undefined || user.status.isSuspended() || stored === undefined || stored.mustChangePassword === true) {
      return { ok: false, reason: 'not-now' };
    }

    const now = this.deps.clock();
    if (isUseWorthRecording(issued.token.lastUsedAt, now)) {
      await this.deps.appTokens.recordUse(issued.token.id, now);
    }
    return { ok: true, username };
  }
}
