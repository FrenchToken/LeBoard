import type { displayEn } from './display.en';
export const displayFr: typeof displayEn = {
  updateAvailable: 'Une nouvelle version du Board est disponible.', reload: 'Recharger',
  label: 'Affichage', style: 'Style', gentle: 'Léger', sharp: 'Net', square: 'Carré', soft: 'Doux', work: 'Travail', library: 'Bibliothèque', workBoard: 'Tableau de travail',
  shortcuts: 'Raccourcis clavier', search: 'Rechercher ou lancer une commande', navigation: 'Aller à une page', move: 'Se déplacer dans une liste',
  open: 'Ouvrir la sélection', close: 'Fermer ou revenir', resize: 'Redimensionner le volet', help: 'Afficher les raccourcis', agents: 'Agents',
  toolCalls: 'Appels d’outil', toolCallModes: { showAll: 'Tout afficher', hideSuccessful: 'Masquer les réussis', hideAll: 'Tout masquer', zen: 'Zen' },
  toolCallsHint: 'Zen montre vos messages et les réponses finales seulement. Le travail masqué tient sur une ligne qui s’ouvre.',
  sound: 'Sons de l’interface', soundOn: 'Activés', soundOff: 'Muet', soundHint: 'Clics tactiles et carillons discrets sur les actions.',
  soundToggleOn: 'Couper les sons de l’interface', soundToggleOff: 'Activer les sons de l’interface',
  more: 'Plus', appearance: 'Apparence', navigationKeys: 'G puis T / W / I / N / L / A / C',
};
