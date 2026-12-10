/*
 * Aides d'une question, en français : indice 1, indice 2, puis le corrigé,
 * ouverts un par un par le serveur selon tes tentatives.
 */

import type { AidsMessages } from './aids.en';

export const aidsFr: AidsMessages = {
  label: 'Aides pour cette question',
  stage: { hint1: 'Indice 1', hint2: 'Indice 2', solution: 'Corrigé' },
  opensAfter: {
    hint1: "s'ouvre si ta réponse reçoit Partiel ou À reprendre",
    hint2: "s'ouvre si ta prochaine réponse reçoit encore Partiel ou À reprendre",
    solution: "s'ouvre après les deux indices, ou quand tu le demandes",
  },
  next: (stage, when) => `${stage} : ${when}.`,
  explain: 'Voir le corrigé maintenant',
  confirmText: 'Ta prochaine réponse à cette question comptera comme aidée. Ouvrir le corrigé ?',
  confirm: 'Ouvrir le corrigé',
  opening: 'Ouverture…',
  retry: 'Réessayer',
  cancel: 'Annuler',
  uncertain: "Le board n'a pas confirmé. Réessaie : la même demande ne peut rien ouvrir deux fois.",
  refused: "Le corrigé ne s'est pas ouvert.",
};
