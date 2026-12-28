import { renderNfsExports, type NfsExportWiring } from '../../domain/installation/rendering.js';
import type { NetworkServicePort, UserIdentityPort } from '../../domain/security/ports.js';
import type { ManagedFilesPort } from '../../domain/shared/files.js';
import { VPN_VARIANTS, bindsClientAddress, subnetOf } from '../../domain/security/vpn.js';
import type { UserRepository } from '../../domain/user/ports.js';
import type { SecuritySettings } from './settings.js';

interface Deps {
  readonly users: UserRepository;
  readonly identity: UserIdentityPort;
  readonly files: ManagedFilesPort;
  readonly reload: NetworkServicePort;
  readonly settings: SecuritySettings;
}

// Whole-state render of the per-member NFS home exports: each active member's
// home is exported to their own address in the VPN tunnels that hold a client to
// it (not tap), never to a subnet, a wildcard or a trusted public address. NFS v3 is clear text and authorised by
// source IP alone, so it rides the tunnels only, like Samba. MySB also exported
// to the trusted addresses; that reached a home read-write straight over the
// internet and was dropped on 2026-12-22. Declarative and idempotent: a
// suspended member drops off the next render.
export class RenderNfsExports {
  constructor(private readonly deps: Deps) {}

  async execute(): Promise<void> {
    const { users, identity, files, reload, settings } = this.deps;
    const active = (await users.listAll()).filter((user) => !user.status.isSuspended());
    const wirings: NfsExportWiring[] = [];
    for (const user of active) {
      const { vpnHost } = user;
      const tunnels =
        vpnHost === undefined
          ? []
          : VPN_VARIANTS.filter(bindsClientAddress).map((variant) => subnetOf(variant, settings.vpn).addressOf(vpnHost));
      const ids = await identity.idsOf(user.username);
      if (ids === undefined) {
        // no system account behind the row: nothing to map a client onto
        continue;
      }
      wirings.push({
        username: user.username,
        ids,
        clients: tunnels,
      });
    }

    const changed = await files.apply([renderNfsExports(wirings)]);
    if (changed.length > 0) {
      await reload.reloadNfsExports();
    }
  }
}
