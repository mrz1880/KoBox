import { ComponentName } from './ComponentName.js';

export interface ComponentSpec {
  readonly name: ComponentName;
  readonly dependsOn: readonly ComponentName[];
}

function spec(name: string, dependsOn: readonly string[] = []): ComponentSpec {
  return {
    name: ComponentName.parse(name),
    dependsOn: dependsOn.map((dep) => ComponentName.parse(dep)),
  };
}

// Catalog order is the deterministic tie-breaker of the topological sort.
// kobox-core comes first: it owns the dirs and units everything else assumes.
export const COMPONENT_CATALOG: readonly ComponentSpec[] = [
  spec('kobox-core'),
  spec('apt-sources'),
  spec('sshd'),
  spec('tweaks'),
  spec('quota'),
  spec('dnscrypt'),
  // bind forwards to dnscrypt (127.0.0.1:52): resolver first
  spec('bind', ['dnscrypt']),
  spec('nginx'),
  spec('rtorrent'),
  spec('rutorrent', ['nginx', 'rtorrent']),
  spec('ipset'),
  spec('fail2ban', ['sshd']),
  spec('openvpn'),
  spec('postfix'),
  // certbot validates through the running nginx (:80 ACME block)
  spec('letsencrypt', ['nginx']),
  // cron entries call the kobox CLI which the core component laid down
  spec('scheduler', ['kobox-core']),
  // what the night installed is reported by a scheduled kobox job
  spec('unattended-upgrades', ['scheduler']),
  // Phase 6 — the SSR portal sits behind nginx and needs the core account/DB
  spec('portal', ['kobox-core', 'nginx']),
  // Phase 6 — vendored extras (KEEP from prod): NFS/Samba homes, hardened shell
  spec('nfs', ['kobox-core']),
  spec('samba', ['kobox-core']),
  spec('shellinabox', ['nginx']),
  // Phase 8 — NanoMon monitoring, proxied by nginx behind the admin session
  spec('nanomon', ['nginx']),
  spec('speedtest', ['kobox-core']),
  // Nextcloud is a PHP app behind the same nginx and the same portal session
  spec('nextcloud', ['nginx', 'kobox-core']),
];
