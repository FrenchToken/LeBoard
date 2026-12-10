 
export function cardOrder<T extends { id: string }>(cardId: string, options: readonly T[]): T[] {
  const weight = (id: string) => {
    let hash = 2166136261;
    for (const char of `${cardId}:${id}`) { hash ^= char.codePointAt(0)!; hash = Math.imul(hash, 16777619); }
    return hash >>> 0;
  };
  return [...options].sort((a, b) => weight(a.id) - weight(b.id) || a.id.localeCompare(b.id));
}
