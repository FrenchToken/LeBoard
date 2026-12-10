import { charsOver } from '../../shared/answer-limits';
import { useI18n } from '../i18n';

/** #491: shown under a box when the text is longer than the server takes. Never a silent cut. Reserve nothing: it appears only when needed. */
export function OverLimit({ text, max, className = '' }: { text: string | null | undefined; max: number; className?: string }) {
  const { t } = useI18n();
  const over = charsOver(text, max);
  return over ? <p className={`over-limit ${className}`.trim()} role="alert" data-over-limit={over}>{t.common.overLimit(over, max)}</p> : null;
}
