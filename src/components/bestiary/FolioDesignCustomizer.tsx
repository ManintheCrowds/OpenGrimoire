'use client';

import { useEffect, useState } from 'react';
import {
  BOT_DESIGN_ARCHETYPES,
  BOT_DESIGN_FINISHES,
  BOT_DESIGN_KITS,
  type BotDesignSpec,
} from '@/lib/bots/design-schema';
import { BOT_DESIGN_PALETTE_PRESETS } from '@/lib/bots/design-infer';

const KIT_LABEL: Record<(typeof BOT_DESIGN_KITS)[number], string> = {
  sentry: 'Sentry',
  'spirit-owl': 'Spirit owl',
  'furnace-core': 'Furnace core',
  'server-shrine': 'Server shrine',
  'arcane-gyro': 'Arcane gyro',
  sigil: 'Sigil',
};

export function FolioDesignCustomizer({
  botId,
  spec,
  canWrite,
  onPreview,
  onSaved,
}: {
  botId: string;
  spec: BotDesignSpec;
  canWrite: boolean;
  onPreview: (spec: BotDesignSpec) => void;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<BotDesignSpec>(spec);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(spec);
    setError(null);
  }, [spec, botId]);

  const update = (next: BotDesignSpec) => {
    setDraft(next);
    onPreview(next);
  };

  const save = async () => {
    if (!canWrite || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/design`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...draft, inferred: false }),
      });
      if (!res.ok) {
        setError('Could not save design');
        return;
      }
      onSaved();
    } catch {
      setError('Could not save design');
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!canWrite || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/design`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        setError('Could not reset design');
        return;
      }
      onSaved();
    } catch {
      setError('Could not reset design');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bestiary-design-customizer" data-testid="folio-design-customizer">
      <button
        type="button"
        className="bestiary-button bestiary-button-small"
        aria-expanded={open}
        data-testid="folio-design-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        {open ? 'Hide design' : 'Design'}
      </button>
      {open ? (
        <div className="bestiary-design-panel" data-testid="folio-design-panel">
          <p className="bestiary-muted">
            {spec.inferred ? 'Inferred design' : 'Saved override'}
            {canWrite ? '' : ' · read-only'}
          </p>
          <label>
            Archetype
            <select
              value={draft.archetype}
              disabled={!canWrite}
              data-testid="folio-design-archetype"
              onChange={(event) =>
                update({ ...draft, archetype: event.target.value as BotDesignSpec['archetype'], inferred: false })
              }
            >
              {BOT_DESIGN_ARCHETYPES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Base kit
            <select
              value={draft.baseKit}
              disabled={!canWrite}
              data-testid="folio-design-kit"
              onChange={(event) =>
                update({ ...draft, baseKit: event.target.value as BotDesignSpec['baseKit'], inferred: false })
              }
            >
              {BOT_DESIGN_KITS.map((value) => (
                <option key={value} value={value}>
                  {KIT_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
          <div className="bestiary-design-presets" role="group" aria-label="Palette presets">
            {BOT_DESIGN_PALETTE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="bestiary-button bestiary-button-small"
                disabled={!canWrite}
                onClick={() => update({ ...draft, palette: preset.palette, inferred: false })}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {(['primary', 'secondary', 'accent', 'emissive'] as const).map((role) => (
            <label key={role}>
              {role}
              <input
                type="color"
                value={draft.palette[role]}
                disabled={!canWrite}
                data-testid={`folio-design-${role}`}
                onChange={(event) =>
                  update({
                    ...draft,
                    palette: { ...draft.palette, [role]: event.target.value.toUpperCase() },
                    inferred: false,
                  })
                }
              />
            </label>
          ))}
          <label>
            Finish
            <select
              value={draft.finish}
              disabled={!canWrite}
              data-testid="folio-design-finish"
              onChange={(event) =>
                update({ ...draft, finish: event.target.value as BotDesignSpec['finish'], inferred: false })
              }
            >
              {BOT_DESIGN_FINISHES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Epithet
            <input
              type="text"
              maxLength={48}
              value={draft.lore?.epithet ?? ''}
              disabled={!canWrite}
              data-testid="folio-design-epithet"
              onChange={(event) =>
                update({
                  ...draft,
                  lore: { ...draft.lore, epithet: event.target.value },
                  inferred: false,
                })
              }
            />
          </label>
          <label>
            Visual note
            <input
              type="text"
              maxLength={160}
              value={draft.lore?.visualNote ?? ''}
              disabled={!canWrite}
              data-testid="folio-design-note"
              onChange={(event) =>
                update({
                  ...draft,
                  lore: { ...draft.lore, visualNote: event.target.value },
                  inferred: false,
                })
              }
            />
          </label>
          {canWrite ? (
            <div className="bestiary-design-actions">
              <button
                type="button"
                className="bestiary-button"
                disabled={busy}
                data-testid="folio-design-save"
                onClick={() => void save()}
              >
                Save design
              </button>
              <button
                type="button"
                className="bestiary-button"
                disabled={busy}
                data-testid="folio-design-reset"
                onClick={() => void reset()}
              >
                Reset to inferred
              </button>
            </div>
          ) : (
            <p className="bestiary-muted" data-testid="folio-design-readonly">
              Design editing requires an operator session.
            </p>
          )}
          {error ? (
            <p className="bestiary-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
