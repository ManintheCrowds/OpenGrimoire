import {
  botsDesignWriteGate,
  botsError,
  botsJson,
  botsMethodNotAllowed,
  readBotDesignBody,
} from '@/lib/bots/http';
import { validateBotDesignWrite } from '@/lib/bots/design-schema';
import { resolveBotDesignSpec } from '@/lib/bots/design-resolve';
import { isBotId } from '@/lib/bots/schema';
import { getBot } from '@/lib/bots/view';
import {
  botHasProfileRow,
  deleteBotDesignOverride,
  upsertBotDesignOverride,
} from '@/lib/storage/repositories/bot-design-overrides';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function botIdFrom(context: { params: Promise<{ id: string }> }): Promise<string | null> {
  try {
    const { id } = await context.params;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

/** PUT /api/bots/[id]/design — store an operator design override. */
export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await botsDesignWriteGate(request);
  if (denied) return denied;
  const id = await botIdFrom(context);
  if (!id || !isBotId(id)) return botsError(request, 'invalid_agent_id', 'id');

  const body = await readBotDesignBody(request);
  if (!body.ok) return botsError(request, body.error);

  const parsed = validateBotDesignWrite(body.value);
  if (!parsed.ok) return botsError(request, parsed.errorClass, parsed.field);

  try {
    if (!botHasProfileRow(id)) return botsError(request, 'not_found');
    const saved = upsertBotDesignOverride(id, parsed.value);
    const detail = getBot(id);
    return botsJson({
      schema_version: 1,
      bot_id: id,
      design_spec: saved.spec,
      updated_at: saved.updated_at,
      bot: detail?.bot ?? null,
    });
  } catch {
    return botsError(request, 'storage_error');
  }
}

/** DELETE /api/bots/[id]/design — drop an override and restore inferred output. Idempotent. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await botsDesignWriteGate(request);
  if (denied) return denied;
  const id = await botIdFrom(context);
  if (!id || !isBotId(id)) return botsError(request, 'invalid_agent_id', 'id');

  try {
    deleteBotDesignOverride(id);
    const detail = getBot(id);
    const design_spec = detail
      ? detail.bot.design_spec
      : resolveBotDesignSpec({ bot_id: id });
    return botsJson({
      schema_version: 1,
      bot_id: id,
      design_spec,
      deleted: true,
    });
  } catch {
    return botsError(request, 'storage_error');
  }
}

const notAllowed = botsMethodNotAllowed('PUT, DELETE');
export { notAllowed as GET, notAllowed as HEAD, notAllowed as POST, notAllowed as PATCH, notAllowed as OPTIONS };
