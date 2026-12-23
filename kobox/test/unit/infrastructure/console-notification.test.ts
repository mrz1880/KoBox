import { describe, expect, it } from 'vitest';
import type { MaintenanceEvent } from '../../../src/domain/maintenance/events.js';
import { createLogger } from '../../../src/infrastructure/logging/logger.js';
import { ConsoleNotificationAdapter } from '../../../src/infrastructure/notifications/ConsoleNotificationAdapter.js';

// what a box with no alert channel configured falls back to
describe('the console, when no alert channel is set', () => {
  // it was typed for user, tracker and security events only, and read
  // `event.lists` from anything else: a box without ntfy crashed on its
  // first maintenance notice instead of logging it
  it.each<[string, MaintenanceEvent]>([
    ['BoxRestarted', { type: 'BoxRestarted', problems: [] }],
    ['SystemUpdatesInstalled', { type: 'SystemUpdatesInstalled', packages: ['libc6'], rebootRequired: false }],
  ])('should_log_%s_rather_than_crash', async (_type, event) => {
    await expect(new ConsoleNotificationAdapter(createLogger('test')).notify(event)).resolves.toBeUndefined();
  });
});
