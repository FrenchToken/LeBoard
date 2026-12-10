import { displayPreferences } from './displayPreferences';
import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
const KEY = 'master-board.theme';

export function readThemePreference(): ThemePreference {
  try {
    const value = displayPreferences.getItem(KEY);
    if (value === 'light' || value === 'dark' || value === 'system') return value;
  } catch { /* Storage can be unavailable. */ }
  return 'system';
}

function resolve(preference: ThemePreference): 'light' | 'dark' {
  if (preference !== 'system') return preference;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(preference: ThemePreference) {
  document.documentElement.dataset.theme = resolve(preference);
}

export function useTheme(): [ThemePreference, (value: ThemePreference) => void] {
  const [preference, setPreference] = useState(readThemePreference);
  useEffect(() => {
    applyTheme(preference);
    if (preference !== 'system') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [preference]);
  const update = useCallback((value: ThemePreference) => {
    try { displayPreferences.setItem(KEY, value); } catch { /* Keep the in-memory choice. */ }
    setPreference(value);
  }, []);
  return [preference, update];
}
