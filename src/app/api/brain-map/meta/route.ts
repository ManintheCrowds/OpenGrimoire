import { stat } from 'fs/promises';
import { NextResponse } from 'next/server';
import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import {
  BRAIN_MAP_GRAPH_DIR,
  hasLegacyLocalBrainMap,
  LEGACY_BRAIN_MAP_MIGRATION_ERROR,
  readBrainMapSourcesConfig,
  resolveActiveGraphPath,
} from '@/lib/brain-map/sources-config';

/** Last path segment, for either separator. Labels or paths never leave as absolute paths. */
function publicName(value: string): string {
  const parts = String(value).split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

/**
 * GET /api/brain-map/meta — graph file name, variant and mtime plus a summary of the configured
 * sources. It never returns an absolute path: the graph is reported by file name (it always lives
 * in server-data/brain-map/), and vault/state roots are reported as labels and counts only. The full source
 * paths stay behind the operator-session admin route /api/admin/brain-map/sources.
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

  const sources = await readBrainMapSourcesConfig();
  const graph = resolveActiveGraphPath();
  let graphMtime: string | null = null;
  try {
    const st = await stat(graph.path);
    graphMtime = st.mtime.toISOString();
  } catch {
    graphMtime = null;
  }

  return NextResponse.json(
    {
      sources: {
        vaultLabels: sources.vaultLabels.map(publicName),
        stateLabels: sources.stateLabels.map(publicName),
        vaultRootCount: sources.vaultRoots.length,
        stateDirCount: sources.stateDirs.length,
        updatedAt: sources.updatedAt || null,
      },
      graph: {
        file: publicName(graph.path),
        dir: BRAIN_MAP_GRAPH_DIR,
        variant: graph.source,
        mtime: graphMtime,
      },
      rebuildHint:
        'Run MiscRepos .cursor/scripts/build_brain_map.py after changing vault/state dirs, then refresh the browser.',
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}
