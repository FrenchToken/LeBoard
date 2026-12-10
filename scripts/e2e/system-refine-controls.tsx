// Synthetic primitive fixture. Served only by the guarded browser harness.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '../../src/i18n';
import { PrivacyProvider } from '../../src/lib/privacy';
import { setPrivateWords } from '../../shared/private-text';
import { Select } from '../../src/components/Select';
import { PrivateRows } from '../../src/components/PrivateRows';
import { SourceNotice } from '../../src/components/SourceNotice';
import { Dialog } from '../../src/components/Dialog';
import '../../src/styles/system/tokens.css';
import '../../src/styles/app.css';
import '../../src/styles/system/components.css';
setPrivateWords({ words: ['Bluefin'], phrases: [], allow: [] });
function Fixture() {
  const [value, setValue] = useState('a'), [dialog, setDialog] = useState(false);
  const items = ['Public first', 'Bluefin one', 'Bluefin two', 'Public middle', 'Bluefin three', 'Bluefin four'];
  return <main style={{ padding: 24 }}>
    <label>Pick a sample<Select value={value} onChange={event => setValue(event.target.value)}>
      <optgroup label="Samples"><option value="a">Alpha</option><option value="b" disabled>Beta</option><option value="c">Cedar</option><option value="d">Delta</option></optgroup>
      <option value="e">Echo</option><option value="f">Elm</option>
    </Select></label><output>{value}</output><button type="button">Next control</button>
    <button type="button" onClick={() => setDialog(true)}>Open dialog</button>
    <Dialog open={dialog} onClose={() => setDialog(false)} title="Sample dialog"><label>Inside dialog<Select aria-label="Inside dialog" value={value} onChange={event => setValue(event.target.value)}><option value="a">Alpha</option><option value="c">Cedar</option></Select></label></Dialog>
    <textarea aria-label="Sample note" />
    <section data-private-list><PrivateRows items={items} fields={item => [item]}>{item => <p key={item} data-row>{item}</p>}</PrivateRows></section>
    <section data-private-end><PrivateRows items={items} fields={item => [item]} atEnd>{item => <p key={item} data-row>{item}</p>}</PrivateRows></section>
    <SourceNotice count={1} fetchedAt="2026-11-07T19:19:00Z" />
  </main>;
}
createRoot(document.getElementById('root')!).render(<I18nProvider><PrivacyProvider><Fixture /></PrivacyProvider></I18nProvider>);
