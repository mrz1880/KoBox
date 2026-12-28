import type { LoginAttemptsPort, PortalCredentialsPort } from '../../domain/portal/ports.js';
import type { Password } from '../../domain/user/Password.js';
import type { PasswordHasherPort } from '../../domain/user/ports.js';
import type { Username } from '../../domain/user/Username.js';
import { checkPassword } from './guesses.js';

interface Deps {
  readonly credentials: PortalCredentialsPort;
  readonly attempts: LoginAttemptsPort;
  readonly hasher: PasswordHasherPort;
}

// A signed-in member proving they know their password before changing it. It
// counts like a sign-in, so a stolen session cannot guess its way to the
// account itself.
export class ConfirmCurrentPassword {
  constructor(private readonly deps: Deps) {}

  async execute(command: {
    readonly username: Username;
    readonly password: Password;
    readonly now: string;
  }): Promise<'right' | 'wrong' | 'locked'> {
    const stored = await this.deps.credentials.find(command.username);
    if (stored?.passwordHash === undefined) {
      return 'wrong';
    }
    return checkPassword(this.deps, { ...command, against: stored.passwordHash });
  }
}
