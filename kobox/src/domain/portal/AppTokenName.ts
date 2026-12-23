import { DomainError } from '../shared/DomainError.js';

export class InvalidAppTokenNameError extends DomainError {
  constructor(reason: string) {
    super(`invalid app token name: ${reason}`);
  }
}

const MAX_LENGTH = 40;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

// What a member calls a token so they can tell them apart later: "Sonarr",
// "Radarr du salon". Free text, but a label on a list, so it stays short.
export class AppTokenName {
  private constructor(readonly value: string) {}

  static parse(raw: string): AppTokenName {
    const name = raw.trim();
    if (name === '') {
      throw new InvalidAppTokenNameError('it is empty');
    }
    if (CONTROL_CHARACTER.test(name)) {
      throw new InvalidAppTokenNameError('it holds a control character');
    }
    if (name.length > MAX_LENGTH) {
      throw new InvalidAppTokenNameError(`longer than ${String(MAX_LENGTH)} characters`);
    }
    return new AppTokenName(name);
  }

  sameAs(other: AppTokenName): boolean {
    return this.value.toLowerCase() === other.value.toLowerCase();
  }
}
