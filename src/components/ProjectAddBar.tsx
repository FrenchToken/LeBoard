import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useNow } from '../lib/hooks';
import { requestId } from '../lib/uuid';
import { parseWorkCapture } from '../lib/workPage';
import { useUi } from '../state/ui';

/*
 * #275: he adds a note, a file, a photo, a link or a to-do himself: no agent runs. Each kind goes to the store agents
 * already read (`board_project get`): a note to the page's notes, a file or a photo to the Board's data folder with a
 * file link, a link to the project's links, a to-do to his To-dos.
 * #286 (his choice, "Drop anywhere + small +"): a small "+" in the header opens the input with its kinds; typing
 * /file or /photo opens the file picker; a file or a photo dropped anywhere on the project page is added.
 */

export type AddKind = 'note' | 'file' | 'photo' | 'link' | 'todo';
const KINDS: AddKind[] = ['note', 'file', 'photo', 'link', 'todo'];
const MAX_BYTES = 10 * 1024 * 1024;
const PHOTO = /^image\/(png|jpeg|gif|webp)$/;
/** The first http(s) address in the text, and the words around it as its name. */
export function splitLink(text: string): { url: string; title: string } | null {
  const match = /https?:\/\/\S+/.exec(text);
  if (!match) return null;
  try { new URL(match[0]); } catch { return null; }
  return { url: match[0], title: text.replace(match[0], '').replace(/\s+/g, ' ').replace(/^[\s:·–-]+|[\s:·–-]+$/g, '') };
}
/** `/file` or `/photo` typed alone opens the picker for that kind. */
export const slashKind = (text: string): 'file' | 'photo' | null => {
  const match = /^\/(file|photo)$/i.exec(text.trim());
  return match ? (match[1].toLowerCase() as 'file' | 'photo') : null;
};

const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

type Problem = 'tooBig' | 'notImage' | 'failed';
/** One file to the project's upload folder, linked to the project. A dropped image is a photo. */
async function uploadProjectFile(projectId: string, file: File, kind: 'file' | 'photo', title?: string): Promise<Problem | null> {
  if (file.size > MAX_BYTES) return 'tooBig';
  if (kind === 'photo' && !PHOTO.test(file.type)) return 'notImage';
  try {
    await api.uploadToProject(projectId, { kind, name: file.name, mediaType: file.type || 'application/octet-stream', data: await base64(file),
      ...(title ? { title } : {}), requestId: requestId() });
    return null;
  } catch (error) {
    return error instanceof ApiFailure && error.code === 'PROJECT_UPLOAD_NOT_IMAGE' ? 'notImage' : 'failed';
  }
}

