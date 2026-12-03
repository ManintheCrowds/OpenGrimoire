import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOW_NONLOOPBACK_ENV,
  DEFAULT_BIND_HOST,
  extractHostArg,
  isLoopbackHost,
  resolveBindHost,
} from '../../../scripts/lib/bind-host.mjs';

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

  it('binds 0.0.0.0 with the opt-in and logs a warning', () => {
    const r = run({ OPENGRIMOIRE_HOST: '0.0.0.0', [ALLOW_NONLOOPBACK_ENV]: '1' });
    expect(r.stdout).toContain('BOUND 0.0.0.0');
    expect(r.stderr).toMatch(/WARNING: listening on non-loopback address "0\.0\.0\.0"/);
  });
});
