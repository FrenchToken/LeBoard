import { pinPrivateRoutineRules } from '../../server/workflow-safe';

/*
 * #435: fictional private routine themes. The owner's real words live only in his data dir (private-routines.json).
 * Importing this file installs them, so each private case keeps its rule with invented words:
 * - « zorwatch »: hidden on routine pages, shown on the Workflows graph (a `graphShown` exception);
 * - « plixmo »: a theme every view hides; « quoklax* »: a prefix; « zeph rax »: two words, any separator;
 * - « blorpix »: hidden by the graph only, even inside a longer word.
 */
export const ROUTINE_RULES = { words: ['zorwatch', 'plixmo', 'quoklax*', 'zeph rax'], graphShown: ['zorwatch'], graphHidden: ['blorpix'] };
// Pinned: a service started later in the test keeps these words and does not fail safe (#435).
pinPrivateRoutineRules(ROUTINE_RULES);
