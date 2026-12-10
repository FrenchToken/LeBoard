// Types for tests that read the board_document tool definition.
export declare const documentTool: { name: string; description: string; inputSchema: { required: string[]; properties: Record<string, any> } };
export declare function documentAssets(list: { path: string; filePath?: string; text?: string }[] | undefined): ({ path: string; text: string } | { path: string; base64: string })[] | undefined;
export declare function documentCall(base: URL, token: string, args: Record<string, unknown>, source: { provider: string; sessionId: string | null }): Promise<any>;
