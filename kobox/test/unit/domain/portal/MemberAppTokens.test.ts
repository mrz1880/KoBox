import { describe, expect, it } from 'vitest';
import { AppTokenId, InvalidAppTokenIdError } from '../../../../src/domain/portal/AppTokenId.js';
import { AppTokenName } from '../../../../src/domain/portal/AppTokenName.js';
import {
  AppTokenNameTakenError,
  isUseWorthRecording,
  MAX_APP_TOKENS_PER_MEMBER,
  MemberAppTokens,
  TooManyAppTokensError,
  type IssuedAppToken,
} from '../../../../src/domain/portal/MemberAppTokens.js';

function issued(id: number, name: string): IssuedAppToken {
  return { id: AppTokenId.parse(id), name: AppTokenName.parse(name), issuedAt: '2026-12-23 10:00:00' };
}

describe('AppTokenId', () => {
  it('should_refuse_anything_a_database_row_id_cannot_be', () => {
    for (const bad of [0, -1, 1.5]) {
      expect(() => AppTokenId.parse(bad), String(bad)).toThrow(InvalidAppTokenIdError);
    }
    expect(AppTokenId.parse(7).value).toBe(7);
  });
});

describe('MemberAppTokens', () => {
  it('should_refuse_a_second_token_under_a_name_already_on_the_list', () => {
    const tokens = new MemberAppTokens([issued(1, 'Sonarr')]);

    expect(() => {
      tokens.admit(AppTokenName.parse('sonarr'));
    }).toThrow(AppTokenNameTakenError);
    expect(() => {
      tokens.admit(AppTokenName.parse('Radarr'));
    }).not.toThrow();
  });

  it('should_refuse_a_token_past_the_most_a_member_may_hold', () => {
    const full = new MemberAppTokens(
      Array.from({ length: MAX_APP_TOKENS_PER_MEMBER }, (_, index) => issued(index + 1, `App ${String(index)}`)),
    );

    expect(() => {
      full.admit(AppTokenName.parse('One more'));
    }).toThrow(TooManyAppTokensError);
  });
});

describe('when a token use is worth writing down', () => {
  // Sonarr asks every minute: one write per request would churn the database
  // to tell the member something an hourly precision already says
  it('should_write_the_first_use_and_then_at_most_one_an_hour', () => {
    expect(isUseWorthRecording(undefined, '2026-12-23 10:00:00')).toBe(true);
    expect(isUseWorthRecording('2026-12-23 09:50:00', '2026-12-23 10:00:00')).toBe(false);
    expect(isUseWorthRecording('2026-12-23 09:00:00', '2026-12-23 10:00:00')).toBe(true);
  });
});
