import type { RenderedFile } from '../shared/files.js';
import { managedHeader } from '../shared/managedHeader.js';
import type { Username } from '../user/Username.js';
import type { VpnHost } from '../user/VpnHost.js';
import type { Cidr } from './Cidr.js';
import type { DynDnsHost } from './DynDnsHost.js';
import type { VpnSettings } from './FirewallPolicy.js';

// The three legacy variants, kept for client compatibility. TAP runs in
// server-subnet mode (no bridge): a seedbox has no LAN to bridge into, which
// removes the whole br0/OpenVPN-Bridge.bsh machinery.
export const VPN_VARIANTS = ['tun-gw', 'tun', 'tap'] as const;
export type VpnVariant = (typeof VPN_VARIANTS)[number];

// Where client profiles are rendered; deprovisioning removes the whole
// per-user subtree (the .ovpn embeds the private key).
export const VPN_PROFILES_BASE = '/etc/kobox/vpn-profiles';

// The non-root system group the portal process runs under; it owns the
// rendered .ovpn profiles so the portal can stream them (Phase 6).
export const PORTAL_GROUP = 'kobox-portal';
// and the account of the same name
export const PORTAL_ACCOUNT = PORTAL_GROUP;

// EC PKI (easy-rsa EASYRSA_ALGO=ec): no dh.pem exists anywhere — the server
// runs `dh none` and OpenVPN negotiates ECDHE.
export interface VpnServerPaths {
  readonly caCrt: string;
  readonly serverCrt: string;
  readonly serverKey: string;
  // The easy-rsa CRL: crl-verify makes each server reject a revoked client on
  // its next connection. The file must always exist (ensurePki gen-crl seeds an
  // empty one) or OpenVPN refuses to start.
  readonly crlPem: string;
}

export interface VpnClientMaterial {
  readonly caCrt: string;
  readonly userCrt: string;
  readonly userKey: string;
}

interface VariantShape {
  readonly dev: 'tun' | 'tap';
  readonly redirectGateway: boolean;
}

const VARIANT_SHAPES: Record<VpnVariant, VariantShape> = {
  'tun-gw': { dev: 'tun', redirectGateway: true },
  tun: { dev: 'tun', redirectGateway: false },
  tap: { dev: 'tap', redirectGateway: false },
};

/**
 * Whether the server holds a client to the address it was given. A tun server
 * drops a packet from any other source; a tap one carries ethernet frames, so a
 * client there takes the address it wants, another member's included.
 *
 * @param variant the tunnel
 * @returns true when a source address proves who the client is
 */
export function bindsClientAddress(variant: VpnVariant): boolean {
  return VARIANT_SHAPES[variant].dev === 'tun';
}

function portOf(variant: VpnVariant, vpn: VpnSettings): number {
  if (variant === 'tun-gw') {
    return vpn.tunGwPort;
  }
  return variant === 'tun' ? vpn.tunPort : vpn.tapPort;
}

export function subnetOf(variant: VpnVariant, vpn: VpnSettings): Cidr {
  if (variant === 'tun-gw') {
    return vpn.tunGwSubnet;
  }
  return variant === 'tun' ? vpn.tunSubnet : vpn.tapSubnet;
}

// Where each tunnel looks up the address of a connecting client, by the common
// name of its certificate (the username). One directory per tunnel, because the
// same host number makes a different address in each.
export function vpnClientAddressDir(variant: VpnVariant): string {
  return `/etc/openvpn/server/kobox-ccd-${variant}`;
}

// Hardened shared base: AEAD ciphers only, no compression (VORACLE), dropped
// privileges. Applies to servers and clients alike.
const COMMON_CRYPTO = ['data-ciphers AES-256-GCM:AES-128-GCM', 'auth SHA256'];

