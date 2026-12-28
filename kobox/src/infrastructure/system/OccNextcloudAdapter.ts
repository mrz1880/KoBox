import { WEB_SERVER_USER } from '../../domain/installation/platform.js';
import {
  NEXTCLOUD_MOUNTS,
  type NextcloudPort,
  type NextcloudSystemValue,
} from '../../domain/installation/NextcloudPort.js';
import type { FileIndexPort } from '../../domain/torrent/ports.js';
import type { Password } from '../../domain/user/Password.js';
import type { Username } from '../../domain/user/Username.js';
import { runOrThrow, type CommandRunner } from './CommandRunner.js';

const OCC = '/var/www/nextcloud/occ';
// an upgrade migrates the database and every app: minutes, not seconds
const OCC_UPGRADE_TIMEOUT_MS = 900_000;

// occ takes its arguments as argv, never as a shell line, so a member's name
// reaches it as one token whatever it contains. The Username value object has
// already refused anything odd, and this keeps that guarantee end to end.
export class OccNextcloudAdapter implements NextcloudPort, FileIndexPort {
  constructor(private readonly runner: CommandRunner) {}

  private occ(args: readonly string[], env?: Readonly<Record<string, string>>) {
    return {
      command: 'runuser',
      args: ['-u', WEB_SERVER_USER, '--', 'php', OCC, ...args],
      ...(env !== undefined && { env }),
    };
  }

  async isInstalled(): Promise<boolean> {
    const result = await this.runner.run(this.occ(['status', '--output=json']));
    return result.exitCode === 0 && result.stdout.includes('"installed":true');
  }

  async install(adminUser: string, adminPassword: string): Promise<void> {
    // occ offers --password-from-env for user:add but nothing equivalent for
    // maintenance:install, so this one password does travel in argv. It is
    // visible in /proc for the life of a short root-only process, once, on a
    // box being installed. Worth writing down rather than leaving to be
    // rediscovered as a surprise.
    await runOrThrow(
      this.runner,
      this.occ([
        'maintenance:install',
        '--database=sqlite',
        `--admin-user=${adminUser}`,
        `--admin-pass=${adminPassword}`,
        '--data-dir=/var/lib/nextcloud/data',
      ]),
    );
  }

  async enterMaintenance(): Promise<void> {
    await runOrThrow(this.runner, this.occ(['maintenance:mode', '--on']));
  }

  async leaveMaintenance(): Promise<void> {
    await runOrThrow(this.runner, this.occ(['maintenance:mode', '--off']));
  }

  async upgrade(): Promise<void> {
    await runOrThrow(this.runner, {
      ...this.occ(['upgrade', '--no-interaction']),
      timeoutMs: OCC_UPGRADE_TIMEOUT_MS,
    });
  }

  // occ answers 0 for an app that was not enabled
  async disableApp(app: string): Promise<void> {
    await runOrThrow(this.runner, this.occ(['app:disable', app]));
  }

  async setSystemValues(values: readonly NextcloudSystemValue[]): Promise<void> {
    for (const { key, value, type } of values) {
      await runOrThrow(
        this.runner,
        this.occ(['config:system:set', key, `--value=${value}`, `--type=${type}`]),
      );
    }
  }

  async enableApp(app: string): Promise<void> {
    await runOrThrow(this.runner, this.occ(['app:enable', app]));
  }

