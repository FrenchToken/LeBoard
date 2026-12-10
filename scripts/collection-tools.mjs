// board_collection: Native flexible Object / CRM / Table primitive for La Régie.
// Replaces static HTML CRMs with live editable SQLite-backed collections (dynamic columns, expandable rows, Kanban, agent actions).

export const collectionTool = {
  name: 'board_collection',
  description:
    'Create, query, and update live editable La Régie Object Collections / CRMs (more flexible than Notion or HubSpot). '
    + 'ALWAYS use board_collection instead of static HTML artifacts for any CRM, co-founder tracker, startup list, salary table, outreach list, or structured pipeline! '
    + 'Actions: "list" (all collections), "create" (from preset crm|cofounders|startups|hiring|custom or custom columns + optional initial records[]), '
    + '"get" (read schema + filtered records by stage/done/query), "add_column"/"update_column"/"remove_column"/"update_schema" (evolve columns & custom row actions dynamically), '
    + '"upsert_records" (bulk add/update 1..250 rows with title, stage, done, fields{}, notes, activity), '
    + '"update_record" (patch one row + log outreach/enrichment activity), "delete_record", "delete_collection".',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [
          'list',
          'create',
          'get',
          'update_schema',
          'add_column',
          'update_column',
          'remove_column',
          'upsert_records',
          'update_record',
          'delete_record',
          'delete_collection',
        ],
      },
      id: { type: 'string', description: 'Collection id or slug.' },
      title: { type: 'string', description: 'Collection title (for create/update_schema).' },
      slug: { type: 'string', description: 'Optional clean URL slug (e.g. "yc-cofounders").' },
      description: { type: 'string', description: 'Short 1-line description.' },
      preset: { type: 'string', enum: ['crm', 'cofounders', 'startups', 'hiring', 'custom'], description: 'Base class preset (default: crm).' },
      projectId: { type: 'string', description: 'Optional project id.' },
      defaultView: { type: 'string', enum: ['table', 'board'] },
      stageOptions: { type: 'array', items: { type: 'string' } },
      columns: {
        type: 'array',
        description: 'Typed columns: [{ id, name, type: text|longtext|select|multiselect|number|currency|checkbox|url|email|date|relation, visibleInTable, options?, currency? }].',
        items: { type: 'object' },
      },
      column: { type: 'object', description: 'Column spec for add_column / update_column.' },
      columnId: { type: 'string', description: 'Column id for update_column / remove_column.' },
      actions: {
        type: 'array',
        description: 'Custom 1-click row actions: [{ id, label, kind: agent_prompt|set_stage|mark_done, promptTemplate?, stageValue? }].',
        items: { type: 'object' },
      },
      records: {
        type: 'array',
        description: 'Rows to upsert: [{ id?, title, stage?, done?, fields?: {}, notes?, activity?: { actor, kind, text } }].',
        items: { type: 'object' },
      },
      recordId: { type: 'string', description: 'Record id for update_record / delete_record.' },
      patch: { type: 'object', description: 'Fields to patch on update_record (title, stage, done, fields, notes, archived, activity).' },
      stage: { type: 'string', description: 'Optional stage filter for get.' },
      done: { type: 'boolean', description: 'Optional done filter for get.' },
      query: { type: 'string', description: 'Optional text search filter for get.' },
    },
    required: ['action'],
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};
