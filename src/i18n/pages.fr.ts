import type { pagesEn } from './pages.en';
/* Section Artifacts : pages HTML des agents. Titres, projets, étiquettes et IDs de session restent tels quels. */
const count = new Intl.NumberFormat('fr-FR');
const p = (n: number, one: string, many: string) => `${count.format(n)} ${n <= 1 ? one : many}`;

export const pagesFr: typeof pagesEn = {
  outline: { parts: 'Parties', contents: 'Sommaire', question: 'Question', open: 'Ouverte', answered: 'Répondue', fresh: 'Nouveau' },
  nav: 'Artifacts',
  paletteKeywords: 'artifacts pages html explication état décision page agent',
  loading: 'Chargement…',
  failed: 'Lecture des artifacts impossible.',
  missing: 'Cet artifact n’existe pas.',
  versionMissing: 'Cette version n’est pas disponible.',
  version: n => `v${n}`,
  versions: n => p(n, 'version', 'versions'),
  openPage: 'Ouvrir la page seule',
  questions: 'Questions sur cette page',
  openInClaude: 'Ouvrir dans Claude Desktop',
  openRaw: 'Ouvrir dans un nouvel onglet',
  frame: title => `Artifact : ${title}`,
  purpose: { explain: 'Explication', teach: 'Leçon', decide: 'Décision', consolidate: 'Synthèse', status: 'État' },
  untagged: 'Sans étiquette',
  newSince: (day: string | null) => (day ? `Nouveau depuis ta lecture du ${day}` : 'Nouveau depuis ta dernière lecture'),
  newSections: (n: number, day: string | null) => `${n} ${n === 1 ? 'section nouvelle' : 'sections nouvelles'} depuis ${day ? `ta lecture du ${day}` : 'ta dernière lecture'}`,
  resume: 'Reprendre ici',
  unavailable: 'Le serveur de contenu n’est pas prêt. Recharge dans un instant.',
};
