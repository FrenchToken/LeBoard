import { useState } from 'react';
import type { TeamNode, AgentAppearance as Appearance } from '../../../shared/agents-team';
import { AgentCharacter, CHARACTER_COLOURS } from './AgentCharacter';
import { nodeName, useTeam, useTeamWords } from './TeamContext';
import { Dialog } from '../Dialog';
import { Select } from '../Select';
import { api } from '../../api';
import { refreshMainAgents, moveMainAgent, removeMainAgent } from '../../lib/mainAgents';
import { isObserver } from '../../lib/uiTelemetry';

export function AgentAppearance({ node, onClose }: { node: TeamNode; onClose: () => void }) {
  const team = useTeam(), { fr } = useTeamWords();
  const [name, setName] = useState(nodeName(node)), [look, setLook] = useState(node.appearance);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function arrange(action: 'up' | 'down' | 'remove') {
    if (!node.mainId || busy || isObserver()) return;
    setBusy(true); setError('');
    const result = await (action === 'remove' ? removeMainAgent(node.mainId) : moveMainAgent(node.mainId, action === 'up' ? -1 : 1));
    setBusy(false); team?.refresh();
    if (!result.ok) setError(fr ? 'Modification non enregistrée.' : 'Change not saved.');
    else if (action === 'remove') onClose();
  }
  async function save() {
    if (!node.mainId || !team?.data || busy || isObserver()) return;
    setBusy(true); setError('');
    try { await api.agentAppearance(node.mainId, { ...look, label: name.trim(), requestId: crypto.randomUUID(), expectedVersion: team.data.directory.version }); await refreshMainAgents(); team.refresh(); onClose(); }
    catch { setError(fr ? 'Modification non enregistrée. Rechargez puis réessayez.' : 'The change was not saved. Refresh and try again.'); team.refresh(); }
    finally { setBusy(false); }
  }
  return <Dialog open title={fr ? 'Nom et apparence' : 'Name and appearance'} onClose={onClose}>
    <form className="crew-appearance" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="dialog__body"><AgentCharacter appearance={look} family={team?.data?.family} size={96} />
        <label>{fr ? 'Nom' : 'Name'}<input value={name} maxLength={180} onChange={event => setName(event.target.value)} required /></label>
        <fieldset><legend>{fr ? 'Couleur' : 'Colour'}</legend><div className="crew-swatches">{Object.entries(CHARACTER_COLOURS).map(([colour, hex]) => <button key={colour} type="button" aria-label={colour} aria-pressed={look.colour === colour} onClick={() => setLook({ ...look, colour: colour as Appearance['colour'] })}><span style={{ backgroundColor: hex }} />{colour}</button>)}</div></fieldset>
        <label>{fr ? 'Accessoire' : 'Accessory'}<Select value={look.accessory} onChange={event => setLook({ ...look, accessory: event.target.value as Appearance['accessory'] })}>
          <option value="headset">{fr ? 'Casque' : 'Headset'}</option><option value="book">{fr ? 'Marque-page' : 'Bookmark'}</option><option value="whistle">{fr ? 'Sifflet' : 'Whistle'}</option><option value="none">{fr ? 'Aucun' : 'None'}</option>
        </Select></label>
        <label>{fr ? 'Style des personnages (tous les agents)' : 'Character style (all agents)'}<Select aria-label={fr ? 'Style des personnages' : 'Character style'} value={team?.data?.family ?? 'tiles'} disabled={!team?.data || isObserver() || busy} onChange={event => {
          if (!team?.data) return;
          setBusy(true); setError('');
          void api.characterFamily({ family: event.target.value as 'tiles' | 'drops', expectedVersion: team.data.directory.version, requestId: crypto.randomUUID() })
            .then(() => { team.refresh(); void refreshMainAgents(); }).catch(() => { setError(fr ? 'Modification non enregistrée.' : 'Change not saved.'); team.refresh(); }).finally(() => setBusy(false));
        }}><option value="tiles">Tiles</option><option value="drops">Drops</option></Select></label>
        <div className="team-inline-actions">
          <button type="button" disabled={busy || isObserver() || team?.data?.directory.entries[0]?.id === node.mainId} onClick={() => void arrange('up')}>{fr ? 'Monter' : 'Move up'}</button>
          <button type="button" disabled={busy || isObserver() || team?.data?.directory.entries.at(-1)?.id === node.mainId} onClick={() => void arrange('down')}>{fr ? 'Descendre' : 'Move down'}</button>
          {team?.data?.directory.entries.find(entry => entry.id === node.mainId)?.removable ? <button type="button" disabled={busy || isObserver()} onClick={() => void arrange('remove')}>{fr ? 'Retirer des agents permanents' : 'Remove from always-on agents'}</button> : null}
        </div>{error ? <p role="alert">{error}</p> : null}
      </div><footer className="dialog__foot"><button className="btn btn--secondary" type="button" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button><button className="btn btn--primary" disabled={busy || !name.trim() || isObserver()}>{fr ? 'Enregistrer' : 'Save'}</button></footer>
    </form>
  </Dialog>;
}
