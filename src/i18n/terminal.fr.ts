import type { TerminalMessages } from './terminal.en';

/*
 * La vue du terminal natif, en français. Elle reflète la CLI du fournisseur
 * dans son volet tmux partagé : la même session qu’iTerm, jamais un second
 * processus de modèle ni un fork. Fermer la vue n’arrête jamais l’agent. Ce
 * que la CLI affiche (ses demandes de permission, son historique au fil du
 * chargement) est montré tel quel.
 */

export const terminalFr: TerminalMessages = {
  region: (provider, name) => `Terminal ${provider} de ${name}`,
  checking: 'Vérification du terminal de cette session…',
  checkFailed: 'Impossible de vérifier le terminal.',
  connecting: 'Connexion…',
  live: 'En direct',
  reconnecting: 'Reconnexion…',
  shared: 'Même session qu’iTerm. Quitter cet onglet laisse l’agent tourner.',
  size: (cols, rows) => `${cols}×${rows}`,
  leaveHint: 'F6 quitte le terminal',
  loadFailed: 'Le terminal n’a pas pu être chargé.',

  resume: {
    title: 'Cette session ne tourne pas',
    text: provider => `Reprends cette même session ${provider} dans un terminal partagé : pas de fork, pas de nouvelle conversation. Elle charge son historique elle-même, et toute demande de permission est celle de la CLI, à laquelle tu réponds. Elle pourra aussi s’ouvrir dans iTerm.`,
    button: 'Reprendre dans le terminal',
    busy: 'Reprise…',
  },

  unavailable: {
    title: 'Le terminal ne peut pas s’afficher ici',
    readable: 'Lire la conversation',
  },

  desktopOwnedBy: app => `L’app ${app} tient cette session. Une session de l’app ne peut pas s’intégrer ici : affiche-la dans ${app}.`,
  reasons: {
    'not-shared': 'Cette CLI tourne dans un terminal qui n’est pas partagé par tmux : impossible de l’afficher ici. Elle continue d’y tourner : ouvre-la là où elle tourne.',
    'desktop-owned': 'Son app de bureau tient cette session. Une session de l’app ne peut pas s’intégrer ici : affiche-la dans cette app.',
    'native-presence-unavailable': 'Impossible de confirmer pour l’instant que cette session tourne : aucun terminal n’est attaché.',
    'native-owner-unavailable': 'Le processus qui tient cette session ne peut pas être identifié : aucun terminal ne lui est attaché.',
    'native-id-missing': 'L’ID natif exact de cette session n’est pas connu : aucun terminal ne peut lui être associé.',
    unavailable: 'Le terminal partagé n’est pas disponible sur ce Mac pour l’instant.',
    demo: 'Démo : il n’y a pas de vrai terminal à afficher.',
    starting: 'Le terminal partagé démarre encore. Vérifie à nouveau dans un instant.',
    'view-limit': 'Trop de vues de terminal sont ouvertes. Ferme-en une dans un autre onglet, puis vérifie à nouveau.',
    'coordination-worker-busy': 'Le tour de l’assistant du tableau écrit dans cet agent en ce moment : aucun second rédacteur n’est attaché. Lis son historique dans Conversation ; son terminal s’ouvre à la fin du tour.',
    closed: 'Le terminal s’est fermé.',
    'attach-timeout': 'Le terminal n’a pas répondu à temps.',
    'output-limit': 'Cette vue a pris trop de retard sur la sortie du terminal et a été fermée. Reconnecte-toi pour voir l’écran actuel.',
    'view-expired': 'Cette vue a expiré après une pause.',
    'owner-changed': 'Un autre processus tient maintenant cette session : cette vue a été fermée.',
    'input-order': 'Des frappes sont arrivées dans le désordre.',
    'request-conflict': 'Cette demande entre en conflit avec une précédente de même identité.',
    'command-failed': 'La commande du terminal a échoué.',
  },
  unknownReason: code => `Le terminal a signalé un problème (${code}).`,

  closed: {
    title: 'Vue du terminal fermée',
    reconnect: 'Se reconnecter',
    agentKept: 'L’agent n’a pas été interrompu.',
  },

  input: {
    pending: 'Envoi des frappes…',
    uncertain: 'Frappes non confirmées. Renvoi des mêmes…',
    stalled: 'Frappes toujours non confirmées. Rien de nouveau n’est envoyé avant confirmation.',
    retry: 'Réessayer',
    conflict: 'Frappes arrivées dans le désordre. Reconnecte-toi pour continuer à taper.',
    refused: 'Frappes refusées.',
  },
};
