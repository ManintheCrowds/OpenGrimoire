import { botsError, botsJson, botsMethodNotAllowed, botsWriteGate, readBotBody } from '@/lib/bots/http';
import { validateBotHeartbeat } from '@/lib/bots/schema';
import { presentBotProfile } from '@/lib/bots/view';
import { getBotRateLimiter, type BotRateResult } from '@/lib/bots/rate-limit';
import { appendBotProfileRecord, BotPersonalLaneError, BotProfileConflictError } from '@/lib/storage/repositories/bot-profiles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/bots/heartbeat — append an advisory profile snapshot, idempotently. */
export async function POST(request: Request) {
  const denied = await botsWriteGate(request);
  if (denied) return denied;

  const limited = (result: BotRateResult) => {
    const response = botsError(request, 'rate_limited');
    if (!result.ok) response.headers.set('Retry-After', String(result.retryAfter));
    return response;
  };
  const limiter = getBotRateLimiter();
  const global = limiter.takeGlobal();
  if (!global.ok) return limited(global);

  const body = await readBotBody(request);
  if (!body.ok) return botsError(request, body.error);

  const now = new Date();
  const parsed = validateBotHeartbeat(body.value, now);
  if (!parsed.ok) return botsError(request, parsed.errorClass, parsed.field);

  const perBot = limiter.takeBot(parsed.value.profile.bot_id);
  if (!perBot.ok) return limited(perBot);

  try {
    const { record, created } = appendBotProfileRecord(parsed.value, { now });
    return botsJson(
      {
        schema_version: 1,
        created,
        record: {
          id: record.id,
          seq: record.seq,
          bot_id: record.bot_id,
          received_at: record.received_at,
          heartbeat_id: record.heartbeat_id,
          profile: record.profile ? presentBotProfile(record.profile) : null,
          source_missing: record.profile ? null : 'stored_record_invalid',
        },
      },
      created ? 201 : 200,
    );
  } catch (error) {
    if (error instanceof BotPersonalLaneError) {
      return botsError(request, 'personal_lane_locked', 'visibility');
    }
    if (error instanceof BotProfileConflictError) {
      return botsError(request, 'heartbeat_conflict', 'heartbeat_id');
    }
    return botsError(request, 'storage_error');
  }
}

const notAllowed = botsMethodNotAllowed('POST');
export { notAllowed as GET, notAllowed as HEAD, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };
