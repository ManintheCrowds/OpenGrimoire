import type { CSSProperties } from 'react';

import manifest from '../../../public/sprites/opengrimoire-agent/animation.json';
import './AgentSprite.css';

export type AgentSpriteState = keyof typeof manifest.states;
export type AgentSpriteSize = 32 | 64 | 128;

export interface AgentSpriteProps {
  state: AgentSpriteState;
  /** 64px native size by default; 32px and 128px keep pixel-crisp rendering. */
  size?: AgentSpriteSize;
  /** Visible text. Pass null only when adjacent text already names the state. */
  label?: string | null;
  /** Show the manifest's reduced-motion frame instead of animating. */
  static?: boolean;
  className?: string;
  'data-testid'?: string;
}

export function isAgentSpriteState(value: unknown): value is AgentSpriteState {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(manifest.states, value);
}

export function AgentSprite({
  state,
  size = 64,
  label,
  static: isStatic = false,
  className,
  'data-testid': testId,
}: AgentSpriteProps) {
  const resolved: AgentSpriteState = isAgentSpriteState(state) ? state : 'standby';
  const sprite = manifest.states[resolved];
  const renderedSize: AgentSpriteSize = size === 32 || size === 64 || size === 128 ? size : 64;
  const scale = renderedSize / sprite.frameWidth;
  const width = sprite.frameWidth * scale;
  const height = sprite.frameHeight * scale;
  const visibleLabel = label === undefined ? sprite.label : label;
  const hasVisibleLabel = typeof visibleLabel === 'string' && visibleLabel.trim().length > 0;

  const style = {
    '--agent-sprite-frames': sprite.frames,
    '--agent-sprite-width': `${width}px`,
    '--agent-sprite-height': `${height}px`,
    '--agent-sprite-fps': sprite.fps,
    '--agent-sprite-iterations': sprite.loop ? 'infinite' : '1',
    '--agent-sprite-static-position': `${sprite.reducedMotionFrame === 0 ? 0 : -sprite.reducedMotionFrame * width}px`,
    backgroundImage: `url("/sprites/opengrimoire-agent/${sprite.sheet}")`,
  } as CSSProperties;

  return (
    <span
      className={className ? `agent-sprite-root ${className}` : 'agent-sprite-root'}
      data-sprite-state={resolved}
      data-static={isStatic ? '' : undefined}
      data-testid={testId}
    >
      <span
        // Restart at the first frame when the state changes.
        key={resolved}
        className="agent-sprite"
        style={style}
        {...(hasVisibleLabel
          ? { 'aria-hidden': true as const }
          : { role: 'img', 'aria-label': sprite.ariaLabel })}
      />
      {hasVisibleLabel && <span className="agent-sprite-label">{visibleLabel}</span>}
    </span>
  );
}

export default AgentSprite;
