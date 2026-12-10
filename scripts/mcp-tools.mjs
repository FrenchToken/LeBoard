// board_mcp: self-service MCP connector management for agents (list, catalog, connect + live test, toggle, remove, export).

export const mcpTool = {
  name: 'board_mcp',
  description:
    'Manage La Régie external MCP connectors and read La Régie MCP export configs so agents can connect integrations themselves. '
    + 'Use action "catalog" to browse 1-click presets (github, linear, notion, google-drive, slack, figma, sentry, supabase, stripe, postgres, playwright, filesystem, custom-http, custom-stdio), '
    + '"list" to list configured connectors (masked headers only) and their discovered tools, '
    + '"connect" to add a connector (accepts presetId + optional overrides, auto-tests initialize + tools/list by default), '
    + '"test" to run a live JSON-RPC probe on an existing connector id, '
    + '"update" or "toggle" to edit/enable/disable a connector, '
    + '"remove" to delete a connector, or "export_config" to retrieve client snippets (claude-code, claude-desktop, codex, cursor, antigravity).',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['catalog', 'list', 'connect', 'update', 'test', 'toggle', 'remove', 'export_config'],
        description: 'Operation to perform on MCP connectors.',
      },
      id: { type: 'string', minLength: 1, maxLength: 120, description: 'Connector id (for update, test, toggle, remove).' },
      presetId: {
        type: 'string',
        minLength: 1,
        maxLength: 64,
        description: 'Optional preset id from action "catalog" (e.g. github, linear, notion, slack, figma, supabase, playwright, postgres, custom-http, custom-stdio).',
      },
      name: { type: 'string', minLength: 1, maxLength: 120, description: 'Display name of the connector (defaults to preset name when presetId is given).' },
      description: { type: 'string', maxLength: 400, description: 'Short description of what this connector provides.' },
      transport: { type: 'string', enum: ['http', 'stdio'], description: 'MCP transport (defaults to preset transport or "http").' },
      url: { type: 'string', maxLength: 2048, description: 'Remote Streamable HTTP / SSE endpoint URL (for transport "http").' },
      headers: {
        type: 'array',
        maxLength: 24,
        description: 'Optional HTTP headers (e.g. [{ name: "Authorization", value: "Bearer ..." }]). Stored encrypted at rest with AES-256-GCM.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 80 },
            value: { type: 'string', maxLength: 4096 },
          },
          required: ['name', 'value'],
          additionalProperties: false,
        },
      },
      command: { type: 'string', maxLength: 256, description: 'Local executable command (for transport "stdio", single-user local mode only).' },
      args: {
        type: 'array',
        maxItems: 64,
        items: { type: 'string', maxLength: 512 },
        description: 'Command arguments for local stdio transport.',
      },
      env: {
        type: 'object',
        additionalProperties: { type: 'string', maxLength: 4096 },
        description: 'Optional environment variables for local stdio transport (encrypted at rest).',
      },
      enabled: { type: 'boolean', description: 'Whether the connector is enabled (default true on connect; required for toggle).' },
      autoTest: { type: 'boolean', description: 'On "connect", immediately run a live JSON-RPC initialize + tools/list probe (default true).' },
      client: {
        type: 'string',
        enum: ['claude-code', 'claude-desktop', 'codex', 'cursor', 'antigravity'],
        description: 'Optional filter for action "export_config".',
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
