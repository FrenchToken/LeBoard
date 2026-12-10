import { en, type Messages } from './en';
/** Synchronous English fallback used in Node/SSR unit tests where main.tsx does not run. */
export const fallbackEn: Messages | null = en;
