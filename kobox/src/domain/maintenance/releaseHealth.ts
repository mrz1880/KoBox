// What the box looks like from the root worker's side.
export interface BoxState {
  readonly failedUnits: readonly string[];
  readonly firewallActive: boolean;
  // members whose rTorrent is enabled and not running
  readonly stoppedRtorrents: readonly string[];
  readonly portalAnswers: boolean;
}

// The box read twice after the Tuesday window installed a release: once it
// settled, then a while later.
export interface HealthSample extends BoxState {
  // how many times systemd restarted each member's rTorrent since it started
  readonly rtorrentRestarts: ReadonlyMap<string, number>;
}

// What is wrong with the box right now, in the words its admins read.
export function problemsIn(state: BoxState): string[] {
  return [
    ...(state.failedUnits.length > 0 ? [`failed units: ${state.failedUnits.join(', ')}`] : []),
    ...(state.firewallActive ? [] : ['the firewall is not loaded']),
    ...state.stoppedRtorrents.map((member) => `rTorrent is not running for ${member}`),
    ...(state.portalAnswers ? [] : ['the portal does not answer']),
  ];
}

// What went wrong between the two reads, and what is still wrong at the end.
// A crash-looping rTorrent reads "active" between two crashes (2026-12-24,
// every member for a minute): only systemd's restart count gives it away.
export function problemsAfterUpgrade(before: HealthSample, after: HealthSample): string[] {
  const restarted = [...after.rtorrentRestarts].flatMap(([member, restarts]) => {
    const more = restarts - (before.rtorrentRestarts.get(member) ?? 0);
    return more > 0 ? [`rTorrent restarted ${String(more)} times for ${member} while KoBox watched`] : [];
  });
  return [...problemsIn(after), ...restarted];
}