  // user_saml in its environment-variable mode. Its settings are untyped on
  // purpose (no --type): it reads some of them both as a flag and as a number.
  // Provider 1 is the one it reads the variable's name from; a fresh install
  // has none, and saml:config:set says so by failing.
  async trustPortalSignIn(variable: string): Promise<void> {
    const settings: readonly (readonly [string, string])[] = [
      ['type', 'environment-variable'],
      // a portal member without a Nextcloud account gets an error, not an account
      ['general-require_provisioned_account', '1'],
      // nobody signed in to the portal still gets Nextcloud's own sign-in page
      ['general-nextcloud_login_form', '1'],
    ];
    for (const [key, value] of settings) {
      await runOrThrow(this.runner, this.occ(['config:app:set', 'user_saml', key, `--value=${value}`]));
    }
    const mapVariable = this.occ(['saml:config:set', `--general-uid_mapping=${variable}`, '1']);
    if ((await this.runner.run(mapVariable)).exitCode !== 0) {
      await runOrThrow(this.runner, this.occ(['saml:config:create']));
      await runOrThrow(this.runner, mapVariable);
    }
  }

  async serveAt(address: { readonly host: string; readonly port: number }): Promise<void> {
    const settings: readonly (readonly string[])[] = [
      // index 0 stays localhost: occ and the box itself still reach it that way
      ['trusted_domains', '0', '--value=localhost'],
      ['trusted_domains', '1', `--value=${address.host}`],
      ['overwritewebroot', '--value=/nextcloud'],
      ['overwriteprotocol', '--value=https'],
      ['overwrite.cli.url', `--value=https://${address.host}:${String(address.port)}/nextcloud`],
    ];
    for (const setting of settings) {
      await runOrThrow(this.runner, this.occ(['config:system:set', ...setting]));
    }
  }

  async hasUser(username: Username): Promise<boolean> {
    const info = await this.runner.run(this.occ(['user:info', username.value]));
    return info.exitCode === 0;
  }

  // Nextcloud indexes a member's folders itself and missed the ones made on
  // disk: scan the three mounts, and only those. No account (or no Nextcloud
  // at all, where occ itself fails) means nothing to look at.
  async refresh(username: Username): Promise<void> {
    if (!(await this.hasUser(username))) {
      return;
    }
    for (const mount of NEXTCLOUD_MOUNTS) {
      await runOrThrow(
        this.runner,
        this.occ(['files:scan', `--path=/${username.value}/files/${mount.label}`]),
      );
    }
  }

  async setUserPassword(username: Username, password: Password): Promise<void> {
    const subcommand = (await this.hasUser(username)) ? 'user:resetpassword' : 'user:add';
    // through the environment: an argv is readable by every user in /proc
    await runOrThrow(
      this.runner,
      this.occ([subcommand, '--password-from-env', username.value], {
        OC_PASS: password.reveal(),
      }),
    );
  }

  async deleteUser(username: Username): Promise<void> {
    if (!(await this.hasUser(username))) {
      return;
    }
    await runOrThrow(this.runner, this.occ(['user:delete', username.value]));
  }

  // a disabled account keeps its files and shares, and nothing signs in to it
  async setUserEnabled(username: Username, enabled: boolean): Promise<void> {
    if (!(await this.hasUser(username))) {
      return;
    }
    await runOrThrow(
      this.runner,
      this.occ([enabled ? 'user:enable' : 'user:disable', username.value]),
    );
  }

  async setAdmin(username: Username, admin: boolean): Promise<void> {
    await runOrThrow(
      this.runner,
      this.occ([admin ? 'group:adduser' : 'group:removeuser', 'admin', username.value]),
    );
  }

  async ensureLocalMount(username: Username, label: string, absolutePath: string): Promise<void> {
    const listed = await this.runner.run(this.occ(['files_external:list', '--output=json']));
    if (listed.exitCode === 0 && listed.stdout.includes(`"${label}"`)) {
      return;
    }
    const created = await this.runner.run(
      this.occ(['files_external:create', `/${label}`, 'local', 'null::null', '--output=json']),
    );
    const mountId = created.stdout.trim();
    if (mountId === '') {
      return;
    }
    await runOrThrow(
      this.runner,
      this.occ(['files_external:config', mountId, 'datadir', absolutePath]),
    );
    await runOrThrow(this.runner, this.occ(['files_external:applicable', mountId, '--add-user', username.value]));
  }
}
