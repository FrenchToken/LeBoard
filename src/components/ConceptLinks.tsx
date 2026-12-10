import { Lightbulb } from 'lucide-react';
import { Link, paths } from '../router';
import { useI18n, type Messages } from '../i18n';
import { axisLabel, learningAxes } from '../lib/learningAxes';
import type { ApprendreModel, KnowledgeConcept } from '../lib/knowledge';
import '../styles/apprendre.css';

/**
 * The concepts a document or a collection feeds, each a link to its page in
 * Savoir, with its domain: the way from a source, or from a work explanation
 * read in Documents, to his course by concept.
 */
export function ConceptLinks({ title, intro, concepts, model }: { title: string; intro?: string; concepts: KnowledgeConcept[]; model: ApprendreModel }) {
  const { t } = useI18n();
  return (
    <section className="ap-concepts" aria-label={title}>
      <h2 className="asec__title">{title}</h2>
      {intro && <p className="asec__intro">{intro}</p>}
      <ul className="ap-concepts__list">
        {concepts.map(concept => (
          <li key={concept.id}>
            <Link to={paths.savoir(concept.id)} className="ap-concept-link"><Lightbulb size={14} aria-hidden="true" />{concept.title}</Link>
            <span className="ap-concepts__domain">{domainName(model, concept.id, t)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function domainName(model: ApprendreModel, conceptId: string, t: Messages): string {
  const home = model.domains.placeOf.get(conceptId)?.home;
  const axis = home ? learningAxes.axes.find(item => item.id === home) : null;
  return axis ? axisLabel(axis.label, t.locale) : t.apprendre.tree.unsorted;
}
