import { displayPreferences } from './displayPreferences';
import { useSyncExternalStore } from 'react';
import { morph } from './motion';

export const SHAPES = ['square', 'sharp', 'soft'] as const;
export type Shape = (typeof SHAPES)[number];
export const SHAPE_KEY = 'master-board:shape';
const EVENT = 'master-board:display';
export function readShape(): Shape {
  try { const value = displayPreferences.getItem(SHAPE_KEY); return SHAPES.includes(value as Shape) ? value as Shape : 'square'; }
  catch { return 'square'; }
}
export function applyShape(shape: Shape) {
  document.documentElement.dataset.shape = shape;
  window.dispatchEvent(new Event(EVENT));
}
function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== SHAPE_KEY) return;
    try { if (event.storageArea && event.storageArea !== localStorage) return; } catch { return; }
    applyShape(readShape());
  };
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(EVENT, listener); window.removeEventListener('storage', storage); };
}
const snapshot = (): Shape => { const value = document.documentElement.dataset.shape; return SHAPES.includes(value as Shape) ? value as Shape : 'square'; };
function setShape(value: Shape) {
  try { displayPreferences.setItem(SHAPE_KEY, value); } catch { /* The current window remains usable. */ }
  morph(() => applyShape(value));
}
export function useShape(): [Shape, (shape: Shape) => void] {
  return [useSyncExternalStore(subscribe, snapshot, () => 'square'), setShape];
}
