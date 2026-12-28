import { X509Certificate } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { ManagedFilesPort } from '../../domain/shared/files.js';
import { vouchesOnlyFor } from '../../domain/tracker/certificateScope.js';
import type { TrackerHost } from '../../domain/tracker/TrackerHost.js';
import type { CertStorePort } from '../../domain/tracker/ports.js';
import type { Logger } from '../logging/logger.js';
import type { CommandRunner } from './CommandRunner.js';

// Every name a certificate is valid for: its alternative names, or its common
// name when it has none. An entry that is not a DNS name comes back as is, and
// matches no host.
function namesOf(pem: string): readonly string[] {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    return []; // unreadable: it vouches for nobody
  }
  const { subjectAltName, subject } = certificate;
  return subjectAltName === undefined
    ? [...subject.matchAll(/^CN=(.*)$/gm)].map((match) => match[1] ?? '')
    : subjectAltName.split(', ').map((entry) => entry.replace(/^DNS:/, ''));
}

// PEMs land as real files (write-if-changed via ManagedFilesPort), not the
// legacy symlink-into-/opt dance. rehash failures are logged, not thrown:
// the cert on disk is the truth, the hash links are an optimization.
export class CertStoreAdapter implements CertStorePort {
  constructor(
    private readonly files: ManagedFilesPort,
    private readonly runner: CommandRunner,
    private readonly logger: Logger,
    private readonly certsDir = '/etc/ssl/certs',
  ) {}

  // A certificate the box must not trust is left out, and one installed before
  // is taken back. A tracker certified by a public authority loses nothing: the
  // store already holds what verifies it.
  async install(host: TrackerHost, pem: string): Promise<void> {
    if (!vouchesOnlyFor(host, namesOf(pem)) || (await this.canSignOthers(pem))) {
      this.logger.warn({ host: host.value }, 'tracker certificate kept out of the trust store');
      return this.remove(host);
    }
    await this.files.apply([
      {
        path: this.pemPath(host),
        content: pem,
        mode: '0644',
        owner: 'root',
        group: 'root',
      },
    ]);
  }

  remove(host: TrackerHost): Promise<void> {
    const path = this.pemPath(host);
    if (existsSync(path)) {
      unlinkSync(path);
    }
    return Promise.resolve();
  }

  async rehash(): Promise<void> {
    try {
      const result = await this.runner.run({
        command: 'openssl',
        args: ['rehash', this.certsDir],
      });
      if (result.exitCode !== 0) {
        this.logger.warn({ stderr: result.stderr }, 'openssl rehash failed');
      }
    } catch (error) {
      this.logger.warn({ error }, 'openssl rehash failed');
    }
  }

  // openssl's own answer, old certificates without the CA extension included;
  // anything but a clear no counts as a yes
  private async canSignOthers(pem: string): Promise<boolean> {
    const result = await this.runner.run({
      command: 'openssl',
      args: ['x509', '-noout', '-purpose'],
      stdin: pem,
    });
    return result.exitCode !== 0 || !/^SSL server CA : No$/m.test(result.stdout);
  }

  private pemPath(host: TrackerHost): string {
    return join(this.certsDir, `${host.value}.pem`);
  }
}
