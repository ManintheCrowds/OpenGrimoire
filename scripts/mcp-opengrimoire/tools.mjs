/**
 * MCP tool catalog: 1:1 wrappers around existing OpenGrimoire HTTP routes.
 */

import { BOTS_HEARTBEAT_SCHEMA } from './bots-schema.mjs';
import {
  authHeadersFor,
  pickQuery,
  requestOpenGrimoire,
  validatePathId,
} from './http.mjs';

const ALIGNMENT_STATUS = ['draft', 'active', 'archived'];
const CLARIFICATION_STATUS = ['pending', 'answered', 'superseded'];

const alignmentItemProperties = {
  title: { type: 'string', minLength: 1, maxLength: 2000 },
  body: { type: ['string', 'null'] },
  tags: { type: 'array', items: { type: 'string' } },
  priority: { type: ['integer', 'null'] },
  status: { type: 'string', enum: ALIGNMENT_STATUS },
  linked_node_id: { type: ['string', 'null'] },
  attendee_id: { type: ['string', 'null'] },
};

/** @type {Array<{ name: string, description: string, inputSchema: object }>} */
export const TOOLS = [
  {
    name: 'alignment_context_list',
    description: 'GET /api/alignment-context. Optional filters: status, linked_node_id, limit.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ALIGNMENT_STATUS },
        linked_node_id: { type: 'string', minLength: 1, maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
    },
  },
  {
    name: 'alignment_context_create',
    description: 'POST /api/alignment-context. Creates an alignment item; the server sets source to api.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['title'],
      properties: alignmentItemProperties,
    },
  },
  {
    name: 'alignment_context_patch',
    description: 'PATCH /api/alignment-context/:id. Partial update of mutable public fields.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
        ...alignmentItemProperties,
      },
    },
  },
  {
    name: 'alignment_context_delete',
    description: 'DELETE /api/alignment-context/:id. Hard delete.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
      },
    },
  },
  {
    name: 'brain_map_graph_get',
    description: 'GET /api/brain-map/graph. Optional chunkSize and chunkIndex query params.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        chunkSize: { type: 'integer', minimum: 0 },
        chunkIndex: { type: 'integer', minimum: 0 },
      },
    },
  },
  {
    name: 'clarification_requests_list',
    description: 'GET /api/clarification-requests. Optional filters: status, limit.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: CLARIFICATION_STATUS },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
    },
  },
  {
    name: 'clarification_requests_get',
    description: 'GET /api/clarification-requests/:id.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
      },
    },
  },
  {
    name: 'clarification_requests_create',
    description: 'POST /api/clarification-requests. Body matches the HTTP create contract.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['question_spec'],
      properties: {
        question_spec: { type: 'object' },
        agent_metadata: { type: 'object' },
        linked_node_id: { type: ['string', 'null'] },
      },
    },
  },
  {
    name: 'clarification_requests_patch',
    description: 'PATCH /api/clarification-requests/:id. Resolve or supersede a pending item.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
        resolution: { type: 'object' },
        status: { type: 'string', enum: ['answered', 'superseded'] },
      },
    },
  },
  {
    name: 'bots_list',
    description: 'GET /api/bots. List bot profiles joined with team status. Optional filters: lane, status, has_pending_approvals, visibility, provenance.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        lane: BOTS_HEARTBEAT_SCHEMA.properties.lane,
        status: { type: 'string', enum: ['active', 'idle', 'blocked', 'sleeping', 'stale', 'offline'] },
        has_pending_approvals: { type: 'boolean' },
        visibility: { type: 'string', enum: ['private', 'public'] },
        provenance: { type: 'string', enum: ['live', 'synthetic', 'seed'] },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string', minLength: 1, maxLength: 2048 },
      },
    },
  },
  {
    name: 'bots_get',
    description: 'GET /api/bots/:id. Get one bot profile, its latest team status, and recent history summaries.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' },
      },
    },
  },
  {
    name: 'bots_heartbeat',
    description: 'POST /api/bots/heartbeat. Append an advisory bot profile. Visibility defaults to private. Cannot approve or execute actions.',
    inputSchema: BOTS_HEARTBEAT_SCHEMA,
  },
];

/** @param {unknown} args */
function rawArgsValid(args) {
  return Boolean(args && typeof args === 'object' && !Array.isArray(args));
}

const TOOL_NAMES = new Set(TOOLS.map((tool) => tool.name));

/**
 * @param {unknown} args
 * @returns {Record<string, unknown>}
 */
function asObject(args) {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    return /** @type {Record<string, unknown>} */ (args);
  }
  return {};
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * @param {object} result
 * @returns {{ content: Array<{ type: 'text', text: string }>, isError?: boolean }}
 */
function toolResult(result) {
  const payload = {
    status: result.status,
    body: result.body,
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(result.ok ? {} : { isError: true }),
  };
}

/**
 * @param {string} message
 * @returns {{ content: Array<{ type: 'text', text: string }>, isError: true }}
 */
function toolError(message) {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}

/**
 * @param {string} name
 * @param {unknown} rawArgs
 * @param {{ origin: string, env?: NodeJS.ProcessEnv | Record<string, string | undefined>, fetchImpl?: typeof fetch }} ctx
 */
