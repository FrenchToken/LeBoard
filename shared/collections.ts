/**
 * Native La Régie Object / Collection / CRM primitive ("Classe Mère").
 * Polymorphic schema: any CRM, Co-Founder list, Startup tracker, Hiring pipeline,
 * or custom structured table inherits this base contract and can evolve columns,
 * views, row actions, and arbitrary ad-hoc agent properties at runtime.
 */

export type CollectionColumnType =
  | 'text'
  | 'longtext'
  | 'select'
  | 'multiselect'
  | 'number'
  | 'currency'
  | 'checkbox'
  | 'url'
  | 'email'
  | 'date'
  | 'relation';

export type CollectionPreset = 'crm' | 'cofounders' | 'startups' | 'hiring' | 'custom';

export type CollectionViewKind = 'table' | 'board';

export interface CollectionColumn {
  id: string;
  name: string;
  type: CollectionColumnType;
  /** Shown in the compact 1-line table row (false = shown in expanded row detail). */
  visibleInTable: boolean;
  /** Allowed options for select / multiselect (new values can also be added dynamically). */
  options?: string[];
  /** Currency symbol for currency columns (e.g. '€', '$', 'CHF'). */
  currency?: string;
}

export interface CollectionAction {
  id: string;
  label: string;
  kind: 'agent_prompt' | 'set_stage' | 'mark_done';
  /** Prompt template supporting {{title}}, {{stage}}, {{notes}}, and {{fieldId}}. */
  promptTemplate?: string;
  stageValue?: string;
}

export interface CollectionActivity {
  id: string;
  at: string;
  actor: 'user' | 'agent';
  kind: 'note' | 'message' | 'status' | 'enrichment';
  text: string;
}

export interface Collection {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  preset: CollectionPreset;
  projectId: string | null;
  defaultView: CollectionViewKind;
  stageOptions: string[];
  columns: CollectionColumn[];
  actions: CollectionAction[];
  createdAt: string;
  updatedAt: string;
}

export interface CollectionSummary extends Collection {
  recordCount: number;
  doneCount: number;
}

