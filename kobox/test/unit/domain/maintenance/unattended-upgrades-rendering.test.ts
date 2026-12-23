import { describe, expect, it } from 'vitest';
import { renderUnattendedUpgrades } from '../../../../src/domain/maintenance/unattendedUpgradesRendering.js';

function fileAt(path: string): string {
  const found = renderUnattendedUpgrades().find((file) => file.path === path);
  if (found === undefined) {
    throw new Error(`nothing rendered at ${path}`);
  }
  return found.content;
}

describe('the nightly upgrades configuration', () => {
  // the package's own defaults stop at the point releases and security: the
  // stable-updates suite carries fixes that cannot wait for the next point release
  it('should_take_every_debian_stable_origin', () => {
    const apt = fileAt('/etc/apt/apt.conf.d/52kobox-unattended-upgrades');

    expect(apt).toContain('APT::Periodic::Unattended-Upgrade "1";');
    expect(apt).toContain('"origin=Debian,codename=${distro_codename}-updates";');
    expect(apt).toContain('"origin=Debian,codename=${distro_codename}-security,label=Debian-Security";');
  });

  // a restart is KoBox's to schedule, announced to the members the day before
  it('should_never_restart_the_box_nor_remove_a_package_beyond_old_kernels', () => {
    const apt = fileAt('/etc/apt/apt.conf.d/52kobox-unattended-upgrades');

    expect(apt).toContain('Unattended-Upgrade::Automatic-Reboot "false";');
    expect(apt).toContain('Unattended-Upgrade::Remove-Unused-Dependencies "false";');
    expect(apt).toContain('Unattended-Upgrade::Remove-New-Unused-Dependencies "false";');
    // a 1 GB /boot holds about fifteen kernels, and Debian 13 ships one a month
    expect(apt).toContain('Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";');
  });

  it('should_install_at_04_30_after_refreshing_the_lists_at_04_00', () => {
    expect(fileAt('/etc/systemd/system/apt-daily.timer.d/kobox.conf')).toContain(
      'OnCalendar=\nOnCalendar=*-*-* 04:00\nRandomizedDelaySec=0',
    );
    expect(fileAt('/etc/systemd/system/apt-daily-upgrade.timer.d/kobox.conf')).toContain(
      'OnCalendar=\nOnCalendar=*-*-* 04:30\nRandomizedDelaySec=0',
    );
  });
});
