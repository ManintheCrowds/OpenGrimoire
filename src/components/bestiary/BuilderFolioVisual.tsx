'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentSpriteState } from '@/components/agent-sprite/AgentSprite';
import { spritePresentation, type BestiaryBot } from './bestiaryLogic';
import {
  BUILDER_DETAIL_MODES,
  detectWebGL,
  type BuilderDetailMode,
  type BuilderLightDir,
} from './builderDetail';
import type { BotDesignSpec } from '@/lib/bots/design-schema';
import { folioTintStrength, showsFolioDetailToggle, type FolioDetailResolution } from './folioDetailRegistry';
import { useAncestorStatic } from './useAncestorStatic';

const BuilderDetailCanvas = dynamic(
  () => import('./BuilderDetailCanvas').then((mod) => mod.BuilderDetailCanvas),
  { ssr: false, loading: () => <p className="bestiary-muted">Loading visual…</p> },
);

const MODE_LABEL: Record<BuilderDetailMode, string> = {
  pixel: 'Pixel',
  relit: 'Relit',
  model: '3D',
};

const DEFAULT_LIGHT: BuilderLightDir = normalizeLight({ x: -0.55, y: 0.62, z: 0.72 });

function normalizeLight(light: BuilderLightDir): BuilderLightDir {
  const length = Math.hypot(light.x, light.y, light.z) || 1;
  return { x: light.x / length, y: light.y / length, z: light.z / length };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function BuilderFolioVisual({
  bot,
  detail,
  reducedMotion,
  mode,
  onModeChange,
  designSpec = null,
}: {
  bot: BestiaryBot;
  detail: FolioDetailResolution;
  reducedMotion: boolean;
  mode: BuilderDetailMode;
  onModeChange: (mode: BuilderDetailMode) => void;
  designSpec?: BotDesignSpec | null;
}) {
  const uid = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const ancestorStatic = useAncestorStatic(rootRef);
  const view = spritePresentation(bot);
  const [webglOk, setWebglOk] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [lightDir, setLightDir] = useState<BuilderLightDir>(DEFAULT_LIGHT);
  const grayscale = bot.effective_status === 'stale' || bot.effective_status === 'offline' || bot.freshness === 'stale' || bot.freshness === 'offline';
  const tintStrength = folioTintStrength(bot, designSpec);
  const palette = designSpec?.palette ?? null;
  const finish = designSpec?.finish ?? null;
  const frozen = reducedMotion || ancestorStatic || view.frozen;
  const activeMode: BuilderDetailMode = !webglOk || loadFailed ? 'pixel' : mode;
  const showCanvas = activeMode !== 'pixel';
  const handleCanvasError = useCallback(() => {
    setLoadFailed(true);
    onModeChange('pixel');
  }, [onModeChange]);

  useEffect(() => {
    setWebglOk(detectWebGL());
  }, []);

  useEffect(() => {
    setLoadFailed(false);
  }, [bot.bot_id, detail.modelUrl]);

  const lightLabel = useMemo(() => {
    const azimuth = Math.round((Math.atan2(lightDir.x, lightDir.z) * 180) / Math.PI);
    const elevation = Math.round((Math.asin(clamp(lightDir.y, -1, 1)) * 180) / Math.PI);
    return `Light ${azimuth}°, ${elevation}°`;
  }, [lightDir]);

  if (!showsFolioDetailToggle(bot)) return null;

  const selectMode = (next: BuilderDetailMode) => {
    if (next !== 'pixel' && (!webglOk || loadFailed || !detectWebGL())) {
      setWebglOk(false);
      onModeChange('pixel');
      return;
    }
    onModeChange(next);
  };

  const nudgeLight = (dx: number, dy: number) => {
    setLightDir((current) =>
      normalizeLight({
        x: clamp(current.x + dx, -0.95, 0.95),
        y: clamp(current.y + dy, -0.2, 0.95),
        z: current.z,
      }),
    );
  };

  const onToggleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = BUILDER_DETAIL_MODES.indexOf(activeMode);
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      selectMode(BUILDER_DETAIL_MODES[(index + 1) % BUILDER_DETAIL_MODES.length]);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      selectMode(BUILDER_DETAIL_MODES[(index + BUILDER_DETAIL_MODES.length - 1) % BUILDER_DETAIL_MODES.length]);
    }
  };

  const onCanvasKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (activeMode !== 'relit' || frozen) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      nudgeLight(-0.12, 0);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      nudgeLight(0.12, 0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      nudgeLight(0, 0.12);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      nudgeLight(0, -0.12);
    }
  };

  return (
    <div
      ref={rootRef}
      className="bestiary-builder-visual"
      data-testid="builder-folio-visual"
      data-mode={activeMode}
      data-design={detail.kind === 'bot' ? detail.slug : 'builder'}
      data-tint={tintStrength === 0 ? '0' : '1'}
      data-frozen={frozen ? '' : undefined}
      data-faded={grayscale ? '' : undefined}
    >
      <div
        className="bestiary-builder-toggle"
        role="radiogroup"
        aria-label="Folio visual"
        onKeyDown={onToggleKeyDown}
      >
        {BUILDER_DETAIL_MODES.map((item) => (
          <button
            key={item}
            type="button"
            role="radio"
            className="bestiary-button bestiary-button-small"
            aria-checked={activeMode === item}
            data-testid={'builder-visual-' + item}
            onClick={() => selectMode(item)}
          >
            {MODE_LABEL[item]}
          </button>
        ))}
      </div>
      {showCanvas ? (
        <div className="bestiary-builder-stage" data-faded={grayscale ? '' : undefined}>
          <div
            className="bestiary-builder-canvas"
            tabIndex={0}
            role="img"
            aria-labelledby={uid + '-label'}
            data-testid="builder-detail-canvas"
            onKeyDown={onCanvasKeyDown}
            onPointerMove={(event) => {
              if (activeMode !== 'relit' || frozen) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
              const y = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
              setLightDir(normalizeLight({ x, y, z: 0.85 }));
            }}
            onPointerLeave={() => {
              if (activeMode === 'relit' && !frozen) setLightDir(DEFAULT_LIGHT);
            }}
          >
            <BuilderDetailCanvas
              key={detail.modelUrl}
              detail={detail}
              mode={activeMode}
              state={view.state as AgentSpriteState}
              frozen={frozen}
              grayscale={grayscale}
              lightDir={lightDir}
              tintStrength={tintStrength}
              palette={palette}
              finish={finish}
              onError={handleCanvasError}
            />
          </div>
          <p id={uid + '-label'} className="bestiary-builder-state" data-testid="builder-detail-state">
            {view.label}
            {frozen ? ' · frozen' : ''}
          </p>
          {activeMode === 'relit' ? (
            <div className="bestiary-builder-light" role="group" aria-label="Relighting angle">
              <button type="button" className="bestiary-button bestiary-button-small" onClick={() => nudgeLight(-0.12, 0)}>
                Light left
              </button>
              <button type="button" className="bestiary-button bestiary-button-small" onClick={() => nudgeLight(0.12, 0)}>
                Light right
              </button>
              <button type="button" className="bestiary-button bestiary-button-small" onClick={() => nudgeLight(0, 0.12)}>
                Light up
              </button>
              <button type="button" className="bestiary-button bestiary-button-small" onClick={() => nudgeLight(0, -0.12)}>
                Light down
              </button>
              <span className="bestiary-mono bestiary-muted">{lightLabel}</span>
            </div>
          ) : null}
        </div>
      ) : loadFailed || !webglOk ? (
        <p className="bestiary-muted" role="status">
          Relit and 3D visuals are unavailable. Showing the pixel sprite.
        </p>
      ) : null}
    </div>
  );
}
