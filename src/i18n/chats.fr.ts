import type { ChatsMessages } from './chats.en';

/*
 * La liste des conversations et le graphe des relations, en français.
 * « Dernière interaction » est celle que la source rapporte, jamais « votre
 * dernier message » ; sans elle, sa dernière activité est montrée et nommée ainsi.
 */

const count = new Intl.NumberFormat('fr-FR');
const num = (n: number) => count.format(n);
/** Le singulier pour zéro et un. */
const p = (n: number, one: string, many: string) => `${num(n)} ${n <= 1 ? one : many}`;

export const chatsFr: ChatsMessages = {
  listLabel: 'Conversations',
  count: n => p(n, 'conversation', 'conversations'),
  countOf: (shown, total) => `${num(shown)} sur ${num(total)}`,
  searchLabel: 'Chercher une conversation',
  searchPlaceholder: 'Rechercher',
  clearSearch: 'Effacer la recherche',

  views: { label: 'Vue', list: 'Liste', graph: 'Graphe' },

  rail: { more: 'Plus', moreLabel: 'Actions de la liste', graph: 'Voir en graphe' },

  status: { seen: when => `Vue ${when}` },

  sort: {
    menu: 'Trier et regrouper',
    label: (by, dir) => `Tri : ${by}, ${dir}`,
    by: 'Trier par',
    options: { interaction: 'Dernière interaction', name: 'Titre', provider: 'Fournisseur', attention: 'Vous attend' },
    short: { interaction: 'Récentes', name: 'Titre', provider: 'Fournisseur', attention: 'Vous attend' },
    hints: {
      interaction: 'La dernière interaction rapportée par la source ; sa dernière activité quand elle n’en rapporte pas. Un sous-agent ne déplace jamais son parent.',
      name: 'Le nom affiché ici : le vôtre si vous avez renommé la conversation.',
      provider: 'Claude Code, Codex, puis les autres agents ; les plus récentes d’abord dans chacun.',
      attention: 'Questions et vérifications qui vous attendent, y compris celles de ses sous-agents, puis un processus ouvert.',
    },
    direction: 'Sens',
    dirs: {
      interaction: { desc: 'Plus récentes d’abord', asc: 'Plus anciennes d’abord' },
      name: { asc: 'De A à Z', desc: 'De Z à A' },
      provider: { asc: 'Claude Code d’abord', desc: 'Codex d’abord' },
      attention: { desc: 'Plus en attente d’abord', asc: 'Moins en attente d’abord' },
    },
    toggleDirection: current => `Inverser l’ordre (actuellement : ${current})`,
    groupByProject: 'Regrouper par projet',
    expandAll: 'Ouvrir tous les projets',
    collapseAll: 'Fermer tous les projets',
  },

  filters: {
    button: 'Filtres',
    active: n => `Filtres, ${num(n)} actif${n > 1 ? 's' : ''}`,
    panel: 'Filtres',
    provider: 'Fournisseur',
    all: 'Tous',
    claudeShort: 'Claude',
    waiting: 'En attente',
    activeNow: 'Actives',
    needsYou: 'Seulement celles qui vous attendent',
    project: 'Projet',
    allProjects: 'Tous les projets',
    live: 'Activité',
    archive: 'Archive',
    clearAll: 'Effacer les filtres',
    chipNeeds: 'Vous attend',
    chipArchived: 'Archivées seulement',
    chipAll: 'Archivées comprises',
    activeList: 'Filtres actifs',
    remove: label => `Retirer le filtre ${label}`,
  },

  sections: { needsYou: 'Te demande', working: 'Travaille', recent: 'Récent', pinned: 'Épinglées', allChats: 'Toutes les conversations', mainChats: 'Conversations principales', noProject: 'Sans projet' },

  quick: {
    label: 'Afficher',
    provider: 'Agents de',
    project: 'Projet',
    layout: 'Présentation de la liste',
    byState: 'Par état',
    byStateHint: 'Ce qui te demande, ce qui travaille, puis le reste.',
    byProject: 'Par projet',
    recent: 'Interactions récentes',
    byProjectHint: 'Une section par projet, les plus récentes d’abord dans chacune.',
    recentHint: 'Une seule liste, la dernière interaction d’abord. Chaque conversation garde son projet et son dossier sous son titre.',
    folderTitle: path => `Dossier : ${path}`,
  },

  workers: {
    hidden: n => `${p(n, 'conversation de travailleur masquée', 'conversations de travailleurs masquées')}`,
    hiddenTitle: 'Les projets qui ne contiennent que des sous-agents sont laissés hors de la liste. Ces conversations restent sous leur parent, dans la recherche et dans les filtres. Les tâches planifiées gardent leur propre section. Rien n’est archivé.',
    foot: groups => `${p(groups, 'projet de travailleurs masqué', 'projets de travailleurs masqués')}`,
    show: 'Afficher',
    hide: 'Les masquer',
    toggle: 'Afficher les projets de travailleurs',
    toggleHint: 'Les projets dont toutes les conversations sont des sous-agents ou des sessions en arrière-plan. Affichage seulement.',
    chip: 'Projets de travailleurs affichés',
    groupTag: 'travailleurs',
    groupTagTitle: 'Chaque conversation de ce projet est un sous-agent ou une session en arrière-plan.',
    job: { 'work-recall': 'tâche de reprise', 'morning-news': 'tâche de veille', 'course-consolidation': 'tâche de consolidation', reader: 'tâche de lecture', 'mail-triage': 'tri du courrier', 'wake-filter': 'filtre de réveil', 'workflow-repair': 'tâche de réparation', 'cold-reader': 'lecteur à froid' },
    jobTitle: role => `Tâche de fond, prouvée par son reçu natif. Rôle : ${role}`,
    recent: {
      hiddenTitle: 'Interactions récentes ne liste que les conversations principales : les vôtres, leurs forks et poursuites natifs, et celles que vous affichez à part. Les sous-agents et les sessions natives en arrière-plan en sont exclus, même quand leur parent n’est pas chargé ; les exécutions de tâches planifiées sont listées à part, sans leurs sous-agents. La recherche ou l’option les affiche. Rien n’est archivé.',
      toggle: 'Afficher les sous-agents et les sessions en arrière-plan',
      toggleHint: 'Ajoute les sous-agents et les sessions en arrière-plan aux interactions récentes, sous leur parent quand il est chargé ; les sous-agents d’une exécution planifiée restent dans Tâches planifiées. Affichage seulement.',
      chip: 'Sous-agents affichés',
    },
  },

  scheduled: {
    title: 'Tâches planifiées',
    hint: 'Conversations ouvertes par les exécutions de tâches planifiées (reprise du travail, veille du matin, consolidation des cours), chacune prouvée par son reçu natif. Une ligne par exécution, pas par tâche. Jamais reconnues à un titre ou à un dossier.',
    count: n => p(n, 'conversation d’exécution', 'conversations d’exécution'),
    stub: 'dans Tâches planifiées',
  },

  group: {
    count: n => p(n, 'conversation', 'conversations'),
    needs: n => `${num(n)} vous attend${n > 1 ? 'ent' : ''}`,
    only: name => `Afficher seulement ${name}`,
    more: n => `Afficher ${num(n)} de plus`,
    fewer: 'Afficher moins',
  },

  row: {
    toggle: (n, name) => `${p(n, 'sous-agent', 'sous-agents')} de ${name}`,
    childrenOf: name => `Sous-agents de ${name}`,
    subagents: n => p(n, 'sous-agent', 'sous-agents'),
    needs: n => `${num(n)} vous attend${n > 1 ? 'ent' : ''}`,
    needsBelow: n => `${num(n)} en attente dans ses sous-agents`,
    open: 'processus ouvert',
    context: 'affichée pour un sous-agent trouvé',
    interactionAt: when => `dernière interaction ${when}`,
    activityAt: when => `dernière activité ${when} (aucune heure d’interaction rapportée)`,
    activityFallbackTitle: 'La source ne rapporte pas d’heure d’interaction : c’est sa dernière activité.',
    subagentOf: name => `sous-agent de ${name}`,
    insideOf: name => `dans ${name}, lanceur inconnu`,
    parentMissing: 'sous-agent d’une conversation non chargée',
    parentMissingTitle: id => `Son parent ${id} n’est pas parmi les conversations chargées. Rien n’est supposé à son sujet.`,
    forkOf: name => `fork de ${name}`,
    forkOfUnknown: 'fork d’une conversation non chargée',
    disambiguationTitle: 'Une autre conversation affichée porte le même nom : ceci les distingue.',
    renamedTitle: native => `Votre nom pour cette conversation. Nom natif : ${native}`,
    renamedNative: native => `nom natif : ${native}`,
    pinnedMark: 'Épinglée',
    stubPinned: 'épinglée',
    stubPromoted: 'affichée à part',
    stubTitle: name => `${name} est listée à part. Y aller.`,
  },

  runs: {
    previous: 'exécution précédente',
    previousTitle: 'Une exécution native antérieure d’une conversation desktop qui est depuis passée à une nouvelle exécution. Ceci est son propre historique.',
    previousNote: 'Exécution précédente de cette conversation desktop : son propre historique, lu tel quel.',
    current: name => `Conversation actuelle : ${name}`,
    openedPrevious: 'Vous avez ouvert une exécution précédente ; la conversation actuelle est sélectionnée.',
    readPrevious: 'Lire cette exécution',
    heading: n => p(n, 'exécution précédente', 'exécutions précédentes'),
    unlisted: 'pas listée sur le tableau',
  },

  menu: {
    label: name => `Actions pour ${name}`,
    openChat: 'Ouvrir la conversation',
    rename: 'Renommer',
    resetName: 'Reprendre le nom natif',
    pin: 'Épingler',
    unpin: 'Désépingler',
    hide: 'Masquer',
    hideNote: 'Rangée dans Masquées, en bas de la liste. Pas archivée.',
    promote: 'Afficher comme conversation à part',
    demote: parent => `Remettre sous ${parent}`,
    demoteUnknown: 'Remettre sous son parent',
    copyId: 'Copier l’ID',
    copied: id => `${id} copié`,
    graph: 'Voir dans le graphe',
    list: 'Voir dans la liste',
    archive: 'Archiver sur le tableau',
    restore: 'Restaurer sur le tableau',
  },

  rename: {
    label: name => `Renommer ${name}`,
    hint: 'Entrée enregistre, Échap annule. Laissez vide pour reprendre le nom natif.',
    saved: name => `Renommée : ${name}`,
    restored: native => `Nom natif repris : ${native}`,
    failed: 'Nom inchangé',
    resetTitle: native => `Revenir au nom natif : ${native}`,
    note: 'Un nom sur LeBoard seulement : la conversation native garde son propre titre.',
    boardName: 'Votre nom',
    nativeName: 'Nom natif',
    noBoardName: 'aucun, le nom natif est affiché',
  },

  pin: {
    pinned: name => `${name} épinglée`,
    unpinned: name => `${name} désépinglée`,
    failed: 'Épingle inchangée',
  },

  promote: {
    done: name => `${name} affichée à part`,
    undone: (name, parent) => `${name} remise sous ${parent}`,
    itsParent: 'son parent',
    failed: 'Affichage inchangé',
    note: 'Affichage seulement : son parent, ses permissions et ses actions natives ne changent pas.',
  },

  header: {
    rename: 'Renommer',
    pin: 'Épingler',
    unpin: 'Désépingler',
    pinTitle: 'Garder cette conversation en haut de la liste',
    unpinTitle: 'La retirer des conversations épinglées',
    noRelations: 'Aucun lanceur, sous-agent ou fork rapporté.',
    renameHint: 'Double-cliquez pour renommer',
    closeDetails: 'Fermer les détails',
  },

  empty: {
    noMatch: 'Aucune conversation ne correspond',
    noMatchText: 'Retirez un filtre ou changez la recherche.',
    noMatchArchived: 'Retirez un filtre, ou regardez dans les conversations archivées.',
  },

  foot: {
    noSource: 'Aucune source de présence',
    archived: n => `${num(n)} archivée${n > 1 ? 's' : ''}`,
  },

  overview: {
    title: 'Reprendre là où vous en étiez',
    pick: 'Choisissez une conversation',
    text: 'Les conversations sont regroupées par projet, la dernière interaction d’abord. Épinglez celles que vous reprenez, renommez celles que vous voulez, et ouvrez-en une pour la lire et répondre.',
    waiting: 'Vous attendent',
    keysTitle: 'Clavier',
    keyMove: 'Passer d’une conversation à l’autre',
    keyExpand: 'Ouvrir ou fermer sous-agents et projets',
    keyOpen: 'Ouvrir la conversation',
    keyRename: 'Renommer',
    keyMenu: 'Toutes les actions sur une conversation',
    keySearch: 'Chercher',
    graph: 'Qui a lancé qui',
  },

  graph: {
    loading: 'Chargement du graphe…',
    count: (placed, total) => `${num(placed)} sur ${p(total, 'conversation', 'conversations')}`,
    drawerLabel: 'Conversation sélectionnée',
    legend: 'Légende',
    legendSpawn: 'a lancé',
    legendInside: 'dans, lanceur inconnu',
    legendFork: 'fork',
    legendNote: 'Seulement les relations que les sources rapportent.',
    linkedOnly: 'Reliées seulement',
    linkedOnlyTitle: 'Laisser de côté les conversations sans lanceur, sous-agent ni fork rapporté',
    familyOnly: 'Cette famille',
    familyOnlyTitle: 'Seulement la conversation sélectionnée et celles qui lui sont liées',
    familyOnlyNeedsSelection: 'Sélectionnez d’abord une conversation',
    bandCount: (families, chats) => `${p(families, 'famille', 'familles')} · ${p(chats, 'conversation', 'conversations')}`,
    bandLabel: name => `Familles de ${name}`,
    more: n => `+ ${p(n, 'autre sous-agent', 'autres sous-agents')}`,
    unlinkedHidden: n => (n <= 1 ? `${num(n)} conversation sans lien n’est pas affichée.` : `${num(n)} conversations sans lien ne sont pas affichées.`),
    showThem: 'Les afficher',
    noLinked: 'Aucune relation à dessiner',
    noLinkedText: n => `Aucune des ${p(n, 'conversation', 'conversations')} affichées n’a de lanceur, de sous-agent ou de fork rapporté.`,
    showUnlinked: n => `Afficher les ${p(n, 'conversation', 'conversations')}`,
    launchedBy: name => `lancée par ${name}`,
    insideOf: name => `dans ${name}, lanceur inconnu`,
    forkOf: name => `fork de ${name}`,
    forkedFrom: 'Fork de ',
    forks: n => p(n, 'fork', 'forks'),
    andMore: n => `et ${num(n)} de plus`,
    notPlaced: 'Pas dessinée avec les filtres actuels.',
    introTitle: 'Qui a lancé qui',
    introText: 'Chaque projet est une bande ; chaque famille se lit de gauche à droite, de la conversation qui a lancé à celles qu’elle a lancées. Sélectionnez une conversation pour voir ses relations ici.',
    keyMove: 'Suivre les liens',
    keyOpen: 'Ouvrir la conversation',
    selectedHint: 'Double-clic ou Entrée sur une conversation l’ouvre.',
  },
};
