import { noteThreadUrl, type FromNote } from '../../shared/page-notes';
import { useI18n } from '../i18n';
import { Link } from '../router';

export function ThreadSourceLink({ note }: { note: FromNote | undefined }) {
  const { t } = useI18n();
  return note ? <Link className="thread-source-link" to={noteThreadUrl(note)}>{t.pageNotes.thread.backToThread}</Link> : null;
}