export interface CollectionRecord {
  id: string;
  collectionId: string;
  title: string;
  done: boolean;
  stage: string | null;
  /** Typed column values + any extra dynamic fields attached by agents or the user. */
  fields: Record<string, unknown>;
  notes: string;
  activities: CollectionActivity[];
  position: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CollectionDetail {
  collection: Collection;
  records: CollectionRecord[];
}

export interface CollectionPresetTemplate {
  preset: CollectionPreset;
  title: string;
  titleFr: string;
  description: string;
  descriptionFr: string;
  stageOptions: string[];
  columns: CollectionColumn[];
  actions: CollectionAction[];
}

export const COLLECTION_PRESETS: Readonly<Record<CollectionPreset, CollectionPresetTemplate>> = {
  crm: {
    preset: 'crm',
    title: 'Contacts & Outreach CRM',
    titleFr: 'CRM Contacts & Outreach',
    description: 'Compact expandable CRM with stage, links, next step, and 1-click agent outreach.',
    descriptionFr: 'CRM compact dépliable avec statut, liens, prochaine action et messages via agent.',
    stageOptions: ['À contacter', 'Contacté', 'En discussion', 'Suivi', 'Fait', 'Écarté'],
    columns: [
      { id: 'role', name: 'Rôle / Boîte', type: 'text', visibleInTable: true },
      { id: 'city', name: 'Ville', type: 'text', visibleInTable: true },
      { id: 'category', name: 'Catégorie', type: 'select', visibleInTable: true, options: ['Founder', 'Investor', 'Partner', 'Client', 'Talent'] },
      { id: 'link', name: 'Lien', type: 'url', visibleInTable: true },
      { id: 'nextStep', name: 'Prochaine action', type: 'text', visibleInTable: true },
      { id: 'email', name: 'Email / Handle', type: 'email', visibleInTable: false },
      { id: 'lastContact', name: 'Dernier contact', type: 'date', visibleInTable: false },
      { id: 'summary', name: 'Contexte & preuve clé', type: 'longtext', visibleInTable: false },
    ],
    actions: [
      {
        id: 'draft-message',
        label: 'Message',
        kind: 'agent_prompt',
        promptTemplate: 'Rédige un message court, direct et personnalisé pour {{title}} ({{role}}). Contexte : {{summary}} {{notes}}',
      },
      {
        id: 'enrich',
        label: 'Enrichir',
        kind: 'agent_prompt',
        promptTemplate: 'Enrichis la ligne CRM "{{title}}" (parcours, actualités, points communs, lien) et mets-la à jour via board_collection.',
      },
    ],
  },
  cofounders: {
    preset: 'cofounders',
    title: 'Co-Founder Matching',
    titleFr: 'Co-Founder Matching',
    description: 'Track YC / network co-founder leads, proof, messages, and outreach status.',
    descriptionFr: 'Suivi profils co-fondateurs (YC, réseau), preuves clés, messages et statut.',
    stageOptions: ['Priorité 1', 'À répondre', 'À contacter', 'Contacté', 'Call fait', 'Écarté'],
    columns: [
      { id: 'category', name: 'Profil', type: 'select', visibleInTable: true, options: ['Opérateur / Fondateur', 'IA & Deep Tech', 'Santé / MedTech', 'B2C / Produit'] },
      { id: 'city', name: 'Ville', type: 'text', visibleInTable: true },
      { id: 'proof', name: 'Preuve clé', type: 'text', visibleInTable: true },
      { id: 'sourceUrl', name: 'Source', type: 'url', visibleInTable: true },
      { id: 'profileUrl', name: 'Profil', type: 'url', visibleInTable: true },
      { id: 'receivedMsg', name: 'Message reçu', type: 'longtext', visibleInTable: false },
      { id: 'fitDeduction', name: 'Fit & limites', type: 'longtext', visibleInTable: false },
    ],
    actions: [
      {
        id: 'reply-msg',
        label: 'Rédiger message',
        kind: 'agent_prompt',
        promptTemplate: 'Rédige une réponse/approche courte et authentique pour {{title}} ({{category}}, {{city}}). Preuve clé : {{proof}}. Message reçu : {{receivedMsg}}.',
      },
      {
        id: 'audit-fit',
        label: 'Vérifier fit',
        kind: 'agent_prompt',
        promptTemplate: 'Vérifie le parcours public et le fit de {{title}} ({{profileUrl}} / {{sourceUrl}}) et mets à jour sa ligne via board_collection.',
      },
    ],
  },
  startups: {
    preset: 'startups',
    title: 'Startups & Compensation Tracker',
    titleFr: 'Startups & Salaires',
    description: 'Compare target startups, domains, funding, compensation bands, and application status.',
    descriptionFr: 'Comparer startups cibles, domaines, levées, fourchettes de salaires et statut.',
    stageOptions: ['À cibler', 'Contacté', 'Entretien', 'Offre', 'Fait', 'Écarté'],
    columns: [
      { id: 'city', name: 'Ville', type: 'select', visibleInTable: true, options: ['Paris', 'Zurich', 'London', 'Remote', 'US'] },
      { id: 'domain', name: 'Domaine', type: 'select', visibleInTable: true, options: ['AI / Agents', 'Defense', 'Health / Bio', 'Infra / DevTools', 'Robotics'] },
      { id: 'salary', name: 'Salaire', type: 'currency', currency: '€', visibleInTable: true },
      { id: 'funding', name: 'Stade / Levée', type: 'text', visibleInTable: true },
      { id: 'link', name: 'Site', type: 'url', visibleInTable: true },
      { id: 'contact', name: 'Contact / Intro', type: 'text', visibleInTable: false },
      { id: 'thesis', name: 'Pourquoi / Points à vérifier', type: 'longtext', visibleInTable: false },
    ],
    actions: [
      {
        id: 'outreach',
        label: 'Message',
        kind: 'agent_prompt',
        promptTemplate: 'Prépare une approche directe pour {{title}} ({{city}} · {{domain}}, contact : {{contact}}) et note le brouillon via board_collection.',
      },
      {
        id: 'verify-comp',
        label: 'Vérifier salaires',
        kind: 'agent_prompt',
        promptTemplate: 'Vérifie les données récentes de levée, rôles ouverts et salaires pour {{title}} et mets à jour la ligne via board_collection.',
      },
    ],
  },
  hiring: {
    preset: 'hiring',
    title: 'Hiring Pipeline',
    titleFr: 'Pipeline Recrutement',
    description: 'Track candidates, role, score, interview notes, and next actions.',
    descriptionFr: 'Suivi candidats, poste, score, notes d’entretien et prochaine étape.',
    stageOptions: ['Sourced', 'Screening', 'Technical', 'Final', 'Offer', 'Passed'],
    columns: [
      { id: 'role', name: 'Poste', type: 'text', visibleInTable: true },
      { id: 'score', name: 'Score', type: 'number', visibleInTable: true },
      { id: 'link', name: 'Profil', type: 'url', visibleInTable: true },
      { id: 'nextStep', name: 'Prochaine étape', type: 'text', visibleInTable: true },
      { id: 'feedback', name: 'Notes entretien', type: 'longtext', visibleInTable: false },
    ],
    actions: [
      {
        id: 'prep-interview',
        label: 'Préparer entretien',
        kind: 'agent_prompt',
        promptTemplate: 'Prépare 5 questions techniques ciblées pour {{title}} (poste {{role}}). Notes : {{feedback}} {{notes}}',
      },
    ],
  },
  custom: {
    preset: 'custom',
    title: 'Custom Collection',
    titleFr: 'Collection libre',
    description: 'Blank flexible object table — add any column type and custom agent actions.',
    descriptionFr: 'Table objet vierge — ajoute les colonnes et actions agent de ton choix.',
    stageOptions: ['À faire', 'En cours', 'Fait', 'Archivé'],
    columns: [
      { id: 'category', name: 'Catégorie', type: 'text', visibleInTable: true },
      { id: 'link', name: 'Lien', type: 'url', visibleInTable: true },
      { id: 'summary', name: 'Résumé', type: 'longtext', visibleInTable: false },
    ],
    actions: [
      {
        id: 'ask-agent',
        label: 'Agent',
        kind: 'agent_prompt',
        promptTemplate: 'Aide-moi sur la ligne "{{title}}" ({{stage}}). Contexte : {{summary}} {{notes}}',
      },
    ],
  },
};

/** Interpolate {{title}}, {{stage}}, {{notes}}, and {{fieldId}} into an action prompt. */
export function renderCollectionPrompt(template: string, record: CollectionRecord): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_, key: string) => {
    if (key === 'title') return record.title;
    if (key === 'stage') return record.stage ?? '';
    if (key === 'notes') return record.notes ?? '';
    const val = record.fields[key];
    if (val === null || val === undefined) return '';
    if (Array.isArray(val)) return val.join(', ');
    return String(val);
  }).replace(/\s{2,}/g, ' ').trim();
}
