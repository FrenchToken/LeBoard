// Synthetic fixture for selection privacy and explicit select commits.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CatalogueEntry } from '../../shared/catalogue';
import { setPrivateWords } from '../../shared/private-text';
import { I18nProvider } from '../../src/i18n';
import { PrivacyProvider, usePrivacy } from '../../src/lib/privacy';
import { DEFAULT_LIBRARY_DISPLAY } from '../../src/lib/libraryDisplay';
import { LibraryTable } from '../../src/components/LibraryTable';
import { Select } from '../../src/components/Select';
import '../../src/styles/system/tokens.css';
import '../../src/styles/app.css';
import '../../src/styles/system/components.css';
setPrivateWords({ words: ['Bluefin'], phrases: [], allow: [] });
function Fixture() {
  const [rows, setRows] = useState<CatalogueEntry[]>([]);
  const [display, setDisplay] = useState({ ...DEFAULT_LIBRARY_DISPLAY, mode: new URLSearchParams(location.search).get('mode') === 'groups' ? 'groups' as const : 'table' as const });
  const [value, setValue] = useState('a'), [changes, setChanges] = useState(0);
  const privacy = usePrivacy();
  useEffect(() => { void fetch('/api/catalogue').then(response => response.json()).then(data => setRows(data.entries.map((entry: CatalogueEntry) =>
    new URLSearchParams(location.search).has('flag') && entry.id === 'review-private' ? { ...entry, private: true } : entry))); }, []);
  return <main style={{ padding: 24 }}>
    <button type="button" onClick={privacy.toggle}>Toggle private pages</button>
    <LibraryTable rows={rows} display={display} onDisplay={patch => setDisplay(old => ({ ...old, ...patch }))} query="" opened={null} leadName={() => 'Synthetic author'} />
    <label>Sample setting<Select value={value} onChange={event => { setValue(event.target.value); setChanges(old => old + 1); }}>
      <option value="a">Alpha</option><option value="b" disabled>Beta</option><option value="c">Cedar</option><option value="d">Delta</option>
    </Select></label><output data-setting>{value}</output><output data-changes>{changes}</output>
    <button type="button">Outside</button>
  </main>;
}
createRoot(document.getElementById('root')!).render(<I18nProvider><PrivacyProvider><Fixture /></PrivacyProvider></I18nProvider>);
