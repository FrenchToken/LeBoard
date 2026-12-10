import { createContext, type ReactNode } from 'react';
import { usePrivateText } from './privacy';

/*
 * Today's scope of the privacy gate (3/11). Every row asks usePrivateRow with all its strings.
 * Shared rows keep the same gate outside Today (Calendar and role pages). The reveal is the Board's one choice
 * (lib/privacy): remembered by this browser, never for an observer.
 */

const Scope = createContext(false);

export function TodayPrivacyProvider({ children }: { children: ReactNode }) {
  return <Scope.Provider value={true}>{children}</Scope.Provider>;
}

/** `masked`: show the placeholder and no field, no href, no title of this row. `private`: the row names the private topic. */
export function usePrivateRow(fields: unknown[]): { masked: boolean; private: boolean } {
  const gate = usePrivateText(fields);
  return gate;
}
