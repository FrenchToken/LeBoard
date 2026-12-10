export interface BoardTool { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, boolean> }
export declare function boardTools(options?: { managed?: boolean }): BoardTool[];
export declare const boardToolSchema: (name: string) => Record<string, unknown> | null;
