import { spawn, type SpawnOptionsWithoutStdio } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ALLOW_REMOTE_ENV,
  DEFAULT_BASE_URL,
  mapWatchtowerScanToIngestBody,
  sourceLabelFromScanner,
  validateBaseUrl,
} from '../../../scripts/watchtower-scan-ingest/lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..', '..', '..');
const script = path.join(repoRoot, 'scripts', 'watchtower-scan-ingest', 'ingest.mjs');
const fixture = path.join(repoRoot, 'scripts', 'watchtower-scan-ingest', 'fixtures', 'watchtower-scan.sample.json');

const INGEST_KEY = 'placeholder-probe-ingest-key';

function run(args: string[], env: Record<string, string>, stdin?: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const options: SpawnOptionsWithoutStdio = {
      cwd: repoRoot,
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', ...env },
    };
    const child = spawn(process.execPath, [script, ...args], options);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d));
    child.stderr.on('data', (d: Buffer) => (stderr += d));
    if (stdin !== undefined) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
    child.on('close', (code: number | null) => resolve({ code, stdout, stderr }));
  });
}

describe('watchtower-scan-ingest mapping', () => {
  const sample = JSON.parse(fs.readFileSync(fixture, 'utf8')) as {
    version: number;
    findings: Array<Record<string, unknown>>;
    counts: Record<string, number>;
  };

  it('drops snippets and maps the fixture to a metadata-only ingest body', () => {
    const mapped = mapWatchtowerScanToIngestBody(sample, {
      source: 'notes.md',
      failOn: 'high',
      exitCode: 1,
      scannedAt: '2026-12-30T15:00:00.000Z',
    });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.body.probe_type).toBe('watchtower_scan');
    const summary = mapped.body.summary as Record<string, unknown>;
    expect(summary.source).toBe('notes.md');
    expect(summary.exit_code).toBe(1);
    expect(summary.counts_by_severity).toEqual({ total: 3, high: 2, medium: 1, low: 0 });
    expect(summary.counts_by_analyzer).toEqual({ leak: 2, injection: 1 });
    const findings = summary.findings as Array<Record<string, unknown>>;
    expect(findings).toHaveLength(3);
    expect(findings.every((f) => !('redacted_snippet' in f) && !('source' in f) && !('snippet' in f))).toBe(true);
    expect(JSON.stringify(mapped.body)).not.toContain('Bearer');
    expect(JSON.stringify(mapped.body)).not.toContain('redacted_snippet');
  });

  it('caps stored findings at 50 while keeping full counts', () => {
    const findings = Array.from({ length: 55 }, (_, i) => ({
      analyzer: 'leak',
      rule_id: `rule_${i}`,
      severity: 'low',
      redacted_snippet: '***',
      source: 'bulk.md',
    }));
    const mapped = mapWatchtowerScanToIngestBody(
      { version: 1, findings, counts: { total: 55, high: 0, medium: 0, low: 55 } },
      { source: 'bulk.md', failOn: 'high', scannedAt: '2026-12-30T15:00:00.000Z' }
    );
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    const summary = mapped.body.summary as { findings: unknown[]; counts_by_severity: { total: number } };
    expect(summary.findings).toHaveLength(50);
    expect(summary.counts_by_severity.total).toBe(55);
  });

  it('reduces absolute scanner paths to a basename label', () => {
    expect(sourceLabelFromScanner('/tmp/secret-scan/notes.md')).toBe('notes.md');
    expect(sourceLabelFromScanner('<stdin>')).toBe('stdin');
    expect(sourceLabelFromScanner('repo:opengrimoire')).toBe('repo:opengrimoire');
  });

  it('fixture is synthetic and contains no live secrets', () => {
    const raw = fs.readFileSync(fixture, 'utf8');
    expect(raw).toContain('Bearer ***');
    expect(raw).not.toMatch(/Bearer [A-Za-z0-9._-]{8,}/);
    expect(sample.findings.every((f) => typeof f.redacted_snippet === 'string')).toBe(true);
  });
});

