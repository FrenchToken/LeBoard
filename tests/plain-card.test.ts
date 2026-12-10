import test from 'node:test';
import assert from 'node:assert/strict';
import { rawDataIn, rawDataInCard } from '../shared/plain-card';

test('#610: the checker finds what the 26/11 repair card pasted, and passes a plain card', () => {
  // The words of card input:73f15ab5, synthetic values in the same shapes.
  assert.deepEqual(rawDataIn('Owner chooses one of two options. Then click "Check again".'), ['third-person']);
  assert.deepEqual(rawDataIn('See CLAUDE.md:34 and today.json:531.').sort(), ['file-path', 'line-number']);
  assert.deepEqual(rawDataIn('Last refresh at 16:16 UTC.'), ['utc-time']);
  assert.deepEqual(rawDataIn('Read ~/projects/x/server/coach.ts first.'), ['file-path']);
  assert.deepEqual(rawDataIn('{"enabled": true}'), ['raw-json']);
  assert.deepEqual(rawDataIn('2026-11-26T14:18:00Z'), ['utc-time']);
  assert.deepEqual(rawDataIn('Le Tuteur passerait de 1 à 2 réveils par jour (08:00, 18:00). Appliquer au prochain passage ?'), []);
  assert.deepEqual(rawDataIn('Ouvre [Plan](/artifacts/launch-plan) pour la lire.'), []);
  assert.deepEqual(rawDataInCard({ schema: 'board.question/1', title: 'Réglages du Coach', ask: 'Le Coach serait activé. Appliquer au prochain passage ?', context: [{ type: 'text', md: 'Rien ne change sans ton accord.' }], options: [{ id: 'approve', label: 'Appliquer' }] }), []);
  assert.deepEqual(rawDataInCard({ context: [{ type: 'code', lang: 'json', source: '{}' }] }), ['raw-json']);
});

test('#610 review: product names spelled like files are words; real paths still count', () => {
  assert.deepEqual(rawDataIn('Le Board tourne sur Node.js, avec Next.js et D3.js.'), []);
  assert.deepEqual(rawDataIn('Voir server/node.js.'), ['file-path']);
  assert.deepEqual(rawDataIn('Voir CLAUDE.md.'), ['file-path']);
  assert.deepEqual(rawDataIn('Lance index.js.'), ['file-path']);
});
