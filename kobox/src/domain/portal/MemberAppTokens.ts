import { DomainError } from '../shared/DomainError.js';
import { shiftStamp } from '../shared/stamp.js';
import type { AppTokenId } from './AppTokenId.js';
import type { AppTokenName } from './AppTokenName.js';

export class AppTokenNameTakenError extends DomainError {
  constructor(name: AppTokenName) {
    super(`a token is already called ${JSON.stringify(name.value)}`);
  }
}

// One per program is the use; past this many, tokens are being made and
// forgotten, and every forgotten one is a live credential somewhere.
export const MAX_APP_TOKENS_PER_MEMBER = 10;

export class TooManyAppTokensError extends DomainError {
  constructor() {
    super(`a member holds at most ${String(MAX_APP_TOKENS_PER_MEMBER)} tokens`);
  }
}

// A token as the member's list shows it. The secret is not here: only its
// hash is kept, and only the adapter that checks it ever reads that.
export interface IssuedAppToken {
  readonly id: AppTokenId;
  readonly name: AppTokenName;
  readonly issuedAt: string;
  readonly lastUsedAt?: string;
}

// The tokens one member holds, and the rules that span them.
export class MemberAppTokens {
  constructor(private readonly tokens: readonly IssuedAppToken[]) {}

  // Throws when a new token under this name would break a rule of the set.
  admit(name: AppTokenName): void {
    if (this.tokens.length >= MAX_APP_TOKENS_PER_MEMBER) {
      throw new TooManyAppTokensError();
    }
    if (this.tokens.some((token) => token.name.sameAs(name))) {
      throw new AppTokenNameTakenError(name);
    }
  }
}

// How precise "last used" is on the member's list.
const LAST_USE_PRECISION_MS = 60 * 60_000;

// A download client authenticates on every request; the list only needs to
// say roughly when a token last served, so a use is written at most hourly.
export function isUseWorthRecording(lastUsedAt: string | undefined, now: string): boolean {
  return lastUsedAt === undefined || shiftStamp(lastUsedAt, LAST_USE_PRECISION_MS) <= now;
}
