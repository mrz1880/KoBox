import { describe, expect, it } from 'vitest';
import { CheckAfterBoot, type BootState } from '../../../../src/application/maintenance/CheckAfterBoot.js';
import type { MaintenanceEvent } from '../../../../src/domain/maintenance/events.js';

const HEALTHY: BootState = {
  failedUnits: [],
  firewallActive: true,
  stoppedRtorrents: [],
  portalAnswers: true,
};

async function checkAfterBoot(state: BootState): Promise<MaintenanceEvent[]> {
  const sent: MaintenanceEvent[] = [];
  await new CheckAfterBoot({
    probe: { state: () => Promise.resolve(state) },
    notifications: {
      notify: (event: MaintenanceEvent) => {
        sent.push(event);
        return Promise.resolve();
      },
    },
  }).execute();
  return sent;
}

describe('the check after the box started', () => {
  it('should_say_the_box_came_back_whole', async () => {
    expect(await checkAfterBoot(HEALTHY)).toEqual([{ type: 'BoxRestarted', problems: [] }]);
  });

  it('should_name_everything_that_did_not_come_back', async () => {
    const sent = await checkAfterBoot({
      failedUnits: ['nfs-server.service'],
      firewallActive: false,
      stoppedRtorrents: ['alice'],
      portalAnswers: false,
    });

    expect(sent).toEqual([
      {
        type: 'BoxRestarted',
        problems: [
          'failed units: nfs-server.service',
          'the firewall is not loaded',
          "rTorrent is not running for alice",
          'the portal does not answer',
        ],
      },
    ]);
  });
});
