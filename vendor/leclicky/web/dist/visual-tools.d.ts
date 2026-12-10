import { type ValidationResult, type VisualBrief, type VisualCommand } from '@leclicky/core/visual';
import type { ToolSpec } from '@leclicky/core/contracts';
export declare const VISUAL_DIRECTOR_TOOL_NAMES: Set<string>;
export declare const VISUAL_DIRECTOR_TOOLS: ToolSpec[];
export declare function parseVisualBriefToolArgs(args: unknown): ValidationResult<VisualBrief>;
export declare function parseVisualControlToolArgs(args: unknown): ValidationResult<{
    blockId?: string;
    command: VisualCommand;
}>;
//# sourceMappingURL=visual-tools.d.ts.map