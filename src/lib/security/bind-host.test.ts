import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import net from 'node:net';
import {
  ALLOW_NONLOOPBACK_ENV,
  DEFAULT_BIND_HOST,
  extractHostArg,
  findLeftoverHostArg,
  isLoopbackHost,
  resolveBindHost,
} from '../../../scripts/lib/bind-host.mjs';
import {
  checkBoundAddresses,
  listListeningAddresses,
  parseProcNetTcp,
} from '../../../scripts/lib/bound-address.mjs';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const serve = path.join(repoRoot, 'scripts', 'serve.mjs');

describe('bind host policy', () => {
  it('defaults to loopback', () => {
    expect(DEFAULT_BIND_HOST).toBe('127.0.0.1');
    expect(resolveBindHost({ env: {} })).toEqual({ ok: true, host: '127.0.0.1' });
  });

  it('ignores the generic HOSTNAME variable (shells and containers set it to the machine name)', () => {
    expect(resolveBindHost({ env: { HOSTNAME: '0.0.0.0' } })).toEqual({ ok: true, host: '127.0.0.1' });
  });

  it.each(['0.0.0.0', '::', '192.0.2.10', 'example.invalid', '127.0.0.256', '127.1'])(
    'refuses %s without the opt-in',
    (host) => {
      const r = resolveBindHost({ requestedHost: host, env: {} });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain(ALLOW_NONLOOPBACK_ENV);
    },
  );

  it('refuses a non-loopback OPENGRIMOIRE_HOST without the opt-in, and for a falsy opt-in value', () => {
    expect(resolveBindHost({ env: { OPENGRIMOIRE_HOST: '0.0.0.0' } }).ok).toBe(false);
    expect(
      resolveBindHost({ env: { OPENGRIMOIRE_HOST: '0.0.0.0', [ALLOW_NONLOOPBACK_ENV]: '0' } }).ok,
    ).toBe(false);
  });

  it('allows a non-loopback bind with the opt-in and warns', () => {
    const r = resolveBindHost({ requestedHost: '0.0.0.0', env: { [ALLOW_NONLOOPBACK_ENV]: '1' } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.host).toBe('0.0.0.0');
      expect(r.warning).toMatch(/WARNING: listening on non-loopback/);
    }
  });

  it('never warns for loopback hosts', () => {
    for (const host of ['127.0.0.1', '127.9.9.9', 'localhost', '::1', '[::1]']) {
      expect(isLoopbackHost(host)).toBe(true);
      const r = resolveBindHost({ requestedHost: host, env: { [ALLOW_NONLOOPBACK_ENV]: '1' } });
      expect(r.ok && r.warning).toBeFalsy();
    }
  });

  it('extracts -H / --hostname from CLI args', () => {
    expect(extractHostArg(['-p', '3001', '-H', '0.0.0.0'])).toEqual({
      requestedHost: '0.0.0.0',
      rest: ['-p', '3001'],
    });
    expect(extractHostArg(['--hostname=10.0.0.1', '-p', '1']).requestedHost).toBe('10.0.0.1');
  });

  it.each([
    [['-H0.0.0.0'], '0.0.0.0'],
    [['-H', '0.0.0.0'], '0.0.0.0'],
    [['--hostname', '0.0.0.0'], '0.0.0.0'],
    [['--hostname=0.0.0.0'], '0.0.0.0'],
    [['-H=0.0.0.0'], '0.0.0.0'],
    [['-H::'], '::'],
    [['-p', '3001', '-H192.168.1.5'], '192.168.1.5'],
  ])('parses %j as host %s and refuses it without the opt-in', (args, host) => {
    const r = extractHostArg(args);
    expect(r.error).toBeUndefined();
    expect(r.requestedHost).toBe(host);
    expect(findLeftoverHostArg(r.rest)).toBeNull();
    expect(resolveBindHost({ requestedHost: r.requestedHost, env: {} }).ok).toBe(false);
  });

  it.each([
    [['--hostname0.0.0.0']],
    [['--host=0.0.0.0']],
    [['--host', '0.0.0.0']],
    [['-H']],
    [['-H', '-p', '3001']],
    [['--hostname']],
    [['-H', '127.0.0.1', '-H0.0.0.0']],
    [['-H=']],
  ])('fails closed on %j', (args) => {
    expect(extractHostArg(args).error).toEqual(expect.any(String));
  });

  it('flags any leftover host-looking argument', () => {
    expect(findLeftoverHostArg(['-p', '3001'])).toBeNull();
    expect(findLeftoverHostArg(['-p', '3001', '-Hx'])).toBe('-Hx');
    expect(findLeftoverHostArg(['--hostnamex'])).toBe('--hostnamex');
  });

  it('wires dev and start through the launcher in package.json', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    expect(pkg.scripts.dev).toContain('scripts/serve.mjs dev');
    expect(pkg.scripts.start).toContain('scripts/serve.mjs start');
  });
});

