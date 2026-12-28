import { MAX_PATHNAME_DECODE_PASSES, normalizeRequestPathname } from '../http/normalize-request-pathname';

/**
 * Graph JSON lives in server-only storage. This denylist is defense in depth for
 * legacy or accidentally recreated copies under public/.
 * Clients must use GET /api/brain-map/graph.
 *
 * - Percent-encoded spellings of the basename are comparable to decoded forms (#57).
 * - Suffixes after `.json` (`.bak`, `-copy`, `~`, `_old`) must block (#58).
 * - Finder/VS Code duplicates insert before `.json` (`local-copy`, ` copy`, `(1)`) (#59).
 * - The basename may sit behind extra segments. Next 14.0.4 prepends `__nextLocale`
 *   (`/xx/brain-map-graph.json`, `/a/b/brain-map-graph.local.json`) and still serves
 *   the original public file when this check misses.
 *
 * Fail-closed encodings (normalize !ok) are not suffix hits — middleware uses a generic 404.
 */
const BRAIN_MAP_STATIC_SEGMENT_RE = /brain-map-graph[^/]*\.json/i;

function isGraphSegment(segment: string): boolean {
  const canonical = segment
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .normalize('NFKC');
  return canonical.split(/[/\\]/).some((part) => BRAIN_MAP_STATIC_SEGMENT_RE.test(part));
}

export function isBlockedBrainMapStaticPath(pathname: string): boolean {
  const normalized = normalizeRequestPathname(pathname);
  if (!normalized.ok) {
    return false;
  }
  if (normalized.pathname.split('/').some(isGraphSegment)) {
    return true;
  }

  // Also inspect decoded segments before dot-segment resolution, so a later
  // `..` cannot hide a graph segment from the denylist.
  let decoded = pathname;
  for (let i = 0; i < MAX_PATHNAME_DECODE_PASSES; i++) {
    const next = decodeURIComponent(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  return decoded.normalize('NFKC').split(/[/\\]/).some(isGraphSegment);
}
