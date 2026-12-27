import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..', '..', '..');
const script = path.join(repoRoot, 'scripts', 'mcp-opengrimoire', 'server.mjs');

const ALIGNMENT_SECRET = 'placeholder-alignment-secret';
const BRAIN_SECRET = 'placeholder-brain-map-secret';
const ITEM_ID = '3f9c2a7e-61b4-4d58-9e0a-b7c1d4f82a65';

type Captured = {
  method: string;
  url: string;
  alignmentKey: string | undefined;
  brainKey: string | undefined;
  body: string;
};

type JsonRpc = {
  jsonrpc: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
};

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve((addr as AddressInfo).port);
      else reject(new Error('server did not bind a port'));
    });
  });
}

async function closeServer(server: http.Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

class McpStdioClient {
  child: ChildProcess;
  stdout = '';
  stderr = '';
  private pending = new Map<number, { resolve: (msg: JsonRpc) => void; reject: (err: Error) => void }>();
  private nextId = 1;
  private buffer = '';

  constructor(env: Record<string, string>) {
    this.child = spawn(process.execPath, [script], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      this.stdout += text;
      this.buffer += text;
      this.flush();
    });
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr += chunk.toString('utf8');
    });
    this.child.on('error', (err) => {
      Array.from(this.pending.values()).forEach((waiter) => waiter.reject(err));
      this.pending.clear();
    });
  }

  private flush() {
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line) as JsonRpc;
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          this.pending.get(msg.id)?.resolve(msg);
          this.pending.delete(msg.id);
        }
      }
      idx = this.buffer.indexOf('\n');
    }
  }

  notify(method: string, params?: unknown) {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  request(method: string, params?: unknown): Promise<JsonRpc> {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timed out waiting for ${method}`));
      }, 8000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin?.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async close() {
    this.child.stdin?.end();
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null) {
        resolve();
        return;
      }
      this.child.once('close', () => resolve());
      setTimeout(() => {
        this.child.kill('SIGTERM');
        resolve();
      }, 2000);
    });
  }
}

describe('scripts/mcp-opengrimoire stdio server', () => {
  let server: http.Server;
  let base: string;
  let captured: Captured[];
  let client: McpStdioClient | undefined;

  beforeEach(async () => {
    captured = [];
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (d) => chunks.push(d as Buffer));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        captured.push({
          method: req.method ?? '',
          url: req.url ?? '',
          alignmentKey: req.headers['x-alignment-context-key'] as string | undefined,
          brainKey: req.headers['x-brain-map-key'] as string | undefined,
          body,
        });
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/alignment-context?status=active&limit=1') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized', leaked: ALIGNMENT_SECRET }));
          return;
        }
        if (req.url?.startsWith('/api/alignment-context') && req.method === 'GET') {
          res.statusCode = 200;
          res.end(JSON.stringify({ items: [{ id: ITEM_ID, title: 'Listed' }] }));
          return;
        }
        if (req.url === '/api/alignment-context' && req.method === 'POST') {
          res.statusCode = 201;
          res.end(JSON.stringify({ item: { id: ITEM_ID, title: 'Created' } }));
          return;
        }
        if (req.url?.startsWith(`/api/alignment-context/${ITEM_ID}`) && req.method === 'PATCH') {
          res.statusCode = 200;
          res.end(JSON.stringify({ item: { id: ITEM_ID, status: 'active' } }));
          return;
        }
        if (req.url?.startsWith(`/api/alignment-context/${ITEM_ID}`) && req.method === 'DELETE') {
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true, id: ITEM_ID }));
          return;
        }
        if (req.url?.startsWith('/api/brain-map/graph') && req.method === 'GET') {
          res.statusCode = 200;
          res.end(JSON.stringify({ nodes: [], edges: [] }));
          return;
        }
        if (req.url?.startsWith('/api/clarification-requests') && req.method === 'GET' && !req.url.includes(ITEM_ID)) {
          res.statusCode = 200;
          res.end(JSON.stringify({ items: [] }));
          return;
        }
        if (req.url === `/api/clarification-requests/${ITEM_ID}` && req.method === 'GET') {
          res.statusCode = 200;
          res.end(JSON.stringify({ item: { id: ITEM_ID, status: 'pending' } }));
          return;
        }
        if (req.url === '/api/clarification-requests' && req.method === 'POST') {
          res.statusCode = 201;
          res.end(JSON.stringify({ item: { id: ITEM_ID, status: 'pending' } }));
          return;
        }
        if (req.url === `/api/clarification-requests/${ITEM_ID}` && req.method === 'PATCH') {
          res.statusCode = 200;
          res.end(JSON.stringify({ item: { id: ITEM_ID, status: 'answered' } }));
          return;
        }
        if (req.url?.startsWith('/api/bots')) {
          res.statusCode = req.method === 'POST' ? 201 : 200;
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Not found' }));
      });
    });
    const port = await listen(server);
    base = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    if (client) {
      await client.close();
      client = undefined;
    }
    await closeServer(server);
  });

  it('refuses a remote OPENGRIMOIRE_BASE_URL at startup', async () => {
    const child = spawn(process.execPath, [script], {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_ENV: 'test',
        OPENGRIMOIRE_BASE_URL: 'http://example.invalid:3001',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect(code).toBe(1);
    expect(stderr).toContain('remote_host_refused');
    expect(stderr).not.toContain(ALIGNMENT_SECRET);
  });

  it('round-trips initialize, tools/list, and tools/call across the existing HTTP tools', async () => {
    client = new McpStdioClient({
      OPENGRIMOIRE_BASE_URL: base,
      ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET,
      BRAIN_MAP_SECRET: BRAIN_SECRET,
    });

    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'vitest', version: '0.0.0' },
    });
    expect(init.error).toBeUndefined();
    expect(init.result).toMatchObject({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'opengrimoire' },
    });
    client.notify('notifications/initialized');

    const ping = await client.request('ping');
    expect(ping.result).toEqual({});

    const listed = await client.request('tools/list');
    const tools = (listed.result as { tools: Array<{ name: string; inputSchema: { type: string } }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([
      'alignment_context_list',
      'alignment_context_create',
      'alignment_context_patch',
      'alignment_context_delete',
      'brain_map_graph_get',
      'clarification_requests_list',
      'clarification_requests_get',
      'clarification_requests_create',
      'clarification_requests_patch',
      'bots_list',
      'bots_get',
      'bots_heartbeat',
    ]);
    expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true);

    const listCall = await client.request('tools/call', {
      name: 'alignment_context_list',
      arguments: { status: 'draft', linked_node_id: 'node-1', limit: 10 },
    });
    expect((listCall.result as { isError?: boolean }).isError).toBeUndefined();
    const listText = (listCall.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(listText)).toMatchObject({ status: 200, body: { items: [{ title: 'Listed' }] } });

    await client.request('tools/call', {
      name: 'alignment_context_create',
      arguments: { title: 'Created' },
    });
    await client.request('tools/call', {
      name: 'alignment_context_patch',
      arguments: { id: ITEM_ID, status: 'active' },
    });
    await client.request('tools/call', {
      name: 'alignment_context_delete',
      arguments: { id: ITEM_ID },
    });
    await client.request('tools/call', {
      name: 'brain_map_graph_get',
      arguments: { chunkSize: 2, chunkIndex: 0 },
    });
    await client.request('tools/call', {
      name: 'clarification_requests_list',
      arguments: { status: 'pending', limit: 5 },
    });
    await client.request('tools/call', {
      name: 'clarification_requests_get',
      arguments: { id: ITEM_ID },
    });
    await client.request('tools/call', {
      name: 'clarification_requests_create',
      arguments: { question_spec: { kind: 'text', prompt: 'Need a decision?' } },
    });
    await client.request('tools/call', {
      name: 'clarification_requests_patch',
      arguments: { id: ITEM_ID, status: 'answered', resolution: { freeText: 'yes' } },
    });

    expect(captured.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/alignment-context?status=draft&linked_node_id=node-1&limit=10',
      'POST /api/alignment-context',
      `PATCH /api/alignment-context/${ITEM_ID}`,
      `DELETE /api/alignment-context/${ITEM_ID}`,
      'GET /api/brain-map/graph?chunkSize=2&chunkIndex=0',
      'GET /api/clarification-requests?status=pending&limit=5',
      `GET /api/clarification-requests/${ITEM_ID}`,
      'POST /api/clarification-requests',
      `PATCH /api/clarification-requests/${ITEM_ID}`,
    ]);
    expect(captured.filter((c) => c.url.startsWith('/api/brain-map/')).every((c) => c.brainKey === BRAIN_SECRET)).toBe(
      true
    );
    expect(
      captured.filter((c) => !c.url.startsWith('/api/brain-map/')).every((c) => c.alignmentKey === ALIGNMENT_SECRET)
    ).toBe(true);

    const traversal = await client.request('tools/call', {
      name: 'alignment_context_delete',
      arguments: { id: '../etc/passwd' },
    });
    expect((traversal.result as { isError?: boolean }).isError).toBe(true);
    expect(captured).toHaveLength(9);

    const stdoutLines = client.stdout.split('\n').filter(Boolean);
    for (const line of stdoutLines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
    expect(client.stdout).not.toContain(ALIGNMENT_SECRET);
    expect(client.stdout).not.toContain(BRAIN_SECRET);
    expect(client.stderr).not.toContain(ALIGNMENT_SECRET);
    expect(client.stderr).not.toContain(BRAIN_SECRET);
  });

  it('round-trips the Bestiary tools with separate read and write credentials', async () => {
    client = new McpStdioClient({
      OPENGRIMOIRE_BASE_URL: base,
      ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET,
      BRAIN_MAP_SECRET: BRAIN_SECRET,
    });
    const heartbeat = { bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder' };
    const calls = [
      { name: 'bots_heartbeat', arguments: heartbeat },
      { name: 'bots_list', arguments: { lane: 'builder', status: 'active', has_pending_approvals: false, visibility: 'public' } },
      { name: 'bots_get', arguments: { id: 'demo-builder' } },
    ];
    for (const call of calls) {
      const res = await client.request('tools/call', call);
      expect((res.result as { isError?: boolean }).isError).toBeUndefined();
    }
    expect(captured.map((c) => c.method + ' ' + c.url)).toEqual([
      'POST /api/bots/heartbeat',
      'GET /api/bots?lane=builder&status=active&has_pending_approvals=false&visibility=public',
      'GET /api/bots/demo-builder',
    ]);
    expect(captured[0]).toMatchObject({ alignmentKey: ALIGNMENT_SECRET, brainKey: undefined });
    expect(JSON.parse(captured[0].body)).toEqual(heartbeat);
    for (const c of captured.slice(1)) {
      expect(c).toMatchObject({ brainKey: BRAIN_SECRET, alignmentKey: undefined });
    }

    const invalid = [
      { name: 'bots_get', arguments: { id: '../demo' } },
      { name: 'bots_get', arguments: { id: 'UPPER' } },
      { name: 'bots_list', arguments: { unknown: 'value' } },
      { name: 'bots_list', arguments: { has_pending_approvals: 'yes' } },
      { name: 'bots_heartbeat', arguments: { ...heartbeat, current_work: 'x'.repeat(16384) } },
    ];
    for (const call of invalid) {
      const res = await client.request('tools/call', call);
      expect((res.result as { isError?: boolean }).isError).toBe(true);
    }
    expect(captured).toHaveLength(3);
  });

  it('propagates HTTP errors without leaking secrets', async () => {
    client = new McpStdioClient({
      OPENGRIMOIRE_BASE_URL: base,
      ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET,
      BRAIN_MAP_SECRET: BRAIN_SECRET,
    });
    await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'vitest', version: '0.0.0' },
    });
    client.notify('notifications/initialized');

    const errored = await client.request('tools/call', {
      name: 'alignment_context_list',
      arguments: { status: 'active', limit: 1 },
    });
    const result = errored.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('401');
    expect(result.content[0].text).not.toContain(ALIGNMENT_SECRET);
    expect(client.stdout).not.toContain(ALIGNMENT_SECRET);
    expect(client.stderr).not.toContain(ALIGNMENT_SECRET);
  });
});
