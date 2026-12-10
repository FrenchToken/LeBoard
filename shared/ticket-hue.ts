/** Ten saturated ticket colours. Only chips and personal sticky paper use them. */
export const TICKET_HUES = [25, 61, 97, 133, 169, 205, 241, 277, 313, 349] as const;
export function nextTicketSlot(number: number, occupied: Iterable<number>): number {
  const used = new Set(occupied), first = ((number % 10) + 10) % 10;
  for (let i = 0; i < 10; i++) if (!used.has((first + i) % 10)) return (first + i) % 10;
  // More than ten open tickets necessarily share a colour; existing slots never move.
  return first;
}
export function chipColours(slot: number | null, dark: boolean) {
  const hue = slot === null ? 0 : TICKET_HUES[slot % 10];
  const saturation = slot === null ? 0 : 80;
  return { background: `hsl(${hue} ${saturation}% ${dark ? 24 : 86}%)`, color: dark ? '#ffffff' : '#171717' };
}
export function paperColour(slot: number | null, dark: boolean) {
  return `hsl(${slot === null ? 0 : TICKET_HUES[slot % 10]} ${slot === null ? 0 : 55}% ${dark ? 15 : 95}%)`;
}
