import { configureLibraryDomains } from '../../shared/artifact-library';
import type { BoardDisplaySettings } from '../../shared/board-settings';
import { learningAxes } from './learningAxes';
import { knowledgeDomains } from './knowledge';
/** Called once before mounting: supplied metadata places evidence; it never supplies levels. */
export function applyLearningDisplay(settings: BoardDisplaySettings): void {
  configureLibraryDomains(settings.learningAxes ?? {version:1,axes:[],pendingSplit:[]});
  Object.assign(learningAxes, settings.learningAxes ?? {version:1,axes:[],pendingSplit:[]});
  Object.assign(knowledgeDomains, settings.knowledgeDomains ?? {version:1,concepts:{}});
}
