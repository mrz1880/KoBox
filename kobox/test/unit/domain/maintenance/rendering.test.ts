import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderBootCheckUnits, renderCronFile, renderKoboxCommand } from '../../../../src/domain/maintenance/rendering.js';

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../golden/maintenance');

function expectGolden(name: string, actual: string): void {
  const goldenPath = join(GOLDEN_DIR, name);
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(goldenPath, actual);
  }
  expect(actual).toBe(readFileSync(goldenPath, 'utf8'));
}

describe('maintenance rendering', () => {
  it('should_render_the_declarative_cron_file_golden', () => {
    const file = renderCronFile({ koboxBin: '/usr/local/bin/kobox', autoUpdates: 'on' });
    expect(file.path).toBe('/etc/cron.d/kobox');
    expect(file.mode).toBe('0644');
    expect(file.owner).toBe('root');
    expect(file.group).toBe('root');
    expectGolden('cron-kobox.golden', file.content);
  });

  // Cron mails whatever a job prints to root, and every run prints a line: the
  // box piled up thousands of local mails, where a real warning would drown.
  // The journal keeps the output instead, what goes to stderr as a warning.
  it('should_run_every_entry_as_root_through_the_kobox_cli_into_the_journal', () => {
    const file = renderCronFile({ koboxBin: '/usr/local/bin/kobox', autoUpdates: 'on' });
    const entries = file.content
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('#') && !/^[A-Z]+=/.test(line));
    expect(entries).toHaveLength(15);
    for (const line of entries) {
      expect(line).toMatch(
        / root systemd-cat -t kobox-cron --stderr-priority=warning \/usr\/local\/bin\/kobox [a-z0-9-]+$/,
      );
    }
  });

  it('should_install_the_kobox_command_as_an_executable_shell_script', () => {
    const file = renderKoboxCommand({
      nodeBin: '/usr/bin/node',
      currentLink: '/opt/kobox/current',
      koboxBin: '/usr/local/bin/kobox',
    });
    expect(file.path).toBe('/usr/local/bin/kobox');
    expect(file.mode).toBe('0755');
    expect(file.owner).toBe('root');
    expect(file.group).toBe('root');
    expect(file.content.split('\n')[0]).toBe('#!/bin/sh');
  });

  it('should_run_the_cli_through_the_current_release_link_with_every_argument', () => {
    // resolving through `current` is what lets an upgrade carry the command along
    const file = renderKoboxCommand({
      nodeBin: '/usr/bin/node',
      currentLink: '/opt/kobox/current',
      koboxBin: '/usr/local/bin/kobox',
    });
    expect(file.content).toBe(
      [
        '#!/bin/sh',
        '# KoBox-managed file, DO NOT EDIT (rendered declaratively).',
        'exec /usr/bin/node /opt/kobox/current/dist/interfaces/cli/main.js "$@"',
        '',
      ].join('\n'),
    );
  });

  // a timer, not a unit wanted by multi-user.target: the check waits for the
  // box to settle without holding its start back
  it('should_check_the_box_three_minutes_after_each_start_through_the_kobox_cli', () => {
    const [service, timer] = renderBootCheckUnits({ koboxBin: '/usr/local/bin/kobox' });

    expect(service?.path).toBe('/etc/systemd/system/kobox-boot-check.service');
    expect(service?.content).toContain('Type=oneshot');
    expect(service?.content).toContain('ExecStart=/usr/local/bin/kobox boot-check');
    expect(timer?.path).toBe('/etc/systemd/system/kobox-boot-check.timer');
    expect(timer?.content).toContain('OnBootSec=3min');
    expect(timer?.content).toContain('WantedBy=timers.target');
  });
});
