import { useState } from 'react';
import { SlidersHorizontal, Keyboard } from 'lucide-react';
import { useI18n } from '../i18n';
import { useShape } from '../lib/display';
import { useUiSound } from '../lib/uiSound';
import { TOOL_CALL_MODES, useToolCalls } from '../lib/toolCalls';
import type { ThemePreference } from '../lib/theme';
import { Dialog } from './Dialog';
import { Segmented } from './System';

export function DisplayMenu({ theme, setTheme, onShortcuts }: { theme: ThemePreference; setTheme: (theme: ThemePreference) => void; onShortcuts: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [shape, setShape] = useShape();
  const [toolCalls, setToolCalls] = useToolCalls();
  const [sound, setSound] = useUiSound();
  return <>
    <button type="button" className="shell-display" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <SlidersHorizontal size={17} aria-hidden="true" /><span>{t.display.label}</span>
    </button>
    <Dialog open={open} onClose={() => setOpen(false)} title={t.display.label} size="sm">
      <div className="display-menu">
        <Segmented label={t.display.style} value={shape} onChange={setShape} options={[{ value: 'square', label: t.display.gentle }, { value: 'sharp', label: t.display.sharp }, { value: 'soft', label: t.display.soft }]} />
        <Segmented label={t.theme.label} value={theme} onChange={setTheme} options={(['system', 'light', 'dark'] as const).map(value => ({ value, label: t.theme[value] }))} />
        {/* #471: how much of an agent's work a chat shows. */}
        <div className="display-menu__group" data-tool-calls>
          <p className="display-menu__label">{t.display.toolCalls}</p>
          <Segmented label={t.display.toolCalls} value={toolCalls} onChange={setToolCalls} options={TOOL_CALL_MODES.map(value => ({ value, label: t.display.toolCallModes[value] }))} />
          <p className="display-menu__hint">{t.display.toolCallsHint}</p>
        </div>
        <div className="display-menu__group" data-ui-sound>
          <p className="display-menu__label">{t.display.sound}</p>
          <Segmented label={t.display.sound} value={sound ? 'on' : 'off'} onChange={v => setSound(v === 'on')} options={[{ value: 'on', label: t.display.soundOn }, { value: 'off', label: t.display.soundOff }]} />
          <p className="display-menu__hint">{t.display.soundHint}</p>
        </div>
        <button type="button" className="btn btn--ghost" onClick={() => { setOpen(false); onShortcuts(); }}><Keyboard size={17} aria-hidden="true" />{t.display.shortcuts}<kbd>?</kbd></button>
      </div>
    </Dialog>
  </>;
}

export function ShortcutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const rows = [['⌘ / Ctrl K', t.display.search], ['⌥ Space', fr ? 'Clicky voix & Spotlight' : 'Clicky voice & Spotlight'],
    ['⌘ / Ctrl J', fr ? 'Agents & chat latéral' : 'Agents & side chat'], ['G T', t.nav.today], ['G W', t.display.work], ['G I', t.attention.nav],
    ['G N', t.nav.notes], ['G L', t.display.library], ['G A', t.nav.learn], ['G C', t.nav.calendar], ['J / K · ↑ / ↓', t.display.move],
    ['Enter', t.display.open], ['Esc', t.display.close], ['← / →', t.display.resize], ['?', t.display.help]];
  return <Dialog open={open} onClose={onClose} title={t.display.shortcuts}>
    <dl className="shortcut-sheet">{rows.map(([key, text]) => <div key={key}><dt>{text}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl>
  </Dialog>;
}
