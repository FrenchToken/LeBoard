import type { uiUsageEn } from './uiUsage.en';

/* Ce que tu utilises : sections vues, temps passé et commandes cliquées. */
export const uiUsageFr: typeof uiUsageEn = {
  title: 'Ce que tu utilises',
  subtitle: (days, events) => `${days} derniers jours · ${events} événements, enregistrés sur ce Mac seulement.`,
  actor: { owner: 'Toi', tester: 'Utilisateurs simulés' },
  sections: 'Temps par section',
  controls: 'Les plus cliqués',
  pages: 'Pages lues',
  unused: 'Jamais ouvert',
  none: 'Rien d’enregistré pour l’instant. Utilise le Board un moment.',
  views: n => `${n} vue${n > 1 ? 's' : ''}`,
  clicks: n => `${n} clic${n > 1 ? 's' : ''}`,
  minutes: ms => ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`,
};
