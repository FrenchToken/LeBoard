import type { ArtifactStatusMessages } from './artifactStatus.en';

/* L'« État actuel » d'une page (ArtifactStatus), en français : le bloc, et sa ligne repliée dans l'Inbox (#425). Reçus seulement. */
export const artifactStatusFr: ArtifactStatusMessages = {
  title: 'État actuel',
  refresh: 'Actualiser l’état',
  readError: 'L’état n’a pas pu être lu. Réessaie.',
  reading: 'Lecture de l’état…',
  newSince: 'Nouveau depuis ta dernière visite :',
  updated: at => `Mis à jour ${at}. `,
  checked: (at, age) => `Dernière vérification GitHub réussie : ${at} (${age}).`,
  notConfirmed: 'GitHub n’a pas encore confirmé d’état.',
  minutesAgo: n => `il y a ${n} min`,
  neverConfirmed: 'jamais confirmé',
  githubDown: 'GitHub n’a pas pu être lu. Les dernières valeurs confirmées restent affichées.',
  seenError: 'Cette visite n’a pas pu être enregistrée. La mise à jour peut réapparaître.',
  lastConfirmed: age => `Dernière confirmation : ${age}.`,
  pullRequest: 'pull request', ticket: 'ticket',
  source: { github: 'Selon GitHub', deployment: 'Reçu de déploiement de l’auteur', author: 'Déclaré par l’auteur', unknown: 'En attente de GitHub' },
  deployment: at => `Preuve de déploiement · ${at}`,
  codeChanged: (from, to) => `Code modifié depuis la vérification de cette page (${from} → ${to}).`,
  codeSame: 'Les fichiers cités correspondent à la révision vérifiée.',
  codeUnknown: 'Les fichiers cités n’ont pas pu être comparés.',
  comparisonDown: age => `Comparaison indisponible. Dernière confirmation : ${age}.`,
  state: {
    open: 'Ouvert', completed: 'Terminé', 'not-planned': 'Non prévu', draft: 'Brouillon', merged: 'Fusionnée',
    'closed-unmerged': 'Fermée sans fusion', live: 'En ligne', 'not-merged': 'Non fusionnée', started: 'Commencé',
    owed: 'Dû', 'not-started': 'Pas commencé', unknown: 'Inconnu',
  },
  line: {
    pr: n => `PR #${n}`, ticket: n => `#${n}`,
    count: (n, state) => `${n} ${state.toLowerCase()}`,
    codeChanged: 'Code modifié depuis la vérification de la page', codeChangedShort: 'Code modifié',
    githubDown: 'GitHub n’a pas pu être lu', githubDownShort: 'GitHub non lu',
    updated: at => `Mis à jour ${at}`,
    fresh: 'Nouveau',
    open: 'Voir l’état complet', close: 'Fermer l’état',
  },
};