describe('scripts/serve.mjs standalone launch (real sockets, loopback only)', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'og-bind-'));
    // Stand-in for .next/standalone/server.js: listens where HOSTNAME says, reports, exits.
    writeFileSync(
      path.join(dir, 'server.js'),
      `const s = require('net').createServer().listen(0, process.env.HOSTNAME, () => {
         console.log('BOUND ' + s.address().address); s.close(); });`,
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [serve, 'standalone'], {
      cwd: dir,
      encoding: 'utf8',
      env: Object.assign({} as NodeJS.ProcessEnv, { PATH: process.env.PATH ?? '' }, env),
    });

  it('binds 127.0.0.1 by default, even when HOSTNAME is set to 0.0.0.0', () => {
    const r = run({ HOSTNAME: '0.0.0.0' });
    expect(r.stdout).toContain('BOUND 127.0.0.1');
    expect(r.stderr).not.toContain('WARNING');
  });

  it('refuses a non-loopback host without the opt-in and never starts the server', () => {
    const r = run({ OPENGRIMOIRE_HOST: '0.0.0.0' });
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain('BOUND');
    expect(r.stderr).toContain(ALLOW_NONLOOPBACK_ENV);
  });

  it.each([
    [['-H0.0.0.0']],
    [['-H', '0.0.0.0']],
    [['--hostname', '0.0.0.0']],
    [['--hostname=0.0.0.0']],
    [['-H::']],
    [['-H', '192.168.1.5']],
    [['--host=0.0.0.0']],
    [['--hostname0.0.0.0']],
  ])('serve.mjs standalone %j exits 1 without the opt-in and never starts the server', (args) => {
    const r = spawnSync(process.execPath, [serve, 'standalone', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: Object.assign({} as NodeJS.ProcessEnv, { PATH: process.env.PATH ?? '' }),
    });
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain('BOUND');
  });

  it('serve.mjs standalone -H0.0.0.0 with the opt-in binds and warns', () => {
    const r = spawnSync(process.execPath, [serve, 'standalone', '-H0.0.0.0'], {
      cwd: dir,
      encoding: 'utf8',
      env: Object.assign({} as NodeJS.ProcessEnv, { PATH: process.env.PATH ?? '', [ALLOW_NONLOOPBACK_ENV]: '1' }),
    });
    expect(r.stdout).toContain('BOUND 0.0.0.0');
    expect(r.stderr).toMatch(/WARNING: listening on non-loopback/);
  });

  it('binds 0.0.0.0 with the opt-in and logs a warning', () => {
    const r = run({ OPENGRIMOIRE_HOST: '0.0.0.0', [ALLOW_NONLOOPBACK_ENV]: '1' });
    expect(r.stdout).toContain('BOUND 0.0.0.0');
    expect(r.stderr).toMatch(/WARNING: listening on non-loopback address "0\.0\.0\.0"/);
  });
});

describe('post-listen bound-address check', () => {
  it('decodes /proc/net/tcp and tcp6 LISTEN rows', () => {
    const tcp = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:0BB9 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1',
      '   1: 00000000:0BBA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1',
      '   2: 0100007F:0BBB 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 333 1',
    ].join('\n');
    expect(parseProcNetTcp(tcp, 4)).toEqual([
      { address: '127.0.0.1', port: 3001, inode: '111' },
      { address: '0.0.0.0', port: 3002, inode: '222' },
    ]);
    const tcp6 = [
      '  sl  local_address                         remote_address                        st',
      '   0: 00000000000000000000000001000000:0BB9 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 444 1',
      '   1: 00000000000000000000000000000000:0BBA 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 555 1',
      '   2: 0000000000000000FFFF00000100007F:0BBB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 666 1',
    ].join('\n');
    expect(parseProcNetTcp(tcp6, 6).map((r) => r.address)).toEqual(['::1', '::', '127.0.0.1']);
  });

  it('refuses non-loopback listeners unless the opt-in is set', () => {
    expect(checkBoundAddresses([{ address: '127.0.0.1', port: 1 }, { address: '::1', port: 1 }], {}).ok).toBe(true);
    for (const address of ['0.0.0.0', '::', '192.0.2.10']) {
      const r = checkBoundAddresses([{ address, port: 1 }], {});
      expect(r.ok).toBe(false);
    }
    expect(checkBoundAddresses([{ address: '0.0.0.0', port: 1 }], { [ALLOW_NONLOOPBACK_ENV]: '1' }).ok).toBe(true);
  });

  it.runIf(process.platform === 'linux')('reads the real address of a loopback listener in this process', async () => {
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    try {
      const listeners = listListeningAddresses(process.pid) ?? [];
      expect(listeners).toContainEqual({ address: '127.0.0.1', port });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it.runIf(process.platform === 'linux')(
    'serve.mjs exits 1 when the server binds non-loopback behind its back (no opt-in)',
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'og-bound-'));
      try {
        // Stand-in that ignores HOSTNAME and binds every interface, then stays up for 5 s.
        writeFileSync(
          path.join(dir, 'server.js'),
          `const s = require('net').createServer().listen(0, '0.0.0.0', () => console.log('BOUND'));
           setTimeout(() => { s.close(); console.log('STAYED UP'); }, 5000);`,
        );
        const r = spawnSync(process.execPath, [serve, 'standalone'], {
          cwd: dir,
          encoding: 'utf8',
          timeout: 15000,
          env: Object.assign({} as NodeJS.ProcessEnv, { PATH: process.env.PATH ?? '' }),
        });
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/listening on non-loopback address "0\.0\.0\.0"/);
        expect(r.stdout).not.toContain('STAYED UP');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