export async function callTool(name, rawArgs, ctx) {
  if (!TOOL_NAMES.has(name)) {
    return toolError(`Unknown tool: ${name}`);
  }

  const args = asObject(rawArgs);
  const env = ctx.env ?? process.env;
  const fetchImpl = ctx.fetchImpl ?? fetch;

  /**
   * @param {'alignment' | 'clarification' | 'brain-map'} surface
   * @param {string} method
   * @param {string} pathname
   * @param {{ query?: URLSearchParams, body?: unknown }} [extra]
   */
  async function send(surface, method, pathname, extra = {}) {
    const result = await requestOpenGrimoire({
      origin: ctx.origin,
      method,
      pathname,
      query: extra.query,
      body: extra.body,
      headers: authHeadersFor(surface, env),
      fetchImpl,
      env,
    });
    return toolResult(result);
  }

  switch (name) {
    case 'alignment_context_list':
      return send('alignment', 'GET', '/api/alignment-context', {
        query: pickQuery(args, ['status', 'linked_node_id', 'limit']),
      });
    case 'alignment_context_create': {
      if (!isNonEmptyString(args.title)) {
        return toolError('title is required');
      }
      const { title, body, tags, priority, status, linked_node_id, attendee_id } = args;
      return send('alignment', 'POST', '/api/alignment-context', {
        body: { title, body, tags, priority, status, linked_node_id, attendee_id },
      });
    }
    case 'alignment_context_patch': {
      const idCheck = validatePathId(args.id);
      if (!idCheck.ok) return toolError(idCheck.reason);
      const { title, body, tags, priority, status, linked_node_id, attendee_id } = args;
      return send('alignment', 'PATCH', `/api/alignment-context/${idCheck.encoded}`, {
        body: { title, body, tags, priority, status, linked_node_id, attendee_id },
      });
    }
    case 'alignment_context_delete': {
      const idCheck = validatePathId(args.id);
      if (!idCheck.ok) return toolError(idCheck.reason);
      return send('alignment', 'DELETE', `/api/alignment-context/${idCheck.encoded}`);
    }
    case 'brain_map_graph_get':
      return send('brain-map', 'GET', '/api/brain-map/graph', {
        query: pickQuery(args, ['chunkSize', 'chunkIndex']),
      });
    case 'clarification_requests_list':
      return send('clarification', 'GET', '/api/clarification-requests', {
        query: pickQuery(args, ['status', 'limit']),
      });
    case 'clarification_requests_get': {
      const idCheck = validatePathId(args.id);
      if (!idCheck.ok) return toolError(idCheck.reason);
      return send('clarification', 'GET', `/api/clarification-requests/${idCheck.encoded}`);
    }
    case 'clarification_requests_create': {
      if (!args.question_spec || typeof args.question_spec !== 'object') {
        return toolError('question_spec is required');
      }
      const { question_spec, agent_metadata, linked_node_id } = args;
      return send('clarification', 'POST', '/api/clarification-requests', {
        body: { question_spec, agent_metadata, linked_node_id },
      });
    }
    case 'clarification_requests_patch': {
      const idCheck = validatePathId(args.id);
      if (!idCheck.ok) return toolError(idCheck.reason);
      const { resolution, status } = args;
      return send('clarification', 'PATCH', `/api/clarification-requests/${idCheck.encoded}`, {
        body: { resolution, status },
      });
    }
    case 'bots_list': {
      const allowed = ['lane', 'status', 'has_pending_approvals', 'visibility', 'provenance', 'limit', 'cursor'];
      if (!rawArgsValid(rawArgs) || Object.keys(args).some((key) => !allowed.includes(key))) {
        return toolError('invalid_filter');
      }
      for (const [key, value] of Object.entries(args)) {
        if (key === 'limit') {
          if (!Number.isInteger(value) || value < 1 || value > 200) return toolError('invalid_pagination');
        } else if (key === 'has_pending_approvals' ? typeof value !== 'boolean' : typeof value !== 'string') {
          return toolError('invalid_filter');
        }
      }
      return send('brain-map', 'GET', '/api/bots', { query: pickQuery(args, allowed) });
    }
    case 'bots_get': {
      if (!rawArgsValid(rawArgs) || Object.keys(args).some((key) => key !== 'id')) {
        return toolError('invalid_body');
      }
      const idCheck = validatePathId(args.id);
      if (!idCheck.ok) return toolError(idCheck.reason);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(idCheck.id) || ['heartbeat', 'digest', 'replay'].includes(idCheck.id.toLowerCase())) {
        return toolError('invalid_agent_id');
      }
      return send('brain-map', 'GET', `/api/bots/${idCheck.encoded}`);
    }
    case 'bots_heartbeat': {
      if (!rawArgsValid(rawArgs)) return toolError('invalid_body');
      let serialized;
      try {
        serialized = JSON.stringify(args);
      } catch {
        return toolError('invalid_body');
      }
      if (Buffer.byteLength(serialized, 'utf8') > 16384) return toolError('body_too_large');
      return send('alignment', 'POST', '/api/bots/heartbeat', { body: args });
    }
    default:
      return toolError(`Unknown tool: ${name}`);
  }
}
