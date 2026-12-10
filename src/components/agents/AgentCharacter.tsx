import type { CSSProperties } from 'react';
import type { AgentAppearance, CharacterFamily, TeamState } from '../../../shared/agents-team';
import '../../styles/agent-characters.css';

export const CHARACTER_COLOURS = { rose: '#c8adbc', blue: '#abc2d3', oat: '#c9bd95', lilac: '#beb1d0', clay: '#cfb09d' };

/**
 * Precision hardware telemetry node glyph (replaces cartoon blobs while preserving the
 * component signature for Rooms, Work, InboxDone, WorkItem, AgentWorkspace, TeamTiles, and AgentsMap).
 * - `tiles`: anodized square telemetry module
 * - `drops`: precision circular instrument dial
 * - `helper`: compact sub-agent diamond node
 */
export function AgentCharacter({ appearance, family = 'tiles', state = 'ready', size = 64, helper = false, label }: {
  appearance: AgentAppearance; family?: CharacterFamily; state?: TeamState; size?: number; helper?: boolean; label?: string;
}) {
  const working = state === 'working';
  const waiting = state === 'waiting';
  const failed = state === 'failed';
  const away = state === 'elsewhere';
  const asleep = state === 'off';

  return (
    <span
      className={`agent-character agent-glyph state-${state} family-${family}${helper ? ' is-helper' : ''}`}
      style={{ '--coat': CHARACTER_COLOURS[appearance.colour], '--character-size': `${size}px` } as CSSProperties}
    >
      <svg width={size} height={size} viewBox="0 0 100 100" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
        <g className="glyph-chassis">
          {helper ? (
            <>
              <polygon className="glyph-shell" points="50,12 88,50 50,88 12,50" />
              <polygon className="glyph-inner" points="50,24 76,50 50,76 24,50" />
            </>
          ) : family === 'drops' ? (
            <>
              <circle className="glyph-shell" cx="50" cy="50" r="38" />
              <circle className="glyph-inner" cx="50" cy="50" r="28" />
              <path className="glyph-ticks" d="M50 15 V20 M50 80 V85 M15 50 H20 M80 50 H85" />
            </>
          ) : (
            <>
              <rect className="glyph-shell" x="14" y="14" width="72" height="72" rx="20" />
              <rect className="glyph-inner" x="24" y="24" width="52" height="52" rx="12" />
              <circle className="glyph-rivet" cx="23" cy="23" r="1.8" />
              <circle className="glyph-rivet" cx="77" cy="23" r="1.8" />
              <circle className="glyph-rivet" cx="23" cy="77" r="1.8" />
              <circle className="glyph-rivet" cx="77" cy="77" r="1.8" />
            </>
          )}

          {/* Role capability reticle */}
          {!helper && appearance.accessory === 'whistle' && (
            <path className="glyph-reticle" d="M38 56 L50 38 L62 56 M44 58 H56" />
          )}
          {!helper && appearance.accessory === 'book' && (
            <path className="glyph-reticle" d="M36 40 H64 M36 50 H58 M36 60 H52" />
          )}
          {!helper && appearance.accessory === 'headset' && (
            <path className="glyph-reticle" d="M36 52 A14 14 0 0 1 64 52 M42 52 A8 8 0 0 1 58 52 M50 56 V62" />
          )}
          {(helper || appearance.accessory === 'none') && (
            <circle className="glyph-core" cx="50" cy="50" r={helper ? 7 : 6} />
          )}

          {/* Evidenced state telemetry overlay */}
          {working && (
            <circle className="glyph-orbit" cx="50" cy="50" r="43" pathLength="100" strokeDasharray="28 72" />
          )}
          {waiting && (
            <rect className="glyph-alert-ring" x="10" y="10" width="80" height="80" rx={family === 'drops' ? 40 : 24} />
          )}
          {failed && (
            <path className="glyph-fault" d="M68 18 L82 32 M82 18 L68 32" />
          )}
          {!asleep && !away && (
            <circle className="glyph-led" cx="77" cy="23" r="6" />
          )}
        </g>
      </svg>
    </span>
  );
}
