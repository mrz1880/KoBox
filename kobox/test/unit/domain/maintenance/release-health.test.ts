import { describe, expect, it } from 'vitest';
import { problemsAfterUpgrade, type HealthSample } from '../../../../src/domain/maintenance/releaseHealth.js';

const healthy: HealthSample = {
  failedUnits: [],
  firewallActive: true,
  stoppedRtorrents: [],
  portalAnswers: true,
  rtorrentRestarts: new Map([['alice', 0], ['bob', 2]]),
};

describe('problemsAfterUpgrade', () => {
  it('should_find_nothing_on_a_box_that_stayed_whole', () => {
    expect(problemsAfterUpgrade(healthy, healthy)).toEqual([]);
  });

  // active between two crashes, a looping rTorrent only shows in its count
  it('should_name_a_member_whose_rtorrent_restarted_while_kobox_watched', () => {
    const after = { ...healthy, rtorrentRestarts: new Map([['alice', 3], ['bob', 2]]) };

    expect(problemsAfterUpgrade(healthy, after)).toEqual([
      'rTorrent restarted 3 times for alice while KoBox watched',
    ]);
  });

  it('should_name_what_is_still_wrong_at_the_end_of_the_watch', () => {
    const after: HealthSample = {
      ...healthy,
      failedUnits: ['nginx.service'],
      firewallActive: false,
      stoppedRtorrents: ['bob'],
      portalAnswers: false,
    };

    expect(problemsAfterUpgrade(healthy, after)).toEqual([
      'failed units: nginx.service',
      'the firewall is not loaded',
      'rTorrent is not running for bob',
      'the portal does not answer',
    ]);
  });
});
