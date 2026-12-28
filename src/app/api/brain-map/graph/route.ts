import { NextResponse } from 'next/server';
import { readFile } from 'fs/promises';
import { createHash } from 'crypto';
import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import {
  brainMapGraphPaths,
  hasLegacyLocalBrainMap,
  LEGACY_BRAIN_MAP_MIGRATION_ERROR,
} from '@/lib/brain-map/sources-config';

/**
 * Serves brain-map graph JSON. Prefers `server-data/brain-map/brain-map-graph.local.json` when present
 * (vault + merged personal builds; gitignored by default), else `server-data/brain-map/brain-map-graph.json`.
 * Fail closed: 503 when BRAIN_MAP_SECRET is unset. When set, allow `x-brain-map-key` matching
 * the secret, or a valid OpenGrimoire operator session cookie (browser UI after login). Anything
 * else is a 401. The key is never read from the query string. Responses are `private` because
 * they are authenticated.
 */
export async function GET(request: Request) {
  const gate = await authorizeBrainMapRequest(request);
  if (!gate.ok) return gate.response;

  if (hasLegacyLocalBrainMap()) {
    return NextResponse.json(
      { error: LEGACY_BRAIN_MAP_MIGRATION_ERROR },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  const { localPath, defaultPath } = brainMapGraphPaths();

  try {
    let raw: string;
    try {
      raw = await readFile(localPath, 'utf-8');
    } catch {
      raw = await readFile(defaultPath, 'utf-8');
    }
    const graph = JSON.parse(raw);
    const url = new URL(request.url);
    const chunkSize = Math.max(0, Number.parseInt(url.searchParams.get('chunkSize') ?? '0', 10) || 0);
    const chunkIndex = Math.max(0, Number.parseInt(url.searchParams.get('chunkIndex') ?? '0', 10) || 0);

    const fingerprint = createHash('sha1').update(raw).digest('hex');
    const etag = `W/\"brain-map-${fingerprint}\"`;
    if (request.headers.get('if-none-match') === etag) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'private, max-age=0, must-revalidate',
        },
      });
    }

    if (chunkSize > 0) {
      const nodeStart = chunkIndex * chunkSize;
      const edgeStart = chunkIndex * chunkSize;
      const chunked = {
        ...graph,
        nodes: graph.nodes.slice(nodeStart, nodeStart + chunkSize),
        edges: graph.edges.slice(edgeStart, edgeStart + chunkSize),
        chunkIndex,
        chunkSize,
        hasMoreNodes: nodeStart + chunkSize < graph.nodes.length,
        hasMoreEdges: edgeStart + chunkSize < graph.edges.length,
        fingerprint,
      };
      return NextResponse.json(chunked, {
        headers: {
          ETag: etag,
          'Cache-Control': 'private, max-age=0, must-revalidate',
          'X-Graph-Fingerprint': fingerprint,
        },
      });
    }

    return NextResponse.json(graph, {
      headers: {
        ETag: etag,
        'Cache-Control': 'private, max-age=0, must-revalidate',
        'X-Graph-Fingerprint': fingerprint,
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'Graph not found. Run: npm run graph:build' },
      { status: 404 }
    );
  }
}
