import { DomainError } from '../shared/DomainError.js';

export class InvalidAppTokenIdError extends DomainError {
  constructor(raw: number) {
    super(`invalid app token id ${String(raw)}: expected a positive integer`);
  }
}

export class AppTokenId {
  private constructor(readonly value: number) {}

  static parse(raw: number): AppTokenId {
    if (!Number.isInteger(raw) || raw <= 0) {
      throw new InvalidAppTokenIdError(raw);
    }
    return new AppTokenId(raw);
  }

  equals(other: AppTokenId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return String(this.value);
  }
}
