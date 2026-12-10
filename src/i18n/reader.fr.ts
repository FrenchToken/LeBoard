import type { ReaderMessages } from './reader.en';

/* Lecteur de conversation, en français. L’activité native n’est jamais présentée comme écrite par la personne. */

const count = new Intl.NumberFormat('fr-FR');
const p = (n: number, one: string, many: string) => `${count.format(n)} ${Math.abs(n) <= 1 ? one : many}`;

export const readerFr: ReaderMessages = {
  log: 'Conversation',
  copyMessage: 'Copier le message',
  /* #321 : un message de l’agent qui répond à une autre session, pas à vous. */
  replyTo: (name: string) => `À ${name}`,

  activity: {
    type: { task: 'Tâche', tool: 'Outil', system: 'Runtime' },
    count: {
      task: (n: number) => p(n, 'mise à jour de tâche', 'mises à jour de tâche'),
      tool: (n: number) => p(n, 'appel d’outil', 'appels d’outil'),
      system: (n: number) => p(n, 'événement runtime', 'événements runtime'),
    },
    runLabel: (summary: string) => `Activité de l’agent : ${summary}`,
    latest: 'dernier',
    status: 'Statut',
    statusHint: 'Statut tel qu’enregistré par le runtime natif',
    taskId: 'ID de tâche',
    copyTaskId: 'Copier l’ID de tâche',
    details: 'Détails enregistrés',
    copyDetails: 'Copier les détails',
    noDetails: 'Aucun détail enregistré.',
    untitled: 'Événement runtime',
  },

  /* #471 : le travail replié par le réglage « Appels d’outil ». */
  fold: {
    label: (tools: number, messages: number, other: number) => [tools ? p(tools, 'appel d’outil', 'appels d’outil') : '', messages ? p(messages, 'message', 'messages') : '', other && !tools ? p(other, 'étape', 'étapes') : other ? p(other, 'autre étape', 'autres étapes') : ''].filter(Boolean).join(' · '),
    open: (summary: string) => `Afficher le travail masqué : ${summary}`,
  },

  long: {
    showAll: 'Afficher tout le message',
    lines: (n: number) => p(n, 'ligne', 'lignes'),
    collapse: 'Replier',
    cut: 'Cet enregistrement dépasse ce que le board lit : sa fin n’est pas affichée. La conversation native le conserve en entier.',
  },

  edge: {
    loadOlder: 'Charger les messages précédents',
    loadingOlder: 'Lecture des messages précédents…',
    autoHint: 'Remonter tout en haut les charge aussi.',
    emptyStretch: 'Ce passage ne contenait que des enregistrements que le board n’affiche pas.',
    continueBack: 'Remonter plus loin',
    start: 'Début de la conversation',
    olderFailed: (message: string) => `Messages précédents illisibles : ${message}`,
    staleTitle: 'L’historique a changé depuis sa lecture.',
    staleText: 'Les pages précédentes ne peuvent plus être suivies d’ici. Recharger repart des messages les plus récents.',
    restart: 'Recharger depuis la fin',
    limitation: {
      'bridge-window': 'Le pont n’expose qu’une fenêtre récente de cette conversation. Les messages plus anciens restent dans la conversation native.',
      'large-record': 'Un enregistrement est trop volumineux pour être lu par le board : il est ignoré ou raccourci. La conversation native le conserve en entier.',
    },
    fullLoaded: 'Historique complet chargé',
  },

  full: {
    load: 'Charger tout l’historique',
    resume: 'Continuer à charger l’historique',
    hint: 'Lit toutes les pages précédentes de cette conversation, compactions comprises. Votre position ne bouge pas ; remontez pour le lire. Affichage seulement : rien n’est envoyé à un modèle.',
    loading: (n: number) => (n > 0 ? `Lecture de tout l’historique… ${p(n, 'enregistrement précédent', 'enregistrements précédents')} pour l’instant` : 'Lecture de tout l’historique…'),
    stop: 'Arrêter',
    stopTitle: 'Arrêter la lecture. Ce qui a été lu reste ; vous pourrez continuer.',
    failed: (message: string) => `Historique interrompu : ${message}`,
    done: 'Historique complet chargé',
    doneTitle: 'Toutes les pages précédentes de la source sont lues. Remontez pour les lire.',
    limited: 'Historique le plus ancien exposé par la source chargé',
  },

  follow: {
    newMessages: (n: number) => p(n, 'nouveau message', 'nouveaux messages'),
    latest: 'Aller au plus récent',
    pending: 'Des messages plus récents attendent',
    showPending: 'Afficher les plus récents',
  },

  shell: {
    details: 'Détails',
    detailsTitle: 'Identifiants, connexion, actions natives et liens',
    detailsLabel: 'Détails de la session',
    connection: 'Présence et canal',
    actions: 'Actions natives',
    work: 'Travail',
    noWork: 'Aucun dossier, branche, fil ou ticket signalé.',
    reread: 'Relire',
  },
};