export function renderOpenVpnServer(
  variant: VpnVariant,
  vpn: VpnSettings,
  pki: VpnServerPaths,
): RenderedFile {
  const shape = VARIANT_SHAPES[variant];
  const subnet = subnetOf(variant, vpn);
  const push = [
    ...(shape.redirectGateway
      ? ['push "redirect-gateway def1 bypass-dhcp"', 'push "block-outside-dns"']
      : []),
    `push "dhcp-option DNS ${subnet.gatewayAddress}"`,
  ];
  return {
    path: `/etc/openvpn/server/kobox-${variant}.conf`,
    content: [
      managedHeader('#', `OpenVPN server (${variant})`),
      `port ${String(portOf(variant, vpn))}`,
      'proto udp4',
      `dev ${shape.dev}`,
      'topology subnet',
      // no pool: every client gets its member's address from client-config-dir,
      // and ccd-exclusive refuses a certificate that has none (a deleted member)
      `server ${subnet.networkAddress} ${subnet.netmask} nopool`,
      `client-config-dir ${vpnClientAddressDir(variant)}`,
      'ccd-exclusive',
      `ca ${pki.caCrt}`,
      `cert ${pki.serverCrt}`,
      `key ${pki.serverKey}`,
      `crl-verify ${pki.crlPem}`,
      'dh none',
      ...COMMON_CRYPTO,
      'keepalive 10 120',
      'persist-key',
      'persist-tun',
      'user nobody',
      'group nogroup',
      `status /var/log/openvpn/kobox-${variant}-status.log`,
      'verb 3',
      ...push,
      '',
    ].join('\n'),
    mode: '0600',
    owner: 'root',
    group: 'root',
  };
}

export function renderOpenVpnClientAddress(
  username: Username,
  variant: VpnVariant,
  host: VpnHost,
  vpn: VpnSettings,
): RenderedFile {
  const subnet = subnetOf(variant, vpn);
  return {
    path: `${vpnClientAddressDir(variant)}/${username.value}`,
    content: [
      managedHeader('#', `address of ${username.value} in the ${variant} tunnel`),
      `ifconfig-push ${subnet.addressOf(host)} ${subnet.netmask}`,
      '',
    ].join('\n'),
    // read by the server after it has dropped to nobody
    mode: '0644',
    owner: 'root',
    group: 'root',
  };
}

// A suspended member keeps their certificate: `disable` is what makes the
// server refuse it, and resuming them writes the address back.
export function renderOpenVpnClientRefusal(username: Username, variant: VpnVariant): RenderedFile {
  return {
    path: `${vpnClientAddressDir(variant)}/${username.value}`,
    content: [
      managedHeader('#', `${username.value} is suspended, no ${variant} tunnel`),
      'disable',
      '',
    ].join('\n'),
    // read by the server after it has dropped to nobody
    mode: '0644',
    owner: 'root',
    group: 'root',
  };
}

export function renderOpenVpnClientProfile(
  username: Username,
  variant: VpnVariant,
  remote: DynDnsHost,
  vpn: VpnSettings,
  material: VpnClientMaterial,
): RenderedFile {
  const shape = VARIANT_SHAPES[variant];
  return {
    path: `${VPN_PROFILES_BASE}/${username.value}/kobox-${variant}.ovpn`,
    content: [
      managedHeader('#', `OpenVPN client profile for ${username.value} (${variant})`),
      'client',
      `remote ${remote.value} ${String(portOf(variant, vpn))}`,
      'proto udp4',
      `dev ${shape.dev}`,
      'resolv-retry infinite',
      'nobind',
      'persist-key',
      'persist-tun',
      'remote-cert-tls server',
      ...COMMON_CRYPTO,
      'verb 3',
      '<ca>',
      material.caCrt,
      '</ca>',
      '<cert>',
      material.userCrt,
      '</cert>',
      '<key>',
      material.userKey,
      '</key>',
      '',
    ].join('\n'),
    mode: '0640',
    owner: 'root',
    // the portal (kobox-portal group) streams these on /access/ovpn; a
    // member has no right to read the file itself (Phase 6)
    group: PORTAL_GROUP,
  };
}
