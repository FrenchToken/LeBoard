import { useAttention, useAttentionPolling } from '../lib/attention';
import { Link, paths } from '../router';
import { PrivateRows } from '../components/PrivateRows';
import { CardContent } from '../components/DecisionCard';
/** A read of saved answers, not a second decision store or a competence score. */
export function DecisionLog() {
  const { requests } = useAttention(); useAttentionPolling();
  const records = requests.filter(r => r.answer?.decision).sort((a,b) => b.answer!.savedAt.localeCompare(a.answer!.savedAt));
  return <section className="view view--scroll decision-log"><header><Link to={paths.library()}>Library</Link><h1>Decision log</h1></header>
    {!records.length && <p>No decisions saved yet.</p>}
    <PrivateRows items={records} fields={r => [r]}>{r => { const record=r.answer!.decision!, options=r.document?.options; return <article key={r.id}>
      <h2>{r.document?.title}</h2><p>{record.scenario}</p><p>You chose {options?.find(o=>o.id===r.answer!.choice)?.label ?? 'a written answer'} · {r.answer!.savedAt.slice(0,10)}</p>
      {r.answer!.text && <p>{r.answer!.text}</p>}<details><summary>Evidence and agent’s view</summary><p>Agent: {options?.find(o=>o.id===record.agentPick)?.label}. {record.agentReason}</p>
        <p>{record.pickedBeforeReveal ? 'Chosen before revealing the agent’s view.' : record.revealed ? 'Agent’s view opened before sending.' : 'Agent’s view stayed sealed.'}</p>
        <p>Opened before the choice: {record.openedBeforeChoice.map(id=>r.document?.decision?.lenses.find(l=>l.id===id)?.title ?? id).join(', ') || 'None'}</p>
        {!!record.references.length && <CardContent blocks={[{ type:'references', items:record.references }]} />}
      </details><Link to={paths.inbox(r.id,'?tab=answered')}>Open the answered card</Link>
    </article>; }}</PrivateRows>
  </section>;
}
