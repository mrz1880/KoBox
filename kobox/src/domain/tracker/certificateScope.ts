import type { TrackerHost } from './TrackerHost.js';

/**
 * Whether a certificate can enter the box's trust store on a tracker's word.
 * Any member picks a tracker, and every program of the box trusts the store: a
 * certificate naming anybody else would let that tracker's owner pass for them.
 * A wildcard counts as anybody else, a neighbour under the same domain included.
 *
 * @param host the tracker that presented the certificate
 * @param names every name the certificate is valid for
 * @returns true when it names that tracker, and names under it, alone
 */
export function vouchesOnlyFor(host: TrackerHost, names: readonly string[]): boolean {
  return (
    names.length > 0 &&
    names.every((raw) => {
      const name = raw.toLowerCase();
      return name === host.value || name.endsWith(`.${host.value}`);
    })
  );
}