describe('validateBaseUrl loopback guard', () => {
  it('defaults to http://127.0.0.1:3001', () => {
    expect(DEFAULT_BASE_URL).toBe('http://127.0.0.1:3001');
    expect(validateBaseUrl(undefined, {})).toMatchObject({ ok: true, origin: 'http://127.0.0.1:3001' });
  });

  it.each(['http://127.0.0.1:3001', 'http://localhost:3001', 'http://[::1]:3001'])('accepts loopback %s', (url) => {
    expect(validateBaseUrl(url, {}).ok).toBe(true);
  });

  it.each(['http://example.invalid:3001', 'http://192.0.2.10:3001', 'http://0.0.0.0:3001'])(
    'refuses remote URL %s by default',
    (url) => {
      expect(validateBaseUrl(url, {})).toEqual({ ok: false, reason: 'remote_host_refused' });
    }
  );

  it('allows a remote host only when WATCHTOWER_SCAN_INGEST_ALLOW_REMOTE=1', () => {
    const url = 'https://og.example:3001';
    expect(validateBaseUrl(url, { [ALLOW_REMOTE_ENV]: 'true' })).toEqual({
      ok: false,
      reason: 'remote_host_refused',
    });
    expect(validateBaseUrl(url, { [ALLOW_REMOTE_ENV]: '1' })).toMatchObject({ ok: true });
  });

  it.each(['http://user:pass@127.0.0.1:3001', 'http://user@localhost:3001'])(
    'always refuses credentialed URL %s',
    (url) => {
      expect(validateBaseUrl(url, {})).toEqual({ ok: false, reason: 'credentials_in_url' });
      expect(validateBaseUrl(url, { [ALLOW_REMOTE_ENV]: '1' })).toEqual({
        ok: false,
        reason: 'credentials_in_url',
      });
    }
  );
});

describe('scripts/watchtower-scan-ingest/ingest.mjs', () => {
  let server: http.Server;
  let base: string;
  let captured: { url: string; key: string | undefined; body: Record<string, unknown> }[];

  beforeEach(async () => {
    captured = [];
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        captured.push({
          url: req.url ?? '',
          key: req.headers['x-operator-probe-ingest-key'] as string,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        res.setHeader('content-type', 'application/json');
        res.statusCode = 201;
        res.end(JSON.stringify({ id: 'run-1', expires_at: '2026-12-31T00:00:00.000Z' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('POSTs the mapped body with the ingest header and never prints the secret', async () => {
    const result = await run(
      ['--file', fixture, '--source', 'notes.md', '--fail-on', 'high', '--exit-code', '1', '--scanned-at', '2026-12-30T15:00:00.000Z'],
      { OPENGRIMOIRE_BASE_URL: base, OPERATOR_PROBE_INGEST_SECRET: INGEST_KEY }
    );
    expect(result.code).toBe(0);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe('/api/operator-probes/ingest');
    expect(captured[0]?.key).toBe(INGEST_KEY);
    expect(captured[0]?.body.probe_type).toBe('watchtower_scan');
    expect(JSON.stringify(captured[0]?.body)).not.toContain('redacted_snippet');
    expect(result.stdout + result.stderr).not.toContain(INGEST_KEY);
  });

  it('reads scan JSON from stdin', async () => {
    const stdin = fs.readFileSync(fixture, 'utf8');
    const result = await run(['--source', 'notes.md', '--scanned-at', '2026-12-30T15:00:00.000Z'], {
      OPENGRIMOIRE_BASE_URL: base,
      OPERATOR_PROBE_INGEST_SECRET: INGEST_KEY,
    }, stdin);
    expect(result.code).toBe(0);
    expect(captured).toHaveLength(1);
  });

  it('dry-run prints the mapped body and sends nothing', async () => {
    const result = await run(['--file', fixture, '--source', 'notes.md', '--dry-run', '--scanned-at', '2026-12-30T15:00:00.000Z'], {
      OPENGRIMOIRE_BASE_URL: base,
    });
    expect(result.code).toBe(0);
    const body = JSON.parse(result.stdout) as { probe_type: string; summary: { source: string } };
    expect(body.probe_type).toBe('watchtower_scan');
    expect(body.summary.source).toBe('notes.md');
    expect(result.stdout).not.toContain('redacted_snippet');
    expect(captured).toHaveLength(0);
  });

  it.each(['http://192.0.2.10:3001', 'http://example.test', 'http://user:pw@127.0.0.1:3001'])(
    'refuses non-loopback or credentialed base URL %s without sending',
    async (url) => {
      const result = await run(['--file', fixture, '--source', 'notes.md'], {
        OPENGRIMOIRE_BASE_URL: url,
        OPERATOR_PROBE_INGEST_SECRET: INGEST_KEY,
      });
      expect(result.code).toBe(2);
      expect(captured).toHaveLength(0);
      expect(result.stdout + result.stderr).not.toContain(INGEST_KEY);
    }
  );
});
