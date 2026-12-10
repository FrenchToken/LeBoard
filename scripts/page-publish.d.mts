// Types for tests that read the board_publish_artifact tool definition.
export declare const publishArtifactTool: { name: string; description: string; inputSchema: { required: string[]; properties: Record<string, any> } };
export declare function readPage(args: { filePath?: string; html?: string }): { html: string; path: string | null };
export declare const statusInputSchema: Record<string, any>;
export declare function withBoardEdition(html: string, url: string): string;
export declare function publishArtifact(base: URL, token: string, args: Record<string, unknown>, source: { provider: string; sessionId: string | null }): Promise<any>;
