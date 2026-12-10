import type { QuestionBlock, FigureBlock } from '../../shared/attention';
import type { CardScene } from '../../shared/question-preview';
import { CardScenePanel } from './CardPreview';
import { BlockView, type StepPick } from './Question';

/*
 * #384: a card's or a part's context. Text, steps, code and refs draw one by one. The `figure` blocks of one context
 * are one figure: the one without `when` is the case with nothing chosen, and each `when: "<part>=<option>"` is the
 * same figure in that option's state. The figure stays at the place of its first block and changes in place when he
 * picks an option (dessin, rule 19).
 */
export function ContextBlocks({ blocks, part, choiceOf, stepPick, keyPrefix = '' }: { blocks: QuestionBlock[]; part: string | null;
  /** The option chosen (draft or answer) for a part, or for the card's single question with `null`. */
  choiceOf: (part: string | null) => string | null; stepPick?: StepPick; keyPrefix?: string }) {
  const figures = blocks.filter((block): block is FigureBlock => block.type === 'figure');
  const first = blocks.findIndex(block => block.type === 'figure');
  const figure = figures.length ? figureScene(figures, part) : null;
  return <>{blocks.map((block, i) => block.type === 'figure'
    ? i === first && figure ? <div key={`${keyPrefix}${i}`} className="context-figure" data-figure-part={figure.part ?? undefined} data-viewing={choiceOf(figure.part) ?? undefined}>
      <CardScenePanel still preview={figure.preview} viewing={choiceOf(figure.part)} /></div> : null
    : <BlockView key={`${keyPrefix}${i}`} block={block} stepPick={stepPick} />)}</>;
}

/** The figure's scenes: today (no `when`), and one per option it names. All variants name the same part. */
export function figureScene(figures: FigureBlock[], part: string | null) {
  const scene = ({ type, when, ...rest }: FigureBlock): CardScene => rest;
  const base = figures.find(figure => !figure.when) ?? figures[0];
  const keyed = figures.filter(figure => figure.when).map(figure => { const [a, b] = figure.when!.includes('=') ? figure.when!.split('=') : [part, figure.when!]; return { part: a ?? null, option: b, figure }; });
  const owner = keyed[0]?.part ?? part;
  return { part: owner, preview: { today: scene(base), options: Object.fromEntries(keyed.filter(item => item.part === owner).map(item => [item.option, scene(item.figure)])) } };
}
