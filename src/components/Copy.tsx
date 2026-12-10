import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useI18n } from '../i18n';

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

export function CopyButton({ value, label, text }: { value: string; label: string; text?: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 1600);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className={text ? 'btn btn--ghost btn--sm copy' : 'icon-btn icon-btn--sm copy'}
      aria-label={text ? undefined : label}
      title={state === 'done' ? t.common.copied : state === 'failed' ? t.common.copyFailed : label}
      onClick={async () => setState((await copyText(value)) ? 'done' : 'failed')}
    >
      {state === 'done' ? <Check size={14} /> : <Copy size={14} />}
      {text && <span>{state === 'done' ? t.common.copied : text}</span>}
      <span className="sr-only" aria-live="polite">{state === 'done' ? t.common.copied : state === 'failed' ? t.common.copyFailed : ''}</span>
    </button>
  );
}
