import { shiftStamp } from '../shared/stamp.js';
import { DAY_MS } from '../shared/time.js';
import type { Role } from './Role.js';
// Portal auth policy constants and the expiries they set, as stamps.

export const MAX_LOGIN_FAILURES = 5;
export const LOCK_MINUTES = 15;
export const SESSION_TTL_DAYS = 7;

export function lockExpiry(now: string): string {
  return shiftStamp(now, LOCK_MINUTES * 60_000);
}

export function sessionExpiry(now: string): string {
  return shiftStamp(now, SESSION_TTL_DAYS * DAY_MS);
}

// One more failure on an account, and the lock it brings: a wrong password and
// a wrong two-step code count alike.
export function countFailure(
  failuresSoFar: number,
  now: string,
): { readonly failures: number; readonly lockedUntil?: string } {
  const failures = failuresSoFar + 1;
  return { failures, ...(failures >= MAX_LOGIN_FAILURES && { lockedUntil: lockExpiry(now) }) };
}

export function isLocked(lockedUntil: string | undefined, now: string): boolean {
  return lockedUntil !== undefined && lockedUntil > now;
}

// An admin account opens every member's settings, so it signs in with a
// two-step code as well as a password; for a member it is their choice.
export function secondStepRequired(role: Role): boolean {
  return role === 'admin';
}

// Whether a session may use what is the administrators' own: the pages and
// the tools nginx opens ask here, so neither forgets the second step.
export function mayAdminister(session: { readonly role: Role; readonly hasTwoStep: boolean }): boolean {
  return session.role === 'admin' && (session.hasTwoStep || !secondStepRequired(session.role));
}
