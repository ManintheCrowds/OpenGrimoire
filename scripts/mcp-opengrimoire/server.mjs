#!/usr/bin/env node
/**
 * Thin stdio MCP server for OpenGrimoire.
 * JSON-RPC 2.0 over newline-delimited stdin/stdout. Logs go to stderr only.
 *
 * Env:
 *   OPENGRIMOIRE_BASE_URL              default http://127.0.0.1:3001
 *   OPENGRIMOIRE_MCP_ALLOW_REMOTE      set to 1 to allow non-loopback hosts
 *   ALIGNMENT_CONTEXT_API_SECRET       x-alignment-context-key
 *   BRAIN_MAP_SECRET                   x-brain-map-key
 *   CLARIFICATION_QUEUE_API_SECRET     optional; x-clarification-queue-key when set
 */

import { createInterface } from 'node:readline';
import { DEFAULT_BASE_URL, redactSecrets, validateBaseUrl } from './http.mjs';
import { TOOLS, callTool } from './tools.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'opengrimoire', version: '0.1.0' };

const baseCheck = validateBaseUrl(process.env.OPENGRIMOIRE_BASE_URL || DEFAULT_BASE_URL, process.env);
if (!baseCheck.ok) {
  process.stderr.write(
    `OpenGrimoire MCP refused OPENGRIMOIRE_BASE_URL (${baseCheck.reason}). ` +
      `Default is ${DEFAULT_BASE_URL}. Loopback hosts only unless OPENGRIMOIRE_MCP_ALLOW_REMOTE=1. ` +
      `URLs with embedded credentials are always refused.\n`
  );
  process.exit(1);
}

const ORIGIN = baseCheck.origin;

/**
 * @param {unknown} message
 */
function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/**
 * @param {string | number | null} id
 * @param {unknown} result
 */
function writeResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

/**
 * @param {string | number | null} id
 * @param {number} code
 * @param {string} message
 */
function writeError(id, code, message) {
  writeMessage({
    jsonrpc: '2.0',
    id,
    error: { code, message: redactSecrets(message) },
  });
}

/**
 * @param {unknown} raw
 */
async function handleMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    writeError(null, -32600, 'Invalid Request');
    return;
  }

  const msg = /** @type {{ jsonrpc?: unknown, id?: unknown, method?: unknown, params?: unknown }} */ (raw);
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    const id = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;
    writeError(id, -32600, 'Invalid Request');
    return;
  }

  const isNotification = !Object.prototype.hasOwnProperty.call(msg, 'id');
  const id = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;

  try {
    switch (msg.method) {
      case 'initialize': {
        if (isNotification) return;
        writeResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
        return;
      }
      case 'notifications/initialized':
      case 'initialized':
        return;
      case 'ping': {
        if (isNotification) return;
        writeResult(id, {});
        return;
      }
      case 'tools/list': {
        if (isNotification) return;
        writeResult(id, { tools: TOOLS });
        return;
      }
      case 'tools/call': {
        if (isNotification) return;
        const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
        const name = /** @type {{ name?: unknown, arguments?: unknown }} */ (params).name;
        const args = /** @type {{ name?: unknown, arguments?: unknown }} */ (params).arguments;
        if (typeof name !== 'string' || name.length === 0) {
          writeError(id, -32602, 'tools/call requires a tool name');
          return;
        }
        const result = await callTool(name, args ?? {}, { origin: ORIGIN, env: process.env });
        writeResult(id, result);
        return;
      }
      default: {
        if (isNotification) return;
        writeError(id, -32601, `Method not found: ${msg.method}`);
      }
    }
  } catch (err) {
    if (isNotification) return;
    const message = err instanceof Error ? err.message : 'Internal error';
    writeError(id, -32603, message);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeError(null, -32700, 'Parse error');
    return;
  }
  queue = queue.then(() => handleMessage(parsed)).catch((err) => {
    const message = err instanceof Error ? err.message : 'Internal error';
    writeError(null, -32603, message);
  });
});

rl.on('close', () => {
  process.exit(0);
});
