import type { PersonalMessages } from './personal.en';

/*
 * Apprentissage et routines, en français. Deux projections en lecture seule
 * de systèmes existants : aucune note, aucune progression tirée du travail
 * d’un agent, et « inconnu » quand une valeur est inconnue, jamais zéro.
 */

const count = new Intl.NumberFormat('fr-FR');
const num = (n: number) => count.format(n);
/** Le singulier pour zéro et un. */
const p = (n: number, one: string, many: string) => `${num(n)} ${Math.abs(n) <= 1 ? one : many}`;

export const personalFr: PersonalMessages = {
  read: when => `Lu ${when}`,
  refresh: 'Relire',
  loading: 'Lecture…',
  failed: 'Impossible de lire les sources de cette page.',
  demo: 'Données de démo',
  demoTitle: 'Données synthétiques fournies par le tableau, pas tes fichiers.',

  sources: {
    title: 'Sources',
    intro: 'Chaque valeur de cette page vient de l’un de ces fichiers. Un fichier absent est signalé, jamais comblé.',
    unlisted: n => `${p(n, 'valeur cite une source', 'valeurs citent des sources')} que la page ne liste pas.`,
    available: 'disponible',
    missing: 'absent',
    modified: when => `modifié ${when}`,
    modifiedUnknown: 'date de modification inconnue',
    readAt: when => `lu ${when}`,
    view: 'Voir',
    viewLabel: label => `Voir la source ${label}`,
    chipTitle: label => `Source : ${label}. L’ouvrir.`,
    unknownSource: 'source non listée',
    dialogLoading: 'Lecture du fichier…',
    truncated: 'Seul le début du fichier est affiché.',
    empty: 'Le fichier est vide.',
    copyPath: 'Copier le chemin',
  },

  learning: {
    eyebrow: 'Ton apprentissage',
    title: 'Apprentissage',
    subtitle: 'Tes compétences par axe et tes propres tentatives, lues dans tes fichiers d’apprentissage.',
    notices: 'À savoir',

    due: date => `prévue ${date}`,
    today: 'aujourd’hui',
    overdueFrom: date => `prévue ${date}, toujours ouverte`,
    undated: 'sans date',
    sessionMissing: 'conversation non chargée',

    skills: 'Compétences',
    noSkills: 'Aucune compétence trouvée dans les sources.',
    radarLabel: axes => `Radar des compétences, niveau moyen de chaque axe : ${axes}`,
    radarMean: 'Un point = la moyenne des compétences de l’axe.',
    radarEstimated: 'Estimé tant qu’aucun contrôle ne l’a mesuré.',
    axes: {
      list: 'Axes',
      count: n => p(n, 'compétence', 'compétences'),
      noLevel: n => `${num(n)} sans niveau connu`,
      empty: 'Non évalué : aucune compétence définie',
      notReturned: n => `${num(n)} absente${n > 1 ? 's' : ''} des sources`,
      allMissing: 'Les sources ne renvoient aucune des compétences placées ici. Elles sont listées dans « À classer ».',
      toggle: (name, summary) => `${name} : ${summary}`,
      valued: (name, value, estimated) => `${name} · ${value}${estimated ? ', estimé' : ''}`,
      noValue: name => `${name} : aucun niveau connu`,
      noValueShort: 'pas de niveau',
      meanKind: estimated => (estimated ? 'moyenne estimée' : 'moyenne évaluée'),
      pointTitle: (name, value, n, estimated) =>
        `${name} · ${value} · moyenne de ${p(n, 'compétence', 'compétences')}${estimated ? ', estimée' : ''}`,
      pending: 'En attente de découpage',
      pendingNote: 'Cette compétence couvre plusieurs axes. Son niveau reste tel qu’il est écrit et n’entre dans la moyenne d’aucun axe.',
      unsorted: 'À classer',
      unsortedNote: 'Renvoyées par les sources mais placées sur aucun axe, ou placées sur un axe mais absentes des sources.',
      missing: axis => `Placée sur « ${axis} », mais absente des sources.`,
      missingPending: 'En attente de découpage, mais absente des sources.',
    },
    level: {
      assessed: (value, scale) => `niveau ${value}/${scale}`,
      estimated: (value, scale) => `≈ ${value}/${scale}, estimé`,
      unassessed: 'non évalué',
      unknown: 'niveau inconnu',
    },
    kind: { assessed: 'évalué', estimated: 'estimé', unassessed: 'non évalué' },
    evidenceCount: n => p(n, 'tentative', 'tentatives'),
    pendingCount: n => p(n, 'point de contrôle en attente', 'points de contrôle en attente'),

    skill: {
      close: 'Fermer cette compétence',
      evidence: 'Tes preuves',
      noEvidence: 'Aucune tentative enregistrée pour cette compétence.',
      actions: 'Prochaines actions',
      noActions: 'Aucune action ouverte pour cette compétence.',
      checkpoints: 'Points de contrôle en attente',
      noCheckpoints: 'Aucun point de contrôle en attente.',
      notFound: 'Cette compétence n’est plus dans les sources.',
      note: 'Note',
      next: text => `Ensuite : ${text}`,
    },

    daily: 'Tentatives par jour',
    dailyIntro: 'Ce que tu as fait chaque jour, indépendamment de tout niveau. Les tentatives autonomes forment la partie pleine.',
    noDaily: 'Aucune tentative enregistrée pour l’instant.',
    dayLabel: (day, attempts, independent) =>
      `${day} : ${p(attempts, 'tentative', 'tentatives')}, dont ${num(independent)} en autonomie`,
    dayNone: day => `${day} : rien d’enregistré`,
    legendAll: 'tentatives',
    legendIndependent: 'en autonomie',
    forSkill: label => `Les jours avec ${label} sont mis en avant.`,
    clearDay: 'Voir les plus récentes',

    evidence: 'Dernières tentatives',
    evidenceOn: day => `Tentatives du ${day}`,
    noEvidenceDay: 'Aucune tentative détaillée pour ce jour.',
    noEvidence: 'Aucune tentative enregistrée pour l’instant.',
    assistance: value => `aide : ${value}`,
    proof: 'Preuve',
    more: n => `Afficher ${num(n)} de plus`,
  },

  workflows: {
    eyebrow: 'Tes routines',
    title: 'Routines',
    subtitle: 'Ce que fait chaque routine, qui mène chaque étape et ce qui s’est réellement passé la dernière fois. Une définition ou un horaire ne prouve pas qu’elle a tourné.',
    coverage: 'Ce que couvre cette page',
    filters: { label: 'Afficher', all: 'Toutes', enabled: 'Actives', paused: 'En pause', unknown: 'État inconnu' },
    none: 'Aucune routine trouvée.',
    noneInFilter: 'Aucune routine dans ce filtre.',
    count: n => p(n, 'routine', 'routines'),

    enabled: 'Active',
    paused: 'En pause',
    stateUnknown: 'État inconnu',
    scheduler: 'Planificateur',
    schedule: 'Horaire',
    noSchedule: 'sans horaire',
    last: 'Dernière',
    next: 'Prochaine',
    nextUnknown: 'inconnue',
    nextPaused: 'aucune en pause',
    waiting: n => `${num(n)} t’attend${n > 1 ? 'ent' : ''}`,
    expand: title => `Afficher les étapes de ${title}`,

    purpose: 'Rôle',
    prerequisites: 'Prérequis',
    outcome: 'Dernière exécution observée',
    outcomeNone: 'Aucune exécution observée.',
    plan: 'Prochain déclenchement prévu',
    planNote: 'Prévu, pas observé.',
    planUnknown: 'Aucun prochain déclenchement connu.',
    planPaused: 'En pause : rien n’est prévu.',
    outcomes: { complete: 'Terminée', partial: 'Partielle', failed: 'Échouée', running: 'En cours', unknown: 'Inconnue' },

    stages: 'Étapes',
    noStages: 'Aucune étape n’est définie pour cette routine.',
    noEdges: 'Aucun lien entre les étapes n’est défini.',
    graphLabel: title => `Étapes de ${title}`,
    legendObserved: 'lien observé',
    legendDefined: 'lien seulement défini',
    states: { observed: 'Observée', failed: 'Échouée', 'waiting-human': 'T’attend', unknown: 'Inconnue' },
    owner: 'Menée par',
    input: 'Entrée',
    output: 'Sortie',
    observedAt: when => `observée ${when}`,
    notObserved: 'non observée',
    leadsTo: names => `puis ${names}`,
    stageClose: 'Fermer cette étape',
    sessions: 'Conversations',
  },
};