/** The small "+" in the project header and the input it opens, with its five kinds. */
export function ProjectAdd({ projectId, onAdded }: { projectId: string; onAdded: (kind: AddKind) => void }) {
  const P = useI18n().t.planPage, A = P.addBar;
  const now = new Date(useNow()).toISOString();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<AddKind>('note');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // One line under the input, always the same height: the hint, then what happened.
  const [status, setStatus] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback((focus: boolean) => { setOpen(false); setStatus(null); if (focus) trigger.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(false); };
    // Esc closes it wherever the focus is (after the file picker, the focus is on the page).
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(true); } };
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', key); };
  }, [open, close]);
  const done = (added: AddKind) => {
    setText('');
    setStatus({ tone: 'ok', text: A.added(A.kinds[added]) });
    onAdded(added);
  };
  async function upload(file: File, as: 'file' | 'photo') {
    setBusy(true);
    const problem = await uploadProjectFile(projectId, file, as, text.trim() || undefined);
    setBusy(false);
    if (problem) setStatus({ tone: 'bad', text: A[problem] });
    else done(as);
  }
  function pick(as: 'file' | 'photo') {
    setKind(as);
    if (picker.current) picker.current.accept = as === 'photo' ? 'image/png,image/jpeg,image/gif,image/webp' : '';
    picker.current?.click();
  }
  async function add() {
    if (busy) return;
    const slash = slashKind(text);
    if (slash) { setText(''); pick(slash); return; }
    if (kind === 'file' || kind === 'photo') { pick(kind); return; }
    const value = text.trim();
    if (!value) { input.current?.focus(); return; }
    setBusy(true);
    try {
      if (kind === 'note') await api.addPlanNote(projectId, value, requestId());
      else if (kind === 'link') {
        const link = splitLink(value);
        if (!link) { setStatus({ tone: 'bad', text: A.badLink }); return; }
        await api.linkWorkProject(projectId, { kind: 'url', ref: link.url, ...(link.title ? { title: link.title.slice(0, 180) } : {}), requestId: requestId() });
      } else {
        const parsed = parseWorkCapture(value, now);
        await api.workBoardTodo({ action: 'create', requestId: requestId(), title: (parsed.title || value).slice(0, 600), due: parsed.invalid ? null : parsed.due, projectId });
      }
      done(kind);
    } catch { setStatus({ tone: 'bad', text: A.failed }); }
    finally { setBusy(false); }
  }
  const picking = kind === 'file' || kind === 'photo';
  return (
    <div className="pl-addwrap" ref={root}>
      <button ref={trigger} type="button" className="ph-btn pl-addbtn" aria-expanded={open} aria-haspopup="dialog" aria-label={A.label} title={A.label}
        onClick={() => { if (open) close(false); else { setOpen(true); setStatus(null); } }}>
        <Plus size={16} aria-hidden="true" /><span>{A.open}</span>
      </button>
      {open && (
        <div className="pl-add" data-add-kind={kind} role="dialog" aria-label={A.label}>
          <form className="pl-add__bar" aria-label={A.label} onSubmit={event => { event.preventDefault(); void add(); }}>
            <input ref={input} className="pl-add__in" aria-label={A.label} value={text} maxLength={4000} disabled={busy}
              placeholder={picking ? A.titleFor : A.placeholder}
              onChange={event => {
                const value = event.target.value;
                setStatus(null);
                // Typing /file or /photo opens the picker at once (the key press lets the page open it).
                const slash = slashKind(value);
                if (slash) { setText(''); pick(slash); return; }
                setText(value);
              }} />
            <button type="submit" className="pl-btn pl-btn--primary pl-add__go" disabled={busy || (!picking && !text.trim())}>{picking ? A.choose[kind] : A.add}</button>
            <button type="button" className="pl-add__x" aria-label={A.close} title={A.close} onClick={() => close(true)}><X size={16} aria-hidden="true" /></button>
            <input ref={picker} type="file" hidden data-add-picker=""
              onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file, kind === 'photo' ? 'photo' : 'file'); }} />
          </form>
          <span className="pl-add__kinds" role="radiogroup" aria-label={A.label}>
            {KINDS.map(item => (
              <button key={item} type="button" role="radio" aria-checked={kind === item} className={`pl-add__k${kind === item ? ' is-on' : ''}`} data-kind={item}
                onClick={() => { setKind(item); setStatus(null); input.current?.focus({ preventScroll: true }); }}>{A.kinds[item]}</button>
            ))}
          </span>
          <p className={`pl-add__hint${status ? ` is-${status.tone}` : ''}`} role="status">{status?.text ?? A.slash}</p>
        </div>
      )}
    </div>
  );
}

/**
 * #286: a file or a photo dropped anywhere on the window while the project page is open is added to the project.
 * The overlay is fixed and lets events through, so nothing under it moves. A drop never opens the file in the tab.
 */
export function ProjectDrop({ projectId, onAdded }: { projectId: string; onAdded: (kind: AddKind) => void }) {
  const A = useI18n().t.planPage.addBar;
  const { notify } = useUi();
  const [over, setOver] = useState(false);
  const latest = useRef({ projectId, onAdded, notify, A });
  latest.current = { projectId, onAdded, notify, A };
  useEffect(() => {
    let depth = 0;
    const files = (event: DragEvent) => !!event.dataTransfer && [...event.dataTransfer.types].includes('Files');
    const enter = (event: DragEvent) => { if (!files(event)) return; event.preventDefault(); depth++; setOver(true); };
    const hover = (event: DragEvent) => { if (!files(event)) return; event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; };
    const leave = (event: DragEvent) => { if (!files(event)) return; depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const drop = (event: DragEvent) => {
      if (!files(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      const { projectId: id, notify: say, A: words } = latest.current;
      for (const file of [...event.dataTransfer!.files]) {
        const kind = PHOTO.test(file.type) ? 'photo' : 'file';
        void uploadProjectFile(id, file, kind).then(problem => {
          if (problem) say({ tone: 'danger', title: `${file.name}: ${words[problem]}` });
          else { say({ tone: 'success', title: words.dropped(file.name) }); latest.current.onAdded(kind); }
        });
      }
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', hover);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragover', hover); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, []);
  if (!over) return null;
  return (
    <div className="pl-drop" aria-hidden="true" data-drop-overlay="">
      <div className="pl-drop__box"><b>{A.drop}</b><span>{A.dropSub}</span></div>
    </div>
  );
}
