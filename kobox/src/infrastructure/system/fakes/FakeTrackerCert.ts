import type { IpAddress } from '../../../domain/shared/IpAddress.js';
import type { TrackerHost } from '../../../domain/tracker/TrackerHost.js';
import type { TrackerPort } from '../../../domain/tracker/TrackerPort.js';
import type { FetchedCert, TrackerCertPort } from '../../../domain/tracker/ports.js';

export class FakeTrackerCert implements TrackerCertPort {
  private readonly certs = new Map<string, FetchedCert>();
  readonly fetchedHosts: string[] = [];
  readonly contacted: string[] = [];

  givenCert(host: string, cert: FetchedCert): void {
    this.certs.set(host, cert);
  }

  fetch(
    host: TrackerHost,
    _port: TrackerPort,
    address: IpAddress,
  ): Promise<FetchedCert | undefined> {
    this.contacted.push(address.value);
    this.fetchedHosts.push(host.value);
    return Promise.resolve(this.certs.get(host.value));
  }
}
