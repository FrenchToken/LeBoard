import type { pageEndEn } from './pageEnd.en';

/* La fin d'une page ou d'un document : Lu, compris ou non, et un dernier commentaire (shared/page-record.ts). */
const deliveryFr = (state: 'queued' | 'delivered' | 'uncertain' | 'blocked' | null): string =>
  state === null ? 'Envoi à l’agent…'
  : state === 'blocked' ? 'Pas envoyé. Ouvre le chat de l’agent et demande-lui là-bas.'
  : state === 'uncertain' ? 'L’envoi reste non confirmé. Vérifie dans le chat de l’agent.'
  : state === 'queued' ? 'Attend que le chat de l’agent soit libre, et part tout seul.'
  : 'Envoyé à l’agent. Il répond dans son chat.';

export const pageEndFr: typeof pageEndEn = {
  label: 'Fin de la page',
  title: 'Fin de la page',
  markRead: 'Marquer lu',
  read: 'Lu',
  readTitle: 'Tu as fini de lire cette version',
  question: 'As-tu compris ?',
  understood: 'Bien compris',
  notUnderstood: 'Pas bien compris',
  oneSentence: 'Dis-le en une phrase (facultatif)',
  whereLine: 'Ou dis où, en quelques mots (facultatif)',
  save: 'Enregistrer',
  saved: 'Enregistré',
  edit: 'Modifier',
  whereAsk: 'Où as-tu décroché ?',
  pickStart: 'Clique sur le passage',
  pickAgain: 'Choisir un autre passage',
  pickBar: 'Remonte jusqu’au passage où tu as décroché, et clique dessus.',
  pickCancel: 'Annuler',
  lostHere: 'Tu as décroché ici',
  comment: 'Un dernier commentaire sur cette page',
  commentPlaceholder: 'Quelque chose à ajouter, demander ou corriger',
  sendNow: 'Envoyer à l’agent',
  keep: 'Garder ici',
  keptNote: 'Gardé ici ; l’agent ne l’a pas vu.',
  sentNote: 'Ton commentaire est dans les notes à côté de la page.',
  keptPageNote: 'Gardé dans les notes à côté de la page ; l’agent ne l’a pas vu.',
  delivery: deliveryFr,
  ratedOn: (version: string, when: string) => `Enregistré pour la version ${version}, ${when}.`,
  olderRating: (value: string, version: string) => `Tu as dit « ${value} » sur la version ${version}. Cette version est nouvelle.`,
  provisional: 'Cette note est un signal provisoire. Elle ne prouve pas un apprentissage.',
  failed: 'Pas enregistré. Réessaie.',
  loadFailed: 'Les notes et commentaires précédents ne se chargent pas. Recharge la page.',
  voteGroup: 'Noter cette sortie',
  voteUp: 'Bien',
  voteDown: 'Pas bien',
  voteWord: 'Pourquoi ? (exemples, précision, visuels… Entrée pour enregistrer, Maj+Entrée pour nouvelle ligne)',
  voteWordLabel: 'Retour détaillé sur ce contenu',
  voteClear: 'Retirer',
  voteCounts: (up: number, down: number) => `${up} bien, ${down} pas bien`,
};
