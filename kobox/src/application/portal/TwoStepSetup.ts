import type { LoginAttemptsPort, PortalCredentialsPort, TotpPort } from '../../domain/portal/ports.js';
import type { TotpSecret } from '../../domain/portal/TotpSecret.js';
import { withoutCredential } from '../../domain/portal/credentials.js';
import type { Username } from '../../domain/user/Username.js';
import { checkTwoStepCode } from './guesses.js';

interface Deps {
  readonly credentials: PortalCredentialsPort;
  readonly attempts: LoginAttemptsPort;
  readonly totp: TotpPort;
}

interface CodeCommand {
  readonly username: Username;
  readonly code: string;
  readonly now: string;
  readonly nowMs: number;
}

interface BeginCommand extends Omit<CodeCommand, 'code'> {
  // asked only of a member whose two-step sign-in is already on
  readonly code?: string;
}

type CodeRefusal = 'wrong-code' | 'locked';

export type BeginOutcome =
  | { readonly ok: true; readonly secret: TotpSecret }
  | { readonly ok: false; readonly reason: 'no-login' | CodeRefusal };

export type TurnOffOutcome = 'off' | 'not-on' | CodeRefusal;

// A member turns two-step sign-in on from their own account: a secret is shown
// once, and only a first code from their app proves it was written down. Off, or
// a new secret in place of the current one, takes a current code, so a stolen
// session alone cannot remove it.
export class TwoStepSetup {
  constructor(private readonly deps: Deps) {}

  async begin(command: BeginCommand): Promise<BeginOutcome> {
    const stored = await this.deps.credentials.find(command.username);
    if (stored === undefined) {
      return { ok: false, reason: 'no-login' };
    }
    const secret = this.deps.totp.newSecret();
    const { twoStep } = stored;
    if (twoStep === undefined) {
      await this.deps.credentials.save({ ...stored, twoStepPending: secret }, command.now);
      return { ok: true, secret };
    }
    if (command.code === undefined) {
      return { ok: false, reason: 'wrong-code' };
    }
    const check = await checkTwoStepCode(this.deps, { ...command, code: command.code, twoStep });
    if (!check.ok) {
      return check;
    }
    await this.deps.credentials.save(
      { ...stored, twoStep: { ...twoStep, lastStep: check.step }, twoStepPending: secret },
      command.now,
    );
    return { ok: true, secret };
  }

  async confirm(command: CodeCommand): Promise<boolean> {
    const stored = await this.deps.credentials.find(command.username);
    const pending = stored?.twoStepPending;
    if (stored === undefined || pending === undefined) {
      return false;
    }
    const step = this.deps.totp.stepOf(pending, command.code, command.nowMs);
    if (step === undefined) {
      return false;
    }
    await this.deps.credentials.save(
      { ...withoutCredential(stored, 'twoStepPending'), twoStep: { secret: pending, lastStep: step } },
      command.now,
    );
    return true;
  }

  async turnOff(command: CodeCommand): Promise<TurnOffOutcome> {
    const stored = await this.deps.credentials.find(command.username);
    const twoStep = stored?.twoStep;
    if (stored === undefined || twoStep === undefined) {
      return 'not-on';
    }
    const check = await checkTwoStepCode(this.deps, { ...command, twoStep });
    if (!check.ok) {
      return check.reason;
    }
    await this.deps.credentials.save(withoutCredential(stored, 'twoStep'), command.now);
    return 'off';
  }

  // root's way back in for a member who lost their phone: no code asked
  async reset(username: Username, now: string): Promise<boolean> {
    const stored = await this.deps.credentials.find(username);
    if (stored === undefined) {
      return false;
    }
    await this.deps.credentials.save(withoutCredential(stored, 'twoStep', 'twoStepPending'), now);
    return true;
  }
}
