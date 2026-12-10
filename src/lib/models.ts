/** A model ID as people say it: "claude-opus-5-5" reads "Opus 5.5", "gpt-6.1-sol" reads "GPT-6.1 Sol". Unknown IDs stay as written. */
export function modelLabel(id: string | null | undefined): string | null {
  if (!id) return null;
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id);
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
  const gpt = /^gpt-(\d+(?:\.\d+)?)(?:-([a-z]+))?$/.exec(id);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2][0].toUpperCase()}${gpt[2].slice(1)}` : ''}`;
  return id;
}
