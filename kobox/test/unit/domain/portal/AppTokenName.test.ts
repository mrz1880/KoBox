import { describe, expect, it } from 'vitest';
import { AppTokenName, InvalidAppTokenNameError } from '../../../../src/domain/portal/AppTokenName.js';

describe('AppTokenName', () => {
  it('should_keep_the_name_a_member_typed_without_its_surrounding_spaces', () => {
    expect(AppTokenName.parse('  Radarr du salon ').value).toBe('Radarr du salon');
  });

  it('should_refuse_a_name_with_nothing_in_it', () => {
    for (const blank of ['', '   ']) {
      expect(() => AppTokenName.parse(blank), JSON.stringify(blank)).toThrow(InvalidAppTokenNameError);
    }
  });

  it('should_refuse_a_name_too_long_to_read_on_a_list', () => {
    expect(() => AppTokenName.parse('x'.repeat(41))).toThrow(InvalidAppTokenNameError);
    expect(AppTokenName.parse('x'.repeat(40)).value).toHaveLength(40);
  });

  it('should_refuse_a_control_character_that_would_garble_the_list', () => {
    expect(() => AppTokenName.parse('Sonarr\nRadarr')).toThrow(InvalidAppTokenNameError);
  });

  it('should_read_two_names_differing_only_by_case_as_the_same_name', () => {
    // "sonarr" next to "Sonarr" on one list tells the member nothing
    expect(AppTokenName.parse('Sonarr').sameAs(AppTokenName.parse(' sonarr'))).toBe(true);
    expect(AppTokenName.parse('Sonarr').sameAs(AppTokenName.parse('Radarr'))).toBe(false);
  });
});
