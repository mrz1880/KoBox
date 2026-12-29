import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderBindOptions } from '../../src/domain/installation/rendering.js';
import { Cidr } from '../../src/domain/security/Cidr.js';

// A VPN client is told to resolve through the tunnel's address: a real named,
// with the options the installer lays down. The box and its client each have a
// network of their own, away from the tunnels and firewall other suites set up.
const onDebianAsRoot = process.platform === 'linux' && process.getuid?.() === 0;
const TUNNEL = Cidr.parse('10.0.0.0/24');
const CLIENT = '10.0.0.2';
const STRANGER = '198.51.100.2';
const BOX_NET = 'kbx-dns-box';
const CLIENT_NET = 'kbx-dns-client';
const ANSWER = '192.0.2.53';

let dir: string;
let named: ChildProcess | undefined;

const sh = (command: string, args: readonly string[]) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe' });
const ask = (from: string) =>
  spawnSync(
    'ip',
    ['netns', 'exec', CLIENT_NET, 'dig', '-b', from, '+time=1', '+tries=1', `@${TUNNEL.gatewayAddress}`, 'box.test', 'A'],
    { encoding: 'utf8' },
  ).stdout;

async function answerOnceUp(from: string): Promise<string> {
  let answer = ask(from);
  for (let attempt = 0; attempt < 20 && !answer.includes('status:'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    answer = ask(from);
  }
  return answer;
}

describe.skipIf(!onDebianAsRoot)('E2E: the resolver a VPN client is told to use', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'kobox-vpn-dns-'));
    sh('sh', ['-c', 'apt-get update -qq && apt-get install -y -qq bind9 bind9-dnsutils']);
    for (const net of [BOX_NET, CLIENT_NET]) {
      sh('ip', ['netns', 'add', net]);
      sh('ip', ['-n', net, 'link', 'set', 'lo', 'up']);
    }
    writeFileSync(
      join(dir, 'box.test.zone'),
      `$TTL 60\n@ IN SOA box.test. root.box.test. 1 60 60 60 60\n@ IN NS box.test.\n@ IN A ${ANSWER}\n`,
    );
    writeFileSync(
      join(dir, 'named.conf'),
      [
        renderBindOptions({ dnscryptForwarder: true, vpnSubnets: [TUNNEL] }).content,
        `zone "box.test" { type master; file "${join(dir, 'box.test.zone')}"; };`,
      ].join('\n'),
    );
    // as at boot: the resolver is up before the tunnel is
    named = spawn('ip', ['netns', 'exec', BOX_NET, 'named', '-g', '-c', join(dir, 'named.conf')], {
      stdio: 'ignore',
    });
    sh('sleep', ['2']);
    sh('ip', ['-n', BOX_NET, 'link', 'add', 'tun0', 'type', 'veth', 'peer', 'name', 'tun0', 'netns', CLIENT_NET]);
    sh('ip', ['-n', BOX_NET, 'addr', 'add', `${TUNNEL.gatewayAddress}/24`, 'dev', 'tun0']);
    sh('ip', ['-n', BOX_NET, 'link', 'set', 'tun0', 'up']);
    sh('ip', ['-n', BOX_NET, 'route', 'add', `${STRANGER}/32`, 'dev', 'tun0']);
    for (const address of [`${CLIENT}/24`, `${STRANGER}/32`]) {
      sh('ip', ['-n', CLIENT_NET, 'addr', 'add', address, 'dev', 'tun0']);
    }
    sh('ip', ['-n', CLIENT_NET, 'link', 'set', 'tun0', 'up']);
  }, 180_000);

  afterAll(() => {
    named?.kill();
    for (const net of [BOX_NET, CLIENT_NET]) {
      spawnSync('ip', ['netns', 'del', net]);
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('should_answer_a_client_of_a_tunnel_that_came_up_after_it', async () => {
    expect(await answerOnceUp(CLIENT)).toContain(ANSWER);
  });

  it('should_refuse_anybody_else', async () => {
    const answer = await answerOnceUp(STRANGER);

    expect(answer).toContain('status: REFUSED');
    expect(answer).not.toContain(ANSWER);
  });
});
