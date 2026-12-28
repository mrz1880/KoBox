import { isLocked } from '../../domain/portal/policy.js';
import type { LoginAttemptsPort, TotpPort, TwoStep } from '../../domain/portal/ports.js';
import type { HashedPassword } from '../../domain/user/HashedPassword.js';
import type { Password } from '../../domain/user/Password.js';
import type { PasswordHasherPort } from '../../domain/user/ports.js';
import type { Username } from '../../domain/user/Username.js';

// Every place that checks a password or a two-step code comes through here:
// one count for both, one lock, wherever the guess was typed. Nothing here
// clears the count; only a completed sign-in does.

async function lockedOut(attempts: LoginAttemptsPort, username: Username, now: string): Promise<boolean> {
  return isLocked((await attempts.get(username))?.lockedUntil, now);
}

export async function checkPassword(
  deps: { readonly attempts: LoginAttemptsPort; readonly hasher: PasswordHasherPort },
  guess: {
    readonly username: Username;
    readonly password: Password;
    readonly against: HashedPassword;
    readonly now: string;
  },
): Promise<'right' | 'wrong' | 'locked'> {
  const { username, now } = guess;
  if (await lockedOut(deps.attempts, username, now)) {
    return 'locked';
  }
  if (!(await deps.hasher.verify(guess.password, guess.against))) {
    await deps.attempts.recordFailure(username, now);
    return 'wrong';
  }
  // the check takes a while: guesses sent alongside may have locked the
  // account meanwhile, and the right one among them must not get through
  return (await lockedOut(deps.attempts, username, now)) ? 'locked' : 'right';
}

export type CodeCheck =
  // the step the code belongs to: stored, it stops the code being used again
  | { readonly ok: true; readonly step: number }
  | { readonly ok: false; readonly reason: 'wrong-code' | 'locked' };

export async function checkTwoStepCode(
  deps: { readonly attempts: LoginAttemptsPort; readonly totp: TotpPort },
  guess: {
    readonly username: Username;
    readonly twoStep: TwoStep;
    readonly code: string;
    readonly now: string;
    readonly nowMs: number;
  },
): Promise<CodeCheck> {
  const { username, twoStep, now } = guess;
  if (await lockedOut(deps.attempts, username, now)) {
    return { ok: false, reason: 'locked' };
  }
  const step = deps.totp.stepOf(twoStep.secret, guess.code, guess.nowMs);
  if (step === undefined || step <= (twoStep.lastStep ?? -1)) {
    await deps.attempts.recordFailure(username, now);
    return { ok: false, reason: 'wrong-code' };
  }
  return { ok: true, step };
}
