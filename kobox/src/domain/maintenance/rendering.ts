import type { RenderedFile } from '../shared/files.js';
import { managedHeader } from '../shared/managedHeader.js';
import { SCHEDULED_JOBS, WEEKLY_WINDOW } from './schedule.js';

export interface CronRenderSettings {
  readonly koboxBin: string;
  // off: nothing upgrades or restarts the box on its own
  readonly autoUpdates: 'on' | 'off';
}

// The whole legacy 26-line root cron + jobs-check watchdog collapses into
// this one declarative file: schedules enqueue typed jobs, systemd
// supervises cron and the worker, a missed tick converges at the next one.
// The command every cron entry invokes. Nothing installed it: the scheduler
// rendered entries calling /usr/local/bin/kobox and that file did not exist, so
// on a real box every scheduled job silently did nothing. No mail flush, no
// blocklist update, no backup, no certificate renewal. The E2E missed it by
// setting KOBOX_BIN to a command it built itself, which proved the wiring while
// supplying the one piece production lacked.
//
// It resolves through the `current` symlink, so an upgrade carries it along and
// no reinstall is needed.
export function renderKoboxCommand(settings: {
  readonly nodeBin: string;
  readonly currentLink: string;
  readonly koboxBin: string;
}): RenderedFile {
  return {
    path: settings.koboxBin,
    content: [
      '#!/bin/sh',
      managedHeader('#', 'file'),
      `exec ${settings.nodeBin} ${settings.currentLink}/dist/interfaces/cli/main.js "$@"`,
      '',
    ].join('\n'),
    mode: '0755',
    owner: 'root',
    group: 'root',
  };
}

// Cron mails root whatever a job prints, and every run prints a line: the
// output goes to the journal instead, stderr as a warning so a job that went
// wrong stands out there.
const TO_THE_JOURNAL = 'systemd-cat -t kobox-cron --stderr-priority=warning';

export function renderCronFile(settings: CronRenderSettings): RenderedFile {
  const lines = [
    '# kobox scheduler - managed by KoBox, do not edit',
    '# Each entry runs the kobox CLI, which mostly enqueues a typed job for the',
    '# kobox-worker service; its output goes to the journal (tag kobox-cron).',
    'SHELL=/bin/sh',
    'PATH=/usr/sbin:/usr/bin:/sbin:/bin',
    '',
    ...SCHEDULED_JOBS.filter((job) => settings.autoUpdates === 'on' || !WEEKLY_WINDOW.has(job.command)).map(
      (job) => `${job.schedule.value} root ${TO_THE_JOURNAL} ${settings.koboxBin} ${job.command}`,
    ),
    '',
  ];
  return {
    path: '/etc/cron.d/kobox',
    content: lines.join('\n'),
    mode: '0644',
    owner: 'root',
    group: 'root',
  };
}

export const BOOT_CHECK_TIMER = 'kobox-boot-check.timer';

// Each time the box starts, once it has settled: says whether every service,
// the firewall, each member's rTorrent and the portal came back. A restart at
// 05:00 is then known before the members find out at breakfast.
export function renderBootCheckUnits(settings: { readonly koboxBin: string }): readonly RenderedFile[] {
  const unit = (name: string, lines: readonly string[]): RenderedFile => ({
    path: `/etc/systemd/system/${name}`,
    content: [managedHeader('#', 'file'), ...lines, ''].join('\n'),
    mode: '0644',
    owner: 'root',
    group: 'root',
  });
  return [
    unit('kobox-boot-check.service', [
      '[Unit]',
      'Description=KoBox check that the box came back whole after starting',
      'After=kobox-worker.service kobox-portal.service',
      '',
      '[Service]',
      'Type=oneshot',
      `ExecStart=${settings.koboxBin} boot-check`,
      'SyslogIdentifier=kobox-boot-check',
    ]),
    unit(BOOT_CHECK_TIMER, [
      '[Unit]',
      'Description=KoBox check after the box started',
      '',
      '[Timer]',
      // long enough for rTorrent and the tunnels to start, short enough to
      // hear of a problem before anyone wakes up
      'OnBootSec=3min',
      '',
      '[Install]',
      'WantedBy=timers.target',
    ]),
  ];
}
