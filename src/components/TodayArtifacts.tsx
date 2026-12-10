import { useCatalogue } from '../lib/catalogue';
import { readingHead } from '../lib/catalogueList';
import { useI18n } from '../i18n';
import { CatalogueRow, RowMeta, useDayName } from './CatalogueRow';

/** A bounded reading head. Today itself keeps one insertion point for this section. */
export function TodayArtifacts({ now }: { now: number }) {
  const catalogue = useCatalogue();
  const { t } = useI18n();
  const day = useDayName(now);
  const rows = readingHead(catalogue.data?.entries ?? []);
  if (!rows.length) return null;
  return <section className="tv2__part today-artifacts" aria-labelledby="h-read-next">
    <h2 id="h-read-next" className="tv2__h2">{t.catalogue.nextLabel}</h2>
    <ul className="today-artifacts__rows">{rows.map(entry => <CatalogueRow key={entry.key} entry={entry}
      meta={<RowMeta entry={entry} day={day(entry.at)} />} />)}</ul>
  </section>;
}
