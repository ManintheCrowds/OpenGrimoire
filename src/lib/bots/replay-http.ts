import { botsError, botsJson } from '@/lib/bots/http';
import { getReplay, parseReplayQuery } from '@/lib/bots/replay-service';

export function replayResponse(request: Request, botId?: string) {
  const now = new Date();
  const query = parseReplayQuery(new URL(request.url).searchParams, now, botId);
  if (!query.ok) return botsError(request, query.error, query.field);
  try {
    const result = getReplay(query.value, now);
    if (!result) return botsError(request, 'not_found');
    return botsJson(result);
  } catch {
    return botsError(request, 'storage_error');
  }
}
