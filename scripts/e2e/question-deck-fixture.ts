import type { QuestionPart } from '../../shared/attention';

/*
 * A synthetic redesign page for the question deck e2e: five tall sections and eight parts.
 * Each part changes one region of the page (`data-mb-step`), placed low in its section,
 * so a part beside the top of its section would leave the change below the fold.
 */
const spec = [
  { id: 'edges', title: 'Edges', ask: 'Which edges should panels have?', section: 0, at: 160, options: [['square', 'Square, straight lines'], ['soft', 'Soft, 6 px corners'], ['round', 'Round, 14 px corners']] },
  { id: 'density', title: 'Density', ask: 'How dense should rows be?', section: 0, at: 620, options: [['compact', 'Compact rows'], ['comfortable', 'Comfortable rows']] },
  { id: 'sidebar', title: 'Sidebar', ask: 'What should the sidebar show?', section: 1, at: 420, options: [['names', 'Names only'], ['counts', 'Names and counts'], ['icons', 'Icons only']] },
  { id: 'today', title: 'Today', ask: 'What should open the Today page?', section: 2, at: 140, options: [['next', 'The one next thing'], ['list', 'The full list']] },
  { id: 'lists', title: 'Lists', ask: 'How should a long list end?', section: 2, at: 640, options: [['more', 'A "Show more" line'], ['all', 'Every row at once']] },
  { id: 'cards', title: 'Cards', ask: 'Where should a card show its sender?', section: 3, at: 300, options: [['top', 'On the first line'], ['foot', 'Under the question']] },
  { id: 'motion', title: 'Motion', ask: 'How should a new row arrive?', section: 3, at: 700, options: [['slide', 'Slide in'], ['none', 'Appear at once']] },
  { id: 'footer', title: 'Footer', ask: 'What should the footer hold?', section: 4, at: 480, options: [['send', 'Only the Send action'], ['status', 'Send and the saved state']] },
] as const;

export const deckParts: QuestionPart[] = spec.map(part => ({
  id: part.id, title: part.title, ask: part.ask, step: part.id,
  options: part.options.map(([id, label]) => ({ id, label, preview: { choice: `${part.id}=${id}` } })),
}));

const SECTION_HEIGHT = 1100;
const REGION_HEIGHT = 240;

/** The page: each region shows its part's current option and redraws when the Board applies one. */
export function deckPageHtml(): string {
  const sections = [0, 1, 2, 3, 4].map(index => {
    const regions = spec.filter(part => part.section === index).map(part => `
      <div class="region" id="${part.id}" data-mb-step="${part.id}" style="top:${part.at}px">
        <p class="region__name">${part.title}</p>
        <p class="region__value" data-value="${part.id}">${part.options[0][1]}</p>
        <div class="region__mock" data-mock="${part.id}"><span></span><span></span><span></span></div>
      </div>`).join('');
    return `<section class="screen"><h2>Screen ${index + 1}</h2><p class="lead">A synthetic screen. The marked region changes with its question.</p>${regions}</section>`;
  }).join('');
  const labels = Object.fromEntries(spec.map(part => [part.id, Object.fromEntries(part.options.map(([id, label]) => [id, label]))]));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root { color-scheme: light dark; --ink: #1d1b18; --muted: #6b665e; --line: rgba(60,48,30,.18); --fill: #f1efea; --mark: #4c6ef5; }
@media (prefers-color-scheme: dark) { :root { --ink: #ece9e3; --muted: #a39e95; --line: rgba(255,245,230,.18); --fill: #2b2a27; --mark: #8199ff; } }
body { margin: 0; font: 17px/1.5 -apple-system, system-ui, sans-serif; color: var(--ink); background: transparent; }
.screen { position: relative; height: ${SECTION_HEIGHT}px; padding: 32px 40px; box-sizing: border-box; border-bottom: 0.5px solid var(--line); }
.screen h2 { margin: 0 0 8px; font-size: 24px; font-weight: 600; }
.lead { margin: 0; color: var(--muted); }
.region { position: absolute; left: 40px; right: 40px; height: ${REGION_HEIGHT}px; box-sizing: border-box; padding: 20px; border: 0.5px solid var(--line); background: var(--fill); }
.region__name { margin: 0; color: var(--muted); font-size: 14px; }
.region__value { margin: 4px 0 16px; font-size: 20px; font-weight: 600; }
.region__mock { display: flex; gap: 12px; }
.region__mock span { flex: 1; height: 80px; border: 1px solid var(--ink); }
.region.is-changed { outline: 2px solid var(--mark); outline-offset: 4px; }
html[data-edges="soft"] [data-mock="edges"] span { border-radius: 6px; }
html[data-edges="round"] [data-mock="edges"] span { border-radius: 14px; }
html[data-density="compact"] [data-mock="density"] span { height: 40px; }
html[data-sidebar="icons"] [data-mock="sidebar"] span:not(:first-child) { opacity: .2; }
html[data-cards="foot"] [data-mock="cards"] { flex-direction: column-reverse; }
html[data-motion="none"] [data-mock="motion"] span { border-style: dashed; }
</style></head><body>${sections}
<script>
var labels = ${JSON.stringify(labels)};
window.masterBoard = { apply: function (choice) {
  document.documentElement.setAttribute('data-' + choice.part, choice.option);
  document.documentElement.dataset.mbLast = choice.part + '=' + choice.option;
  var value = document.querySelector('[data-value="' + choice.part + '"]');
  if (value && labels[choice.part]) value.textContent = labels[choice.part][choice.option] || choice.option;
  var regions = document.querySelectorAll('.region');
  for (var i = 0; i < regions.length; i++) regions[i].classList.toggle('is-changed', regions[i].id === choice.part);
} };
</script></body></html>`;
}
