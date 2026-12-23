import type { RenderedFile } from '../shared/files.js';
import { managedHeader } from '../shared/managedHeader.js';

export const UNATTENDED_UPGRADES_APT_CONF = '/etc/apt/apt.conf.d/52kobox-unattended-upgrades';
export const APT_DAILY_DROPIN = '/etc/systemd/system/apt-daily.timer.d/kobox.conf';
export const APT_DAILY_UPGRADE_DROPIN = '/etc/systemd/system/apt-daily-upgrade.timer.d/kobox.conf';
// the lists are refreshed first, the upgrades installed half an hour later:
// both before the 05:40 check, so the admin page shows what the night left
const LISTS_REFRESHED_AT = '04:00';
const UPGRADES_INSTALLED_AT = '04:30';

function file(path: string, content: string): RenderedFile {
  return { path, content, mode: '0644', owner: 'root', group: 'root' };
}

// systemd timer drop-in: the empty OnCalendar= clears Debian's own schedule
// before setting ours; no random delay, so the night is predictable
function timerAt(time: string): string {
  return [
    managedHeader('#'),
    '[Timer]',
    'OnCalendar=',
    `OnCalendar=*-*-* ${time}`,
    'RandomizedDelaySec=0',
    '',
  ].join('\n');
}

// Debian's unattended-upgrades, set to install every stable update each night.
// Lists in apt.conf.d add up across files, so these origins join the package's
// own (point releases and security) rather than replace them. A package whose
// configuration was changed by hand is left for the admin: unattended-upgrades
// never answers a configuration prompt.
export function renderUnattendedUpgrades(): readonly RenderedFile[] {
  return [
    file(
      UNATTENDED_UPGRADES_APT_CONF,
      [
        managedHeader('//'),
        'APT::Periodic::Update-Package-Lists "1";',
        'APT::Periodic::Unattended-Upgrade "1";',
        'Unattended-Upgrade::Origins-Pattern {',
        '        "origin=Debian,codename=${distro_codename},label=Debian";',
        '        "origin=Debian,codename=${distro_codename}-updates";',
        '        "origin=Debian,codename=${distro_codename},label=Debian-Security";',
        '        "origin=Debian,codename=${distro_codename}-security,label=Debian-Security";',
        '};',
        // a restart is KoBox's to schedule, announced to the members the day before
        'Unattended-Upgrade::Automatic-Reboot "false";',
        'Unattended-Upgrade::Remove-Unused-Dependencies "false";',
        'Unattended-Upgrade::Remove-New-Unused-Dependencies "false";',
        // the one removal: old kernels. A 1 GB /boot holds about fifteen, and
        // Debian 13 ships one a month; the running one and the newest stay.
        'Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";',
        '',
      ].join('\n'),
    ),
    file(APT_DAILY_DROPIN, timerAt(LISTS_REFRESHED_AT)),
    file(APT_DAILY_UPGRADE_DROPIN, timerAt(UPGRADES_INSTALLED_AT)),
  ];
}
