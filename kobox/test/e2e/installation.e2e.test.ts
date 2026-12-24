import Database from 'better-sqlite3';
import { execFile, execFileSync, type ExecFileSyncOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { parsePinsFile } from '../../src/interfaces/artifactPins.js';
import { Resolver } from 'node:dns/promises';
import { createServer as createHttpsServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigDocument } from '../../src/domain/installation/ConfigDocument.js';
import {
  MEMBER_PORT_RESERVATION_PATH,
  renderNextcloudSite,
} from '../../src/domain/installation/rendering.js';
import { buildDump } from '../fixtures/migration/buildDump.js';
import { waitForScgi } from './support/scgi.js';

// The Phase 4 product: a fresh Debian 13 container becomes a full KoBox box
// through bootstrap/install.sh alone, then `create user -> everything works`
// through the INSTALLED systemd worker (not --once). apt talks to the real
// mirrors (the sanctioned network path); the ruTorrent artifact comes from a
// local https fixture — no other outbound traffic.

const onDebianAsRoot =
  process.platform === 'linux' && process.getuid?.() === 0 && existsSync('/.dockerenv');

const execFileAsync = promisify(execFile);
const CLI = 'dist/interfaces/cli/main.js';
const USER = 'inste2e';
// a member brought over from MySB with the ports that box gave them, outside
// the fixed blocks v1.0.62 reserved (45000-45999, 51101-52100)
const IMPORTED = 'inste2emysb';
const IMPORTED_RTORRENT_PORT = 38000;
const IMPORTED_SCGI_PORT = 38001;
const RESERVED_PORTS_KEY = 'net.ipv4.ip_local_reserved_ports';
const FIXTURE_IP = '127.0.0.2';
const ARTIFACT_HOST = 'lists.example.net';
const ARTIFACT_PORT = 8446;
// stands for the remote peer of an outgoing connection
const PEER_FIXTURE_PORT = 8447;
const INSTALL_TIMEOUT_MS = 900_000;
// marker secret: must reach the root worker's env and NEVER the portal's
const PORTAL_FORBIDDEN_SECRET = 'worker-only-secret-marker';

let env: NodeJS.ProcessEnv;
let fixtureDir: string;
let artifactServer: Server | undefined;
let artifactSha = '';
let dumpDir: string | undefined;
let reservedPortsBefore = '';
let nextArtifactSha = '';

function sh(command: string, args: string[], options: ExecFileSyncOptions = {}): string {
  return execFileSync(command, args, { encoding: 'utf8', env, ...options }) as string;
}

function kobox(args: string[], stdin?: string): string {
  return sh('node', [CLI, ...args], stdin === undefined ? {} : { input: stdin });
}

function isActive(unit: string): boolean {
  try {
    return sh('systemctl', ['is-active', unit], { stdio: 'pipe' }).trim() === 'active';
  } catch {
    return false;
  }
}

function isEnabled(unit: string): boolean {
  try {
    return sh('systemctl', ['is-enabled', unit], { stdio: 'pipe' }).trim() === 'enabled';
  } catch {
    return false;
  }
}

function userExists(): boolean {
  try {
    sh('id', ['-u', USER], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function waitFor(what: string, check: () => boolean, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

function generateCert(cn: string): { key: Buffer; cert: Buffer; pemPath: string } {
  const keyPath = join(fixtureDir, `${cn}.key`);
  const pemPath = join(fixtureDir, `${cn}.pem`);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', pemPath, '-days', '30',
    '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`,
  ], { stdio: 'ignore' });
  return { key: readFileSync(keyPath), cert: readFileSync(pemPath), pemPath };
}

function buildArtifactTarball(): Buffer {
  const src = join(fixtureDir, 'rutorrent-src');
  mkdirSync(join(src, 'conf'), { recursive: true });
  writeFileSync(join(src, 'index.html'), '<html>ruTorrent fixture</html>\n');
  writeFileSync(join(src, 'conf/.keep'), '');
  const tarPath = join(fixtureDir, 'rutorrent.tar.gz');
  execFileSync('tar', ['-czf', tarPath, '-C', fixtureDir, 'rutorrent-src']);
  return readFileSync(tarPath);
}

// the next ruTorrent release: its page changed, and it no longer ships conf/.keep
function buildNextArtifactTarball(): Buffer {
  const src = join(fixtureDir, 'rutorrent-next-src');
  mkdirSync(join(src, 'conf'), { recursive: true });
  writeFileSync(join(src, 'index.html'), '<html>ruTorrent fixture, next release</html>\n');
  const tarPath = join(fixtureDir, 'rutorrent-next.tar.gz');
  execFileSync('tar', ['-czf', tarPath, '-C', fixtureDir, 'rutorrent-next-src']);
  return readFileSync(tarPath);
}

// Stops a member's rtorrent, offers its torrent port to an outgoing connection,
// then expects rtorrent back on that port at once.
async function expectRtorrentStraightBackAfterItsPortWasOffered(username: string): Promise<void> {
  // 2026-11-04, production: a member's rtorrent failed to restart for a
  // minute with "Could not open/bind port for listening: Address already in
  // use". While it was down, the kernel had lent its torrent port to an
  // outgoing connection as an ephemeral source port, and that socket's
  // TIME_WAIT blocked the bind. Narrowing the ephemeral range to the
  // member's port alone makes the kernel pick it here too, unless the host
  // keeps it reserved: then it has no port to lend and refuses the connect.
  // (A wider range would not do: connect() prefers odd ports, and the
  // member's may be even.)
  const unit = `rtorrent-${username}`;
  const rc = readFileSync(`/home/${username}/.rtorrent.rc`, 'utf8');
  const torrentPort = Number(/network\.listen\.port\.range\.set = (\d+)-/.exec(rc)?.[1]);
  const scgiPort = Number(/network\.scgi\.open_port = 127\.0\.0\.1:(\d+)/.exec(rc)?.[1]);
  const socketsOn = (port: number, state: string): string =>
    sh('ss', ['-Htan', 'state', state, `( sport = :${String(port)} )`]).trim();

  sh('systemctl', ['stop', unit]);
  // sockets the old listener left keep the port bound, and the kernel
  // never lends a bound port: start from a port nothing holds any more
  await waitFor('a quiet torrent port', () => socketsOn(torrentPort, 'all') === '', 90_000);
  const ephemeralRange = sh('sysctl', ['-n', 'net.ipv4.ip_local_port_range']).trim();
  try {
    sh('sysctl', [
      '-qw',
      `net.ipv4.ip_local_port_range=${String(torrentPort)} ${String(torrentPort)}`,
    ]);
    // the client closes first, so the TIME_WAIT lands on its source port
    sh('python3', [
      '-c',
      [
        'import socket',
        // a fixed port: one taken from the narrowed range would starve the client
        `server = socket.create_server(("${FIXTURE_IP}", ${String(PEER_FIXTURE_PORT)}))`,
        'try:',
        '    client = socket.create_connection(server.getsockname())',
        'except OSError as refused:',
        // EADDRNOTAVAIL: no port left to lend; anything else is a real failure
        '    if refused.errno != 99:',
        '        raise',
        '    raise SystemExit(0)',
        'peer, _ = server.accept()',
        'client.close()',
        'peer.recv(1)',
        'peer.close()',
        'server.close()',
      ].join('\n'),
    ]);
  } finally {
    sh('sysctl', ['-qw', `net.ipv4.ip_local_port_range=${ephemeralRange}`]);
  }
  sh('systemctl', ['start', unit]);

  // rtorrent opens SCGI before it binds the torrent port, and a failed bind
  // leaves SCGI up for an instant: wait on the torrent port itself
  await waitFor(
    'rtorrent listening for peers',
    () => socketsOn(torrentPort, 'listening') !== '',
    5_000,
  );
  await waitForScgi(scgiPort, 5_000);
  expect(isActive(unit)).toBe(true);
}


// A pins file naming only ruTorrent, served by the local artifact fixture.
// The non-root portal reads it too, so it lives where the portal can read
// (/var/lib/kobox), not in a root-only temporary directory.
function ruTorrentPins(archive: string, sha256: string): string {
  const dir = '/var/lib/kobox/e2e-pins';
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const path = join(dir, `pins-${archive}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      rutorrent: { url: `https://${ARTIFACT_HOST}:${String(ARTIFACT_PORT)}/${archive}`, sha256 },
      // the build members run, as every other suite gets it
      rtorrent: parsePinsFile(readFileSync('test/fixtures/pins-e2e.json', 'utf8')).rtorrent,
    }),
  );
  return path;
}

describe.skipIf(!onDebianAsRoot)('E2E: fresh Debian 13 -> bootstrap -> full stack', () => {
  beforeAll(async () => {
    // NOT under /tmp: the portal unit runs ProtectSystem=strict, whose only
    // writable path is /var/lib/kobox. A unique subdir of it keeps this suite
    // isolated from the others (a shared /var/lib/kobox/kobox.db would carry
    // another suite's state in here) while staying writable for the portal.
    mkdirSync('/var/lib/kobox', { recursive: true });
    const dir = mkdtempSync('/var/lib/kobox/e2e-install-');
    fixtureDir = mkdtempSync(join(tmpdir(), 'kobox-install-fixtures-'));
    execFileSync('bash', ['docker/e2e-setup.sh']);
    // Docker lets unprivileged processes bind any port inside a container; a
    // real box reserves the ones below 1024 for root. Under Docker's 0, a
    // service dropping root to listen on 127.0.0.1:52 passed here and died on
    // the first production box with "bind: permission denied".
    execFileSync('sysctl', ['-w', 'net.ipv4.ip_unprivileged_port_start=1024']);

    const tarball = buildArtifactTarball();
    artifactSha = createHash('sha256').update(tarball).digest('hex');
    const nextTarball = buildNextArtifactTarball();
    nextArtifactSha = createHash('sha256').update(nextTarball).digest('hex');
    const tls = generateCert(ARTIFACT_HOST);
    artifactServer = createHttpsServer({ key: tls.key, cert: tls.cert }, (request, response) => {
      if (request.url === '/rutorrent.tar.gz') {
        response.writeHead(200);
        response.end(tarball);
        return;
      }
      if (request.url === '/rutorrent-next.tar.gz') {
        response.writeHead(200);
        response.end(nextTarball);
        return;
      }
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => artifactServer?.listen(ARTIFACT_PORT, FIXTURE_IP, resolve));

    env = {
      ...process.env,
      KOBOX_DB: join(dir, 'kobox.db'),
      KOBOX_SPOOL: join(dir, 'events'),
      KOBOX_BIN: `/usr/bin/env node ${process.cwd()}/${CLI}`,
      KOBOX_STRICT_SERVICES: '1',
      KOBOX_VPN_REMOTE: 'seedbox.example.org',
      KOBOX_PINS_FILE: ruTorrentPins('rutorrent.tar.gz', artifactSha),
      // a worker-only secret, to prove the non-root portal never receives it
      KOBOX_E2E_PROBE_SECRET: PORTAL_FORBIDDEN_SECRET,
      NODE_EXTRA_CA_CERTS: tls.pemPath,
    };

    // leftovers from earlier runs must not shadow this one
    for (const name of [USER, IMPORTED]) {
      try {
        execFileSync('systemctl', ['disable', '--now', `rtorrent-${name}`], { stdio: 'ignore' });
      } catch { /* absent */ }
      try {
        execFileSync('userdel', ['-r', name], { stdio: 'ignore' });
      } catch { /* absent */ }
    }
    reservedPortsBefore = execFileSync('sysctl', ['-n', RESERVED_PORTS_KEY], { encoding: 'utf8' }).trim();
    for (const tree of ['/var/www/rutorrent', '/var/www/rutorrent.previous', '/var/www/rutorrent.next']) {
      rmSync(tree, { recursive: true, force: true });
    }
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      if (artifactServer) {
        artifactServer.close(() => {
          resolve();
        });
      } else {
        resolve();
      }
    });
    // the container is shared with the other E2E suites: put the Phase 3
    // rules back (fail2ban off, permissive tables) and drop test residue
    const units = ['kobox-worker', 'kobox-firewall', 'fail2ban', `rtorrent-${USER}`, `rtorrent-${IMPORTED}`];
    for (const unit of units) {
      try {
        execFileSync('systemctl', ['disable', '--now', unit], { stdio: 'ignore' });
      } catch { /* absent */ }
    }
    for (const name of [USER, IMPORTED]) {
      try {
        execFileSync('userdel', ['-r', name], { stdio: 'ignore' });
      } catch { /* absent */ }
    }
    if (dumpDir !== undefined) {
      rmSync(dumpDir, { recursive: true, force: true });
    }
    // the reservation this suite's members got lives in the container's kernel
    execFileSync('sysctl', ['-qw', `${RESERVED_PORTS_KEY}=${reservedPortsBefore}`]);
    // filter only: the nat table is Docker's (embedded DNS DNAT) — flushing
    // it cuts the container's DNS for every later suite
    for (const args of [
      ['-P', 'INPUT', 'ACCEPT'], ['-P', 'FORWARD', 'ACCEPT'], ['-F'], ['-X'],
    ]) {
      try {
        execFileSync('iptables', args, { stdio: 'ignore' });
      } catch { /* table may be empty */ }
    }
  });

  it(
    'should_install_the_whole_stack_from_the_bootstrap_script',
    async () => {
      // async execFile: the artifact fixture server lives in THIS process
      // (an execFileSync would freeze its TLS handshakes — Phase 2 trap)
      const { stdout } = await execFileAsync(
        'bash',
        ['bootstrap/install.sh', '--allow-non-ext4'],
        { env: { ...env, KOBOX_SRC: process.cwd() }, timeout: INSTALL_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      );

      expect(stdout).toContain('kobox-core: installed');

      const status = JSON.parse(kobox(['install-status'])) as {
        name: string;
        state: string;
        reason: string | null;
      }[];
      const byName = new Map(status.map((row) => [row.name, row]));
      for (const name of [
        'kobox-core', 'sshd', 'tweaks', 'quota', 'nginx', 'rtorrent', 'rutorrent',
        'bind', 'fail2ban', 'openvpn', 'postfix', 'scheduler',
      ]) {
        expect(byName.get(name)?.state, name).toBe('installed');
      }
      // pgl is retired (Phase 5): no registry row at all
      expect(byName.has('pgl')).toBe(false);
      // trixie packages dnscrypt-proxy again (bookworm did not)
      expect(byName.get('dnscrypt')?.state).toBe('installed');
      expect(byName.get('apt-sources')?.state).toBe('skipped'); // flag not passed
    },
    INSTALL_TIMEOUT_MS,
  );

  it('should_resolve_names_through_bind_and_its_dnscrypt_forwarder', async () => {
    // bind forwards only to dnscrypt-proxy: if that hop were dead, the whole
    // box would lose DNS while every unit still reported active
    const resolver = new Resolver({ timeout: 10_000, tries: 2 });
    resolver.setServers(['127.0.0.1']);

    expect((await resolver.resolve4('deb.debian.org')).length).toBeGreaterThan(0);
  });

  it('should_leave_the_expected_units_running_and_configs_valid', () => {
    for (const unit of ['nginx', 'named', 'postfix', 'kobox-worker', 'dnscrypt-proxy']) {
      expect(isActive(unit), unit).toBe(true);
    }
    // Phase 6: the portal is part of the installed stack
    expect(isEnabled('kobox-portal')).toBe(true);
    expect(sh('named-checkconf', [])).toBe('');
    expect(isEnabled('kobox-firewall')).toBe(true);
    expect(isEnabled('fail2ban')).toBe(true);
    sh('sshd', ['-t']);
    sh('fail2ban-client', ['-t'], { stdio: 'pipe' });

    // This suite runs on a /tmp DB (0700 root) the non-root portal cannot
    // reach; a real install lives under /var/lib/kobox (setgid 2770
    // root:kobox-portal). Reproduce those perms so the portal can boot, then
    // prove the whole nginx auth_request -> portal chain denies /ru.
    const dbDir = dirname(env.KOBOX_DB ?? '');
    execFileSync('chmod', ['0711', dbDir]);
    for (const suffix of ['', '-wal', '-shm']) {
      const path = `${env.KOBOX_DB ?? ''}${suffix}`;
      if (existsSync(path)) {
        execFileSync('chgrp', ['kobox-portal', path]);
        execFileSync('chmod', ['0660', path]);
      }
    }
    sh('systemctl', ['restart', 'kobox-portal']);
    let code = '000';
    for (let i = 0; i < 50; i += 1) {
      code = sh('curl', ['-ks', '-o', '/dev/null', '-w', '%{http_code}',
        'https://127.0.0.1:8189/ru/']).trim();
      if (code === '401') {
        break;
      }
      execFileSync('sleep', ['0.2']);
    }
    // /ru is now gated by the portal session (auth_request), not Basic Auth
    expect(code).toBe('401');

    // ruTorrent's private trees are refused outright, by the real nginx: a 403
    // before any session check, where the rest of /ru answers 401
    for (const dir of ['share', 'conf', 'tests']) {
      const denied = sh('curl', ['-ks', '-o', '/dev/null', '-w', '%{http_code}',
        `https://127.0.0.1:8189/ru/${dir}/anything.php`]).trim();
      expect(denied).toBe('403');
    }

    // least privilege, proven on the RUNNING process: the root worker holds the
    // secret, the non-root portal's own env file and /proc/<pid>/environ do not
    expect(readFileSync('/etc/kobox/worker.env', 'utf8')).toContain(PORTAL_FORBIDDEN_SECRET);
    expect(readFileSync('/etc/kobox/portal.env', 'utf8')).not.toContain(PORTAL_FORBIDDEN_SECRET);
    const portalPid = sh('systemctl', ['show', '-p', 'MainPID', '--value', 'kobox-portal']).trim();
    expect(Number(portalPid)).toBeGreaterThan(0);
    const portalEnviron = readFileSync(`/proc/${portalPid}/environ`, 'utf8');
    expect(portalEnviron).not.toContain(PORTAL_FORBIDDEN_SECRET);
    // …while still getting the plain config it needs to run
    expect(portalEnviron).toContain('KOBOX_DB=');
    // vendored app landed from the verified fixture artifact
    expect(readFileSync('/var/www/rutorrent/index.html', 'utf8')).toContain('ruTorrent fixture');
  });


  it('should_have_converged_the_phase_1_3_desired_state_in_strict_mode', () => {
    // firewall: applied AND persisted (the Phase 3 debt)
    expect(existsSync('/etc/kobox/firewall.rules')).toBe(true);
    expect(sh('iptables-save', [])).toContain(':kobox-meter-out');
    // fail2ban jails incl. the publickey-flood filter
    expect(existsSync('/etc/fail2ban/jail.d/kobox.local')).toBe(true);
    expect(existsSync('/etc/fail2ban/filter.d/kobox-publickey-flood.conf')).toBe(true);
    // EC PKI bootstrapped, servers rendered with dh none and zero compression
    expect(existsSync('/etc/openvpn/kobox-pki/ca.crt')).toBe(true);
    expect(existsSync('/etc/openvpn/kobox-pki/issued/server.crt')).toBe(true);
    for (const variant of ['tun-gw', 'tun', 'tap']) {
      const conf = readFileSync(`/etc/openvpn/server/kobox-${variant}.conf`, 'utf8');
      expect(conf).toContain('dh none');
      expect(conf).not.toContain('comp-lzo');
    }
  });

  it(
    'should_create_a_user_end_to_end_through_the_installed_systemd_worker',
    async () => {
      kobox(['create-user', USER, '--email', `${USER}@example.org`, '--quota-gib', '10'], 's3cretpw\n');

      // no --once drain here: the INSTALLED worker service does the work
      await waitFor('account creation', () => userExists());
      await waitFor('rtorrent instance', () => isActive(`rtorrent-${USER}`));
      await waitFor('vpn client profile', () =>
        existsSync(`/etc/kobox/vpn-profiles/${USER}/kobox-tun-gw.ovpn`),
      );
      const profile = readFileSync(`/etc/kobox/vpn-profiles/${USER}/kobox-tun-gw.ovpn`, 'utf8');
      expect(profile).toContain('remote seedbox.example.org 8193');
      expect(profile).toContain('BEGIN CERTIFICATE');
    },
    240_000,
  );

  it(
    'should_bring_a_members_rtorrent_straight_back_after_an_outgoing_connection_used_its_port',
    async () => {
      await expectRtorrentStraightBackAfterItsPortWasOffered(USER);
    },
    120_000,
  );

  it(
    'should_hold_back_the_ports_an_imported_member_kept_from_mysb_wherever_they_lie',
    async () => {
      // v1.0.62 reserved two fixed blocks at the start of the pools, and a
      // member imported from MySB keeps the ports that box gave them
      dumpDir = buildDump({
        users: [
          {
            username: IMPORTED,
            email: `${IMPORTED}@example.org`,
            scgiPort: IMPORTED_SCGI_PORT,
            rtorrentPort: IMPORTED_RTORRENT_PORT,
          },
        ],
      });
      kobox(['migrate-from-mysb', '--dump', dumpDir, '--apply']);
      // the INSTALLED worker provisions them, the reservation first
      await waitFor('the imported rtorrent instance', () => isActive(`rtorrent-${IMPORTED}`));

      const reserved = sh('sysctl', ['-n', RESERVED_PORTS_KEY]).trim().split(',');
      expect(reserved).toContain(`${String(IMPORTED_RTORRENT_PORT)}-${String(IMPORTED_SCGI_PORT)}`);
      expect(readFileSync(MEMBER_PORT_RESERVATION_PATH, 'utf8')).toContain(
        `${String(IMPORTED_RTORRENT_PORT)}-${String(IMPORTED_SCGI_PORT)}`,
      );
      await expectRtorrentStraightBackAfterItsPortWasOffered(IMPORTED);
    },
    240_000,
  );

  it('should_open_the_members_network_share_with_their_portal_password', async () => {
    // the password went to the installed worker sealed with the key install laid
    // down, was opened there and handed to smbpasswd: Samba now holds the member
    await waitFor('samba account', () =>
      sh('pdbedit', ['-L'], { stdio: 'pipe' }).split('\n').some((line) => line.startsWith(`${USER}:`)),
    );
    // and the job queue no longer holds the sealed password it carried
    const db = new Database(env.KOBOX_DB ?? '', { readonly: true });
    const stored = db.prepare("SELECT payload_json FROM jobs WHERE type = 'create-user'").all();
    db.close();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain('sealedPassword');
  });


  it('should_reach_the_members_home_from_their_own_tunnel_address_and_no_other', async () => {
    // the first member of this box holds host 2 in every tunnel
    const uid = sh('id', ['-u', USER]).trim();
    const gid = sh('id', ['-g', USER]).trim();
    const options = `rw,sync,no_subtree_check,all_squash,anonuid=${uid},anongid=${gid}`;
    await waitFor('member export', () =>
      (readFileSync('/etc/exports.d/kobox.exports', 'utf8')).includes(`/home/${USER} 10.0.1.2(${options})`),
    );
    const exportsFile = readFileSync('/etc/exports.d/kobox.exports', 'utf8');
    expect(exportsFile).toContain(`/home/${USER} 10.0.0.2(${options})`);
    expect(exportsFile).not.toMatch(/\/24\(/);

    // each tunnel pins the member to that address, readable by a dropped server
    for (const variant of ['tun-gw', 'tun', 'tap']) {
      const dir = `/etc/openvpn/server/kobox-ccd-${variant}`;
      expect((statSync(dir).mode & 0o777).toString(8), dir).toBe('755');
      expect(readFileSync(`${dir}/${USER}`, 'utf8')).toMatch(/^ifconfig-push 10\.0\.[012]\.2 255\.255\.255\.0$/m);
    }
    expect(readFileSync('/etc/nfs.conf.d/kobox.conf', 'utf8')).toContain('port=32767');
    if (isActive('nfs-server')) {
      // the kernel's own view, where this container can run an NFS server
      expect(sh('exportfs', ['-s'])).toMatch(new RegExp(`/home/${USER}\\s+10\\.0\\.1\\.2\\(`));
    }
  });

  it('should_bring_the_exports_back_to_desired_state_on_demand', async () => {
    // an operator who changed what the exports are made of (a release that
    // renders them differently) brings the box to it without waiting for a
    // member to be created or removed
    const path = '/etc/exports.d/kobox.exports';
    const rendered = readFileSync(path, 'utf8');
    writeFileSync(path, '# drifted by hand\n');

    kobox(['render-nfs-exports']);

    await waitFor('exports rendered again', () => readFileSync(path, 'utf8') === rendered);
  });

  it('should_answer_on_the_address_people_type_and_send_plain_http_there', () => {
    // https://box/ on the standard port reaches the portal like :8189 does
    const standard = sh('curl', ['-sk', '-o', '/dev/null', '-w', '%{http_code} %{redirect_url}', 'https://127.0.0.1/']);
    expect(standard).toMatch(/^303 https:\/\/127\.0\.0\.1\/login$/);
    const plain = sh('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code} %{redirect_url}', 'http://127.0.0.1/']);
    expect(plain).toBe('301 https://127.0.0.1/');
  });

  it('should_let_the_members_own_rtorrent_reach_their_rutorrent_profile_and_nobody_else', async () => {
    // ruTorrent has the member's rTorrent run its external checks (php for the
    // RSS plugin) and leave the answer here: unreachable, the plugin breaks
    const dir = `/var/lib/rutorrent/users/${USER}`;
    await waitFor('profile folder', () => existsSync(dir));
    expect(sh('stat', ['-c', '%a %U:%G', dir]).trim()).toBe(`2770 www-data:${USER}`);
    sh('runuser', ['-u', USER, '--', 'touch', `${dir}/.probe`]);
    expect(() =>
      sh('runuser', ['-u', 'nobody', '--', 'touch', `${dir}/.intruder`], { stdio: 'pipe' }),
    ).toThrow();
    rmSync(`${dir}/.probe`);
  });

  // PHP is told who is signed in to the portal, by nginx alone: a member who
  // also sends someone else's name must still be seen as themselves
  it('should_tell_php_the_member_signed_in_never_a_name_the_client_sends', async () => {
    const jar = join(mkdtempSync(join(tmpdir(), 'kobox-e2e-')), 'cookies');
    sh('curl', ['-sk', '-c', jar, '-o', '/dev/null', '--data-urlencode', `username=${USER}`,
      '--data-urlencode', 'password=s3cretpw', 'https://127.0.0.1:8189/login']);
    const forged = ['-u', 'someoneelse:x', '-H', 'X-Kobox-User: someoneelse',
      '-H', 'Kobox-Portal-User: someoneelse'];

    // ruTorrent: fastcgi_params also fills REMOTE_USER from the client's own
    // Authorization header, before the line that sets the portal's member
    const ruProbe = '/var/www/rutorrent/kobox-whoami.php';
    writeFileSync(
      ruProbe,
      '<?php $u = $_SERVER["REMOTE_USER"] ?? ""; echo $u, " as ", posix_getpwuid(posix_geteuid())["name"];' +
        ' foreach (["/var/www/rutorrent/conf/users/$u/config.php", "/var/www/rutorrent/conf/config.local.php"] as $f)' +
        ' { echo is_readable($f) ? "" : " cannot read $f"; }',
    );
    try {
      // and it runs as that member, in their own pool, not as the web server
      // that every member's group lets in
      expect(sh('curl', ['-sk', '-b', jar, ...forged, 'https://127.0.0.1:8189/ru/kobox-whoami.php'])).toBe(
        // and reads the configs ruTorrent loads: unreadable, it lost its rTorrent
        `${USER} as ${USER}`,
      );
    } finally {
      rmSync(ruProbe);
    }

    // Nextcloud, through the very site KoBox renders, its front controller
    // replaced by a probe (the component is not pinned in this suite)
    const site = renderNextcloudSite();
    mkdirSync('/var/www/nextcloud', { recursive: true });
    writeFileSync('/var/www/nextcloud/index.php', '<?php echo "[", $_SERVER["KOBOX_PORTAL_USER"] ?? "", "]";');
    writeFileSync(site.path, site.content);
    sh('systemctl', ['reload', 'nginx']);
    try {
      // a reload swaps workers asynchronously: wait for the new site to answer
      await waitFor('nextcloud site', () =>
        sh('curl', ['-sk', 'https://127.0.0.1:8189/nextcloud/index.php']).startsWith('['), 15_000);
      const signedIn = sh('curl', ['-sk', '-b', jar, ...forged, 'https://127.0.0.1:8189/nextcloud/index.php']);
      expect(signedIn).toBe(`[${USER}]`);
      const anonymous = sh('curl', ['-sk', ...forged, 'https://127.0.0.1:8189/nextcloud/index.php']);
      expect(anonymous).toBe('[]');
    } finally {
      rmSync(site.path);
      rmSync('/var/www/nextcloud', { recursive: true });
      sh('systemctl', ['reload', 'nginx']);
    }
  });

  it('should_challenge_a_download_client_through_the_real_nginx', () => {
    // this is the door Sonarr and Radarr knock on, before they send a token
    const headers = sh('curl', [
      '-sk', '-o', '/dev/null', '-D', '-', '-X', 'POST',
      'https://127.0.0.1:8189/ru/plugins/httprpc/action.php',
    ]);
    expect(headers).toMatch(/^HTTP\/\S+ 401/m);
    // exactly once: nginx already copies a 401 subrequest's challenge
    expect(headers.match(/^www-authenticate: Basic realm="KoBox"\r?$/gim)).toHaveLength(1);
  });

  it('should_have_installed_what_carries_a_download_to_a_members_own_machine', () => {
    // rsync and sshpass are not decoration: without them the transfer adapter
    // fails at spawn, and the member is told the test could not run. They come
    // with the rtorrent component, and only a real install proves it.
    for (const binary of ['rsync', 'sshpass']) {
      expect(() => sh('dpkg', ['-s', binary], { stdio: 'pipe' }), binary).not.toThrow();
    }
  });

  it('should_let_the_unprivileged_portal_read_every_catalogued_config_it_wrote', () => {
    // The config screen reads these files directly as kobox-portal — no job, no
    // root. That only holds if every catalogued file is world-readable, which
    // is a property of the INSTALLER's chmod, not of the reader. A file that
    // installs 0640 would show as "not on this box" and quietly lie.
    for (const document of ConfigDocument.all()) {
      if (!existsSync(document.path)) {
        continue; // component not installed in this suite: an honest skip
      }
      expect(() =>
        sh('runuser', ['-u', 'kobox-portal', '--', 'cat', document.path], { stdio: 'pipe' }),
        document.path,
      ).not.toThrow();
    }
  });

  it('should_keep_the_secret_bearing_files_out_of_reach_of_that_same_portal', () => {
    // the other half of the argument: the files deliberately absent from the
    // catalog are also unreadable to the process that renders it
    for (const secret of ['/etc/kobox/worker.env', '/etc/kobox/debrid-key.pem']) {
      if (!existsSync(secret)) {
        continue;
      }
      expect(
        () => sh('runuser', ['-u', 'kobox-portal', '--', 'cat', secret], { stdio: 'pipe' }),
        secret,
      ).toThrow();
    }
  });

  it('should_restore_the_firewall_at_boot_via_the_oneshot_unit', async () => {
    sh('iptables', ['-F', 'INPUT']);
    expect(sh('iptables-save', [])).not.toContain('--dport 22');

    sh('systemctl', ['restart', 'kobox-firewall']);

    const restored = sh('iptables-save', []);
    expect(restored).toContain(':kobox-meter-out');
    expect(restored).toContain(`kobox-u-${USER}`);

    // the masquerade lives in the SHARED nat table (never restored
    // wholesale): the worker service reconverges it on startup — the other
    // half of boot survival
    const masqueradeArgs = [
      '-t', 'nat', '-C', 'POSTROUTING',
      '-s', '10.0.0.0/24', '!', '-d', '10.0.0.0/24', '-j', 'MASQUERADE',
    ];
    sh('iptables', ['-t', 'nat', '-D', 'POSTROUTING',
      '-s', '10.0.0.0/24', '!', '-d', '10.0.0.0/24', '-j', 'MASQUERADE']);
    sh('systemctl', ['restart', 'kobox-worker']);
    await waitFor('masquerade reconvergence', () => {
      try {
        sh('iptables', masqueradeArgs, { stdio: 'pipe' });
        return true;
      } catch {
        return false;
      }
    }, 60_000);
  });

  it(
    'should_be_idempotent_on_re_run',
    async () => {
      const { stdout } = await execFileAsync('node', [CLI, 'install', '--allow-non-ext4'], {
        env,
        timeout: INSTALL_TIMEOUT_MS,
      });
      const report = JSON.parse(stdout.slice(stdout.indexOf('{'))) as {
        installed: string[];
        alreadyInstalled: string[];
      };
      expect(report.installed).toEqual([]);
      // the whole catalog converged: every component is either already
      // installed or honestly skipped (dnscrypt, apt-sources, and ipset on
      // kernels without ip_set)
      const status = JSON.parse(kobox(['install-status'])) as { state: string }[];
      const skipped = status.filter((row) => row.state === 'skipped').length;
      expect(report.alreadyInstalled.length + skipped).toBe(status.length);
      expect(report.alreadyInstalled.length).toBeGreaterThanOrEqual(12);
    },
    INSTALL_TIMEOUT_MS,
  );

  // the drop-in only counts once systemd has read it: asked of systemd itself
  it('should_have_debian_install_its_updates_at_04_30_without_restarting', () => {
    const calendar = sh('systemctl', ['show', 'apt-daily-upgrade.timer', '-p', 'TimersCalendar', '--value']);
    expect(calendar).toContain('*-*-* 04:30:00');
    expect(calendar).not.toContain('06:00');
    const config = sh('apt-config', ['dump', 'Unattended-Upgrade']);
    expect(config).toContain('Unattended-Upgrade::Automatic-Reboot "false";');
    expect(config).toContain('origin=Debian,codename=${distro_codename}-updates');
  });

  // 2026-12-22, production: Nextcloud 35.0.4 extracted over 35.0.2 kept a
  // migration the new release had dropped, and stopped on it
  it(
    'should_install_a_new_release_as_a_fresh_tree_keeping_the_members_settings',
    async () => {
      const membersSettings = readdirSync('/var/www/rutorrent/conf/users').sort();
      expect(existsSync('/var/www/rutorrent/conf/.keep')).toBe(true);

      await execFileAsync('node', [CLI, 'install', '--allow-non-ext4'], {
        env: {
          ...env,
          KOBOX_PINS_FILE: ruTorrentPins('rutorrent-next.tar.gz', nextArtifactSha),
        },
        timeout: INSTALL_TIMEOUT_MS,
      });

      expect(readFileSync('/var/www/rutorrent/index.html', 'utf8')).toContain('next release');
      expect(existsSync('/var/www/rutorrent/conf/.keep')).toBe(false);
      expect(readdirSync('/var/www/rutorrent/conf/users').sort()).toEqual(membersSettings);
      // the files the installer renders inside the tree are there again
      expect(existsSync('/var/www/rutorrent/conf/config.local.php')).toBe(true);
      // and nginx still serves it: the fresh tree is not shut to the web server.
      // The install has just restarted the portal, which nginx asks before
      // serving ruTorrent: until it listens again nginx answers 500.
      const page = (): string =>
        sh('curl', ['-ks', '-o', '/dev/null', '-w', '%{http_code}', 'https://127.0.0.1:8189/ru/']).trim();
      await waitFor('the portal answers nginx again', () => page() !== '500', 30_000);
      expect(page()).toBe('401');
      expect(existsSync('/var/www/rutorrent.previous/conf/.keep')).toBe(true);
    },
    INSTALL_TIMEOUT_MS,
  );

  it('should_install_the_command_its_own_cron_entries_call', () => {
    // Every scheduled job on a real box invoked /usr/local/bin/kobox and
    // nothing created it, so all of them silently did nothing: no mail flush,
    // no blocklist update, no backup, no certificate renewal.
    //
    // The assertion is about the command the cron file NAMES, not about a
    // fixed path: this suite points KOBOX_BIN at a command of its own, and an
    // assertion on the default path would only be testing that override. What
    // production lacked was an entry pointing at something that exists.
    const command = readFileSync('/etc/cron.d/kobox', 'utf8')
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('#') && !/^[A-Z]+=/.test(line))
      // the kobox command comes right after the wrapper that sends its output
      // to the journal (it may itself be several words, `node main.js`)
      .map((line) => {
        const words = line.split(' ');
        return words[words.indexOf('--stderr-priority=warning') + 1];
      })
      .find((c) => c !== undefined);

    expect(command).toBeDefined();
    expect(existsSync(command ?? '')).toBe(true);
    expect(sh(command ?? '', ['--help']).length).toBeGreaterThan(0);
  }, 30_000);

  it('should_warn_in_the_speedtest_help_that_it_saturates_the_link', () => {
    expect(kobox(['run-speedtest', '--help'])).toContain(
      'measure what the link can carry (saturates it: an admin action, never scheduled)',
    );
  });

  it('should_uninstall_reversibly_without_touching_user_data', () => {
    const output = kobox(['uninstall', '--yes']);
    expect(output).toContain('kobox-core');

    expect(existsSync('/etc/systemd/system/kobox-worker.service')).toBe(false);
    expect(existsSync('/etc/systemd/system/kobox-firewall.service')).toBe(false);
    expect(existsSync(MEMBER_PORT_RESERVATION_PATH)).toBe(false);
    expect(isActive('kobox-worker')).toBe(false);
    // the anti-CleanAll contract: the user, their home and the DB survive
    expect(userExists()).toBe(true);
    expect(existsSync(`/home/${USER}`)).toBe(true);
    expect(existsSync(env.KOBOX_DB ?? '')).toBe(true);
    sh('sshd', ['-t']); // stock sshd config still valid after drop-in removal

    const status = JSON.parse(kobox(['install-status'])) as { name: string; state: string }[];
    // nanomon is unpinned in this suite (its pins file names ruTorrent only) so it honestly
    // skips; its real install/uninstall is component-tested and its runtime is
    // covered by nanomon.e2e.
    const skippedOnDebian12 = [
      'dnscrypt',
      'apt-sources',
      'ipset',
      'letsencrypt',
      'nanomon',
      'speedtest',
      // unpinned here like nanomon: no "nextcloud" in this suite's pins file,
      // so it skips honestly and never reaches to_install
      'nextcloud',
    ];
    for (const row of status) {
      if (!skippedOnDebian12.includes(row.name)) {
        expect(row.state, row.name).toBe('to_install');
      }
    }
  }, 60_000); // two full-stack CLI spawns (uninstall + install-status): the 5s default is too tight
});
