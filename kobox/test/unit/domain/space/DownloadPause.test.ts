import { describe, expect, it } from 'vitest';
import { DownloadPause } from '../../../../src/domain/space/DownloadPause.js';
import { InfoHash } from '../../../../src/domain/torrent/InfoHash.js';
import { Quota } from '../../../../src/domain/user/Quota.js';

const downloading = InfoHash.parse('A'.repeat(40));
const seeding = InfoHash.parse('B'.repeat(40));
const allowance = Quota.gib(100);

describe('DownloadPause, a full space', () => {
  it('should_pause_what_is_still_downloading_and_leave_what_seeds', () => {
    const decision = DownloadPause.decide({
      downloads: [
        { infoHash: downloading, started: true, complete: false },
        { infoHash: seeding, started: true, complete: true },
      ],
      pausedByKobox: [],
      used: Quota.gib(96),
      allowance,
    });

    expect(decision.pause).toEqual([downloading]);
  });
});

describe('DownloadPause, what KoBox remembers having paused', () => {
  const other = InfoHash.parse('C'.repeat(40));

  it('should_remember_what_it_paused_on_top_of_what_it_had_paused_before', () => {
    const decision = DownloadPause.decide({
      downloads: [
        { infoHash: other, started: false, complete: false },
        { infoHash: downloading, started: true, complete: false },
      ],
      pausedByKobox: [other],
      used: Quota.gib(100),
      allowance,
    });

    expect(decision.pausedAfter).toEqual([other, downloading]);
  });

  it('should_resume_only_what_it_paused_once_the_space_is_back_under_ninety_percent', () => {
    const stoppedByTheMember = InfoHash.parse('D'.repeat(40));
    const decision = DownloadPause.decide({
      downloads: [
        { infoHash: other, started: false, complete: false },
        { infoHash: stoppedByTheMember, started: false, complete: false },
      ],
      pausedByKobox: [other],
      used: Quota.gib(89),
      allowance,
    });

    expect(decision).toEqual({ pause: [], resume: [other], pausedAfter: [] });
  });

  it('should_hold_what_it_paused_while_the_space_is_between_the_two_lines', () => {
    const decision = DownloadPause.decide({
      downloads: [
        { infoHash: other, started: false, complete: false },
        { infoHash: downloading, started: true, complete: false },
      ],
      pausedByKobox: [other],
      used: Quota.gib(92),
      allowance,
    });

    expect(decision).toEqual({ pause: [], resume: [], pausedAfter: [other] });
  });

  it('should_forget_a_paused_download_the_member_removed_or_started_again', () => {
    const decision = DownloadPause.decide({
      downloads: [{ infoHash: other, started: true, complete: false }],
      pausedByKobox: [other, downloading],
      used: Quota.gib(92),
      allowance,
    });

    expect(decision.pausedAfter).toEqual([]);
  });
});
