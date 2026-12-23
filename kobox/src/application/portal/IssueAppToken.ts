import { AppToken } from '../../domain/portal/AppToken.js';
import type { AppTokenId } from '../../domain/portal/AppTokenId.js';
import type { AppTokenName } from '../../domain/portal/AppTokenName.js';
import { MemberAppTokens, type IssuedAppToken } from '../../domain/portal/MemberAppTokens.js';
import type {
  AppTokenRepository,
  PortalCredentialsPort,
  SessionTokenPort,
} from '../../domain/portal/ports.js';
import type { Username } from '../../domain/user/Username.js';

interface Deps {
  readonly credentials: Pick<PortalCredentialsPort, 'find'>;
  readonly appTokens: AppTokenRepository;
  readonly tokens: SessionTokenPort;
  readonly clock: () => string;
}

// Issues the credentials a member gives to programs: a download client, a
// script, a phone app, one token each under a name of their choosing. Only
// the sha256 is kept, so the raw value exists on the page that issued it and
// nowhere else afterwards: KoBox cannot show it again, which is the point.
export class IssueAppToken {
  constructor(private readonly deps: Deps) {}

  // Returns the raw token exactly once; undefined for an account with no
  // portal login to hold it.
  async execute(username: Username, name: AppTokenName): Promise<AppToken | undefined> {
    if ((await this.deps.credentials.find(username)) === undefined) {
      return undefined;
    }
    new MemberAppTokens(await this.deps.appTokens.listFor(username)).admit(name);
    const token = AppToken.parse(this.deps.tokens.generate());
    await this.deps.appTokens.add({
      username,
      name,
      tokenHash: this.deps.tokens.hashToken(token.reveal()),
      issuedAt: this.deps.clock(),
    });
    return token;
  }

  list(username: Username): Promise<readonly IssuedAppToken[]> {
    return this.deps.appTokens.listFor(username);
  }

  // false when the member holds no such token: someone else's id included
  revoke(username: Username, id: AppTokenId): Promise<boolean> {
    return this.deps.appTokens.remove(username, id);
  }
}
