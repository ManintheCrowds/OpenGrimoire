import { spawn, type SpawnOptionsWithoutStdio } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..', '..', '..');
const script = path.join(repoRoot, 'scripts', 'team-collector.mjs');
const example = path.join(repoRoot, 'docs', 'examples', 'team-status.example.json');
const handoffsExample = path.join(repoRoot, 'docs', 'examples', 'team-handoffs.example.json');

// Placeholder values only.
const WRITE_KEY = 'placeholder-alignment-key';

type Captured = { url: string; key: string | undefined; body: Record<string, unknown> };

function run(args: string[], env: Record<string, string>) {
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
    child.on('close', (code: number | null) => resolve({ code, stdout, stderr }));
  });
}

describe('scripts/team-collector.mjs', () => {
  let server: http.Server;
  let base: string;
  let captured: Captured[];
  let tempDir: string;

  beforeEach(async () => {
    captured = [];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-collector-'));
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        const body = JSON.parse(raw);
        captured.push({ url: req.url ?? '', key: req.headers['x-alignment-context-key'] as string, body });
        res.setHeader('content-type', 'application/json');
        if (body.agent_id === 'agent-gamma' || body.kind === 'report') {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'contains_email', field: 'task' }));
        } else {
          res.statusCode = 201;
          res.end(JSON.stringify({ schema_version: 1, record: {} }));
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('posts each entry of the example file to the status route with the key header', async () => {
    const result = await run(['--input', example], {
      OPENGRIMOIRE_BASE_URL: base,
      ALIGNMENT_CONTEXT_API_SECRET: WRITE_KEY,
    });
    expect(captured.map((c) => c.url)).toEqual(Array(3).fill('/api/team/v1/status'));
    expect(captured.every((c) => c.key === WRITE_KEY)).toBe(true);
    expect(captured.map((c) => c.body.agent_id)).toEqual(['agent-alpha', 'agent-beta', 'agent-gamma']);
    expect(captured.every((c) => !('source' in c.body))).toBe(true);
    expect(result.stdout).toContain('agent-alpha -> 201');
    expect(result.stdout).toContain('agent-gamma -> 400 contains_email (task)');
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(WRITE_KEY);
  });

  it('example input holds placeholder agents only', () => {
    const input = JSON.parse(fs.readFileSync(example, 'utf8'));
    expect(input.schema_version).toBe(1);
    for (const agent of input.agents) {
      expect(agent.agent_id).toMatch(/^agent-(alpha|beta|gamma)$/);
      expect(agent.name).toBe(agent.agent_id);
    }
  });

  it.each(['http://192.0.2.10:3001', 'http://example.test', 'file:///tmp/x', 'http://user:pw@127.0.0.1:3001'])(
    'refuses non-loopback base URL %s without sending',
    async (url) => {
      const result = await run(['--input', example], {
        OPENGRIMOIRE_BASE_URL: url,
        ALIGNMENT_CONTEXT_API_SECRET: WRITE_KEY,
      });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('loopback');
    },
  );

  it('refuses to run without the write key', async () => {
    const result = await run(['--input', example], { OPENGRIMOIRE_BASE_URL: base });
    expect(result.code).toBe(2);
    expect(captured).toHaveLength(0);
  });

  it('dry run validates the file and sends nothing', async () => {
    const result = await run(['--input', example, '--dry-run'], { OPENGRIMOIRE_BASE_URL: base });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('dry run OK (3 record(s)');
    expect(captured).toHaveLength(0);
  });

  it('rejects an input file with the wrong schema_version', async () => {
    const file = path.join(tempDir, 'bad.json');
    fs.writeFileSync(file, JSON.stringify({ schema_version: 2, agents: [] }));
    const result = await run(['--input', file], { OPENGRIMOIRE_BASE_URL: base, ALIGNMENT_CONTEXT_API_SECRET: WRITE_KEY });
    expect(result.code).toBe(2);
    expect(captured).toHaveLength(0);
  });

  it('posts each handoff of the handoffs example to the handoffs route with the key header', async () => {
    const result = await run(['--input', handoffsExample], {
      OPENGRIMOIRE_BASE_URL: base,
      ALIGNMENT_CONTEXT_API_SECRET: WRITE_KEY,
    });
    expect(captured.map((c) => c.url)).toEqual(Array(3).fill('/api/team/v1/handoffs'));
    expect(captured.every((c) => c.key === WRITE_KEY)).toBe(true);
    expect(captured.map((c) => `${c.body.from_agent_id}->${c.body.to_agent_id}`)).toEqual([
      'agent-alpha->agent-beta',
      'agent-beta->agent-gamma',
      'agent-gamma->agent-alpha',
    ]);
    expect(captured.every((c) => !('source' in c.body))).toBe(true);
    expect(result.stdout).toContain('handoff agent-alpha->agent-beta -> 201');
    expect(result.stdout).toContain('handoff agent-gamma->agent-alpha -> 400 contains_email (task)');
    expect(result.stdout).toContain('2 accepted, 1 rejected');
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(WRITE_KEY);
  });

  it('posts agents first, then handoffs, when the file has both', async () => {
    const file = path.join(tempDir, 'both.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        schema_version: 1,
        agents: [{ agent_id: 'agent-alpha', name: 'agent-alpha' }],
        handoffs: [{ from_agent_id: 'agent-alpha', to_agent_id: 'agent-beta', kind: 'brief', at: '2026-12-03T00:00:00Z' }],
      }),
    );
    const result = await run(['--input', file], { OPENGRIMOIRE_BASE_URL: base, ALIGNMENT_CONTEXT_API_SECRET: WRITE_KEY });
    expect(captured.map((c) => c.url)).toEqual(['/api/team/v1/status', '/api/team/v1/handoffs']);
    expect(result.code).toBe(0);
  });

  it('handoffs dry run sends nothing; non-array handoffs and non-loopback targets are refused', async () => {
    const dry = await run(['--input', handoffsExample, '--dry-run'], { OPENGRIMOIRE_BASE_URL: base });
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain('dry run OK (0 record(s), 3 handoff(s)');
    const remote = await run(['--input', handoffsExample], {
      OPENGRIMOIRE_BASE_URL: 'http://192.0.2.10:3001',
      ALIGNMENT_CONTEXT_API_SECRET: WRITE_KEY,
    });
    expect(remote.code).toBe(2);
    const file = path.join(tempDir, 'bad-handoffs.json');
    fs.writeFileSync(file, JSON.stringify({ schema_version: 1, handoffs: {} }));
    const bad = await run(['--input', file], { OPENGRIMOIRE_BASE_URL: base, ALIGNMENT_CONTEXT_API_SECRET: WRITE_KEY });
    expect(bad.code).toBe(2);
    expect(captured).toHaveLength(0);
  });

  it('handoffs example holds placeholder agents only', () => {
    const input = JSON.parse(fs.readFileSync(handoffsExample, 'utf8'));
    expect(input.schema_version).toBe(1);
    for (const h of input.handoffs) {
      expect(h.from_agent_id).toMatch(/^agent-(alpha|beta|gamma)$/);
      expect(h.to_agent_id).toMatch(/^agent-(alpha|beta|gamma)$/);
    }
  });

  it('reads only its input file (no transcript access)', () => {
    const source = fs.readFileSync(script, 'utf8');
    const reads = source.match(/fs\.\w+\(/g) ?? [];
    expect(reads).toEqual(['fs.readFileSync(']);
    expect(source).not.toMatch(/ReadTranscript|transcripts?\//i);
  });
});
