/**
 * A one-line preview of a chat message for a list (Agents tiles, pinned cards).
 * Native command wrappers and system reminders are not words a person wrote: they are removed or folded
 * into a short readable form, such as "/model → claude-fable-5-2". A message with nothing left is not previewed.
 */
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const DROPPED = ['system-reminder', 'command-message', 'local-command-caveat', 'local-command-stderr'];
const tagText = (text: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(text)?.[1]?.replace(ANSI, '').trim() ?? null;

export function previewText(text: string, max = 240): string | null {
  let value = text;
  for (const tag of DROPPED) value = value.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'gi'), ' ');
  const name = tagText(value, 'command-name'), args = tagText(value, 'command-args'), out = tagText(value, 'local-command-stdout');
  if (name !== null || out !== null) {
    const command = name ? `${name.startsWith('/') ? name : `/${name}`}${args ? ` ${args}` : ''}` : '';
    // "Set model to X": the command's result in its shortest form.
    const result = out ? out.replace(/^Set model to\s+/i, '').replace(/\s+/g, ' ') : '';
    const head = command || (out && /^Set model to\s/i.test(out) ? '/model' : '');
    value = value.replace(/<(command-name|command-args|local-command-stdout)>[\s\S]*?<\/\1>/gi, ' ');
    const rest = clean(value);
    const folded = [head, result ? `→ ${result}` : ''].filter(Boolean).join(' ');
    value = [folded, rest].filter(Boolean).join(' · ');
  }
  // Any other wrapper of the same native form (an unclosed or unknown tag) never shows as markup.
  value = clean(value.replace(/<\/?[a-z][\w-]*(?:-[\w-]+)+>/gi, ' '));
  return value ? value.slice(0, max) : null;
}

/** Markdown marks removed, spaces folded. */
function clean(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/\*\*|__|`/g, '').replace(/^\s*(?:#+|>|[-•*])\s+/gm, '').replace(ANSI, '').replace(/\s+/g, ' ').trim();
}

/** True when a message is only the output of a native command, such as the stdout of `/model`. */
export const isCommandOutput = (text: string) => /^\s*<local-command-stdout>[\s\S]*<\/local-command-stdout>\s*$/i.test(text);
export const isCommand = (text: string) => /<command-name>[\s\S]*?<\/command-name>/i.test(text);

/**
 * The messages a list previews, oldest first: a message with nothing readable is skipped, and a command's output
 * right after its command is folded into it ("/model claude-fable-5-2", once).
 */
export function previewable<T extends { text: string }>(messages: readonly T[]): T[] {
  return messages.filter((message, index) => previewText(message.text) !== null && !(isCommandOutput(message.text) && index > 0 && isCommand(messages[index - 1].text)));
}
