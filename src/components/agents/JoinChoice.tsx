import type { RoomJoin } from '../../../shared/rooms';
import '../../styles/agents-map.css';

/**
 * How one member joins a group: the real agent (default) or a copy (a fork; its main conversation is not changed).
 * A busy real agent stays the real agent: a quiet note says it reads the group after its current turn.
 */
export function JoinChoice({ name, value, onChange, busy, fr, disabled }: {
  name: string; value: RoomJoin; onChange: (value: RoomJoin) => void; busy: boolean; fr: boolean; disabled?: boolean;
}) {
  return <>
    <span className="join-choice map-seg map-seg--small" role="radiogroup" aria-label={`${fr ? 'Rejoint comme' : 'Joins as'} ${name}`}>
      {(['direct', 'fork'] as const).map(option => <button key={option} type="button" role="radio" aria-checked={value === option} disabled={disabled}
        className={value === option ? 'is-on' : ''} onClick={event => { event.preventDefault(); event.stopPropagation(); onChange(option); }}>
        {option === 'direct' ? (fr ? 'Agent réel' : 'Real agent') : (fr ? 'Copie' : 'Copy')}</button>)}
    </span>
    {/* The parent row wraps: the note takes its own line under the row. */}
    {busy && value === 'direct' ? <small className="join-choice__busy">{fr ? 'Occupé : il lira le groupe après son tour en cours' : 'Busy now — it will read the group after its current turn'}</small> : null}
  </>;
}
