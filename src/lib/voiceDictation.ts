/** The small subset of the browser's Web Speech API used by note composers. */
interface Recognition {
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionConstructor = new () => Recognition;
export function speechRecognition(): RecognitionConstructor | undefined {
  if (typeof window === 'undefined') return;
  const browser = window as Window & { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export function dictationLocale(boardLocale: string, languages: readonly string[]): string {
  const french = /^fr(?:-|$)/i.test(boardLocale);
  return languages.find(lang => (french ? /^fr-/i : /^en-/i).test(lang)) ?? (french ? 'fr-FR' : 'en-US');
}

export function appendDictation(text: string, transcript: string, limit: number): string {
  const spoken = transcript.trim();
  const separator = text && !/\s$/.test(text) ? ' ' : '';
  return spoken && text.length + separator.length < limit ? text + (separator + spoken).slice(0, limit - text.length) : text;
}
