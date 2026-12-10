import { useStoredChoice } from './hooks';
import { morph } from './motion';

/** A page view changes the Board's saved display, using the shared transition. */
export function usePageView<T extends string>(key: string, choices: readonly T[], initial: T): [T, (value: T) => void] {
  const [value, setValue] = useStoredChoice(key, initial, choices);
  return [value, next => morph(() => setValue(next))];
}
