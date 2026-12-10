import { useSyncExternalStore } from 'react';
import type { InputRequest } from '../../shared/attention';
import { defaultLensOpen, type DecisionInteraction } from '../../shared/decision-card';
import { isObserver } from './uiTelemetry';
interface View extends DecisionInteraction { open: string[]; hasPicked: boolean }
const views = new Map<string, View>(), listeners = new Set<() => void>();
const key = (r: InputRequest) => `master-board:decision:${r.id}:${r.revision}`;
function read(r: InputRequest): View {
  const k = key(r), old = views.get(k); if (old) return old;
  const open = r.document?.decision?.lenses.filter(l => defaultLensOpen(l.kind)).map(l => l.id) ?? [];
  let initial: View = { open, opened:open, openedBeforeChoice:[], pickedBeforeReveal:false, revealed:false, hasPicked:false };
  try { const stored = JSON.parse(sessionStorage.getItem(k) ?? 'null'); if (stored && Array.isArray(stored.open) && Array.isArray(stored.opened) && Array.isArray(stored.openedBeforeChoice)) initial = stored; } catch { /* Optional storage. */ }
  views.set(k, initial); return initial;
}
function write(r: InputRequest, value: View) {
  views.set(key(r), value);
  if (!isObserver()) try { sessionStorage.setItem(key(r), JSON.stringify(value)); } catch { /* Optional storage. */ }
  listeners.forEach(listener => listener());
}
export function decisionEvidence(r: InputRequest): DecisionInteraction {
  const { opened, openedBeforeChoice, pickedBeforeReveal, revealed } = read(r);
  return { opened, openedBeforeChoice, pickedBeforeReveal, revealed };
}
export function decisionPicked(r: InputRequest) {
  if (isObserver()) return;
  const view = read(r);
  if (!view.hasPicked) write(r, { ...view, hasPicked:true, openedBeforeChoice:[...view.opened], pickedBeforeReveal:!view.revealed });
}
export function useDecisionView(r: InputRequest) {
  const view = useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => read(r), () => read(r));
  return { ...view, toggle: (id: string) => { const open = view.open.includes(id) ? view.open.filter(v => v !== id) : [...view.open,id]; write(r, { ...view, open, opened:[...new Set([...view.opened,...open])] }); },
    all: (everything: boolean) => { const open = r.document!.decision!.lenses.filter(l => everything || defaultLensOpen(l.kind)).map(l => l.id); write(r, { ...view, open, opened:[...new Set([...view.opened,...open])] }); },
    reveal: () => write(r, { ...view, revealed:true }) };
}
