const id={type:'string'},hash={type:'string',pattern:'^[a-f0-9]{64}$'};
const entity={type:'object',properties:{kind:{enum:['theme-tree','tree-topic','path','learning-layer','addition','figure-observation','done-event']},id},required:['kind','id'],additionalProperties:false};
const locator={type:'object',properties:{kind:{enum:['timestamp','page','section']},value:{type:'string',maxLength:200}},required:['kind','value'],additionalProperties:false};
export const knowledgeWriteTool={name:'board_knowledge_write',description:'C8: accept one knowledge revision and its attributed change event atomically. The server confirms and stamps your actor; never supply one. Reuse the exact requestId and parameters after a lost response. If verifying, return and call action receipt with its private token. An earlier result may already exist. Use board_library for tree topics, learning layers, paths and done events; new generic writes to those entities are refused. This primitive does not validate figure semantics.',
  inputSchema:{type:'object',oneOf:[
    {type:'object',properties:{action:{const:'apply'},requestId:{type:'string',format:'uuid'},entity,op:{enum:['create','update','correct','retract','done']},expectedRevision:{anyOf:[hash,{type:'null'}]},reason:{type:'string',maxLength:500,description:'Short change reason. Do not include hints, solutions or answer keys.'},
      value:{type:'object',description:'Accepted entity data. Stored privately, never copied into the change log.'},
      import:{type:'object',properties:{path:{type:'string',description:'Approved import file relative to the learning root. Use board_library to import Tutor tree/path files or convert courses.'},sha256:hash,pointer:{type:'string',description:'RFC 6901 pointer to the object to import.'}},required:['path','sha256','pointer'],additionalProperties:false},
      source:{type:'object',properties:{kind:{const:'artifact'},artifactId:id,sha256:hash,locator},required:['kind','artifactId','sha256','locator'],additionalProperties:false}},
      required:['action','requestId','entity','op','expectedRevision','reason'],additionalProperties:false},
    {type:'object',properties:{action:{const:'receipt'},requestId:{type:'string',format:'uuid'},token:{type:'string',description:'Private token returned by this write. Never include it in a URL or change reason.'}},required:['action','requestId','token'],additionalProperties:false}
  ]}};
export const knowledgeChangesTool={name:'board_knowledge_changes',description:'Read C8 change events by entity, confirmed actor or time range. Returns actor/session, both revisions, reason and pinned source metadata, plus current import/export diagnostics. Never returns entity content, hints, solutions or reference text. Time range: from inclusive, to exclusive. Use nextAfter to continue.',
  inputSchema:{type:'object',properties:{entity,actor:{type:'object',properties:{role:{enum:['agent','tutor','coach']},agentName:{type:'string'},provider:{enum:['claude','codex']},nativeSessionId:{type:'string'}},additionalProperties:false},from:{type:'string',format:'date-time'},to:{type:'string',format:'date-time'},after:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}},additionalProperties:false}};

export const recallTool = {
  name: 'board_recall',
  description: 'Hybrid BM25 + HippoRAG-2 PPR recall across Owner\'s entire Knowledge OS (LLM Wiki, Sources + verbatim passages, Claims, Page Notes, Board Docs, ~/memory notes, Agora, Goals, Sessions, Ingested items). Returns verbatim evidence passages, strict independent two-layer status (seenByOwner + linkedReading between raw PDFs/URLs and explainer artifacts), bi-temporal superseding/contradiction alerts, AND (by default) Owner\'s Adaptive Questioning Briefs for matched concepts so you know his exact mastery, FSRS retention, and recurring Error Book misconceptions before answering or questioning him.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 600, description: 'Topic, question, concept, error symptom, or goal to recall.' },
      limit: { type: 'integer', minimum: 1, maximum: 30, description: 'Max hits to return (default 8).' },
      kinds: { type: 'array', items: { type: 'string', enum: ['wiki', 'concept', 'source', 'claim', 'document', 'memory-note', 'agora', 'goal', 'session'] }, description: 'Optional filter by substrate layer.' },
      verificationStates: { type: 'array', items: { type: 'string', enum: ['verified', 'draft', 'stale', 'contradicted'] }, description: 'Optional filter by verification state.' },
      seenOnly: { type: 'boolean', description: 'When true, return only items Owner has already seen/read (strict two-layer filter).' },
      includeSuperseded: { type: 'boolean', description: 'When true, include bi-temporally superseded items (default false).' },
      includeProfile: { type: 'boolean', description: 'Include Adaptive Questioning Briefs & due FSRS queue for matched concepts (default true).' },
      maxContextChars: { type: 'integer', minimum: 200, maximum: 40000, description: 'Character budget for deduplicated packedContext passages (default 6000).' },
      maxContextTokens: { type: 'integer', minimum: 50, maximum: 10000, description: 'Approximate token budget for packedContext passages.' },
      packContext: { type: 'boolean', description: 'Return deduplicated, context-budgeted grounded snippets with whyMatched and sourceUri (default true).' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export const ingestTool = {
  name: 'board_ingest',
  description: 'Zero-friction ingestion into Owner\'s Knowledge OS from any agent. Ingest a public URL, a local file (Markdown/text/code/HTML/PDF), raw notes, a conversation takeaway (decisions + learnings + optional Error Book patterns & FSRS reviews), or a wiki-synthesis. Immediately indexes verbatim passages, links to Library Tree concepts & active goals, runs A-MEM neighbor evolution (suggesting wiki "Vu dans" updates and flagging contradictions), and supports bi-temporal superseding via supersedesId.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['url', 'file', 'text', 'conversation', 'wiki-synthesis'], description: 'What you are ingesting.' },
      title: { type: 'string', maxLength: 240, description: 'Optional title (auto-extracted from HTML/Markdown/filename when omitted).' },
      url: { type: 'string', maxLength: 2000, description: 'Public http(s) URL when kind="url".' },
      filePath: { type: 'string', maxLength: 1000, description: 'Absolute local file path (supports .md, .txt, code, .html, .pdf) when kind="file".' },
      content: { type: 'string', maxLength: 400000, description: 'Text/Markdown content (required for text/wiki-synthesis; optional override for url/file/conversation).' },
      summary: { type: 'string', maxLength: 1000, description: 'Optional concise summary.' },
      concepts: { type: 'array', items: { type: 'string' }, description: 'Optional explicit Library Tree concept ids.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
      aliases: { type: 'array', items: { type: 'string' }, description: 'Optional aliases for retrieval & automatic wikilink matching.' },
      verificationState: { type: 'string', enum: ['verified', 'draft', 'stale', 'contradicted'], description: 'Verification state of the ingested item.' },
      sourceAgent: { type: 'string', maxLength: 80, description: 'Originating agent or role name.' },
      seenByOwner: { type: 'boolean', description: 'True only if Owner directly read/discussed this item. Defaults to false for raw dropped url/file (PDFs, articles) and true for text/conversation/wiki-synthesis.' },
      persistTo: { type: 'string', enum: ['index-only', 'memory-note', 'wiki-proposal'], description: 'Also write a durable Markdown file to ~/memory/notes (memory-note) or log a wiki synthesis proposal to wiki/log.md (wiki-proposal). Default index-only.' },
      validFrom: { type: 'string', maxLength: 40, description: 'Bi-temporal validity start date (YYYY-MM-DD or ISO).' },
      supersedesId: { type: 'string', maxLength: 240, description: 'Existing item id that this new knowledge supersedes bi-temporally.' },
      explainsSourceId: { type: 'string', maxLength: 240, description: 'Optional raw source/PDF/URL item id that this explanation or synthesis explains. Links both via an explains edge while keeping seenByOwner independent.' },
      claims: {
        type: 'array',
        description: 'Claims with verbatim quotes verified against the ingested content before storage (hallucinated quotes are rejected).',
        items: {
          type: 'object',
          properties: {
            claimId: { type: 'string' },
            quote: { type: 'string' },
            speaker: { type: 'string' },
            kind: { type: 'string' },
            concepts: { type: 'array', items: { type: 'string' } },
            keywords: { type: 'array', items: { type: 'string' } },
            locator: { type: 'string' },
            statedAt: { type: 'string' },
          },
          required: ['quote'],
          additionalProperties: false,
        },
      },
      strictClaims: { type: 'boolean', description: 'When true, fail the ingest if any claim quote is not verbatim in the source text.' },
      syncFsrs: { type: 'boolean', description: 'When true (default), idempotently track matched concepts in FSRS without duplicating cards.' },
      decisions: { type: 'array', items: { type: 'string' }, description: 'Decisions made in a conversation.' },
      learnings: { type: 'array', items: { type: 'string' }, description: 'Concrete learnings or insights from a conversation.' },
      errorPatterns: {
        type: 'array',
        description: 'Optional misconceptions/errors surfaced during the session to log directly into the persistent Error Book.',
        items: {
          type: 'object',
          properties: {
            conceptId: { type: 'string' },
            pattern: { type: 'string' },
            wrongMentalModel: { type: 'string' },
            misconception: { type: 'string' },
            correctMechanism: { type: 'string' },
            triggerContext: { type: 'string' },
            exampleRef: { type: 'string' },
          },
          required: ['pattern', 'correctMechanism'],
          additionalProperties: false,
        },
      },
      fsrsReviews: {
        type: 'array',
        description: 'Optional spaced-repetition recall outcomes (1=Again, 2=Hard, 3=Good, 4=Easy) to update FSRS-5 scheduling atomically.',
        items: {
          type: 'object',
          properties: {
            conceptId: { type: 'string' },
            rating: { type: 'integer', minimum: 1, maximum: 4 },
            source: { type: 'string' },
            note: { type: 'string' },
          },
          required: ['conceptId', 'rating'],
          additionalProperties: false,
        },
      },
    },
    required: ['kind'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

export const learnerProfileTool = {
  name: 'board_learner_profile',
  description: 'Read Owner\'s Adaptive Questioning Profile (Board mastery degree 0-4, FSRS-5 retrievability/stability/urgency, Error Book recurring misconceptions, calibration gap, prerequisites, recommended questioning mode, and exact agentDirective) OR record an FSRS-5 recall review (action="review") or Error Book entry (action="record-error" / "update-error"). Call before explaining, quizzing, or framing technical questions so your prompt matches his real retention.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['profile', 'review', 'record-error', 'update-error'], description: 'Default "profile".' },
      concepts: { type: 'array', items: { type: 'string' }, description: 'Concept ids for action="profile".' },
      query: { type: 'string', maxLength: 400, description: 'Topic/query to match concepts for action="profile".' },
      limit: { type: 'integer', minimum: 1, maximum: 30, description: 'Max concept briefs to return (default 8).' },
      conceptId: { type: 'string', maxLength: 160, description: 'Concept id for action="review" or "record-error".' },
      rating: { type: 'integer', minimum: 1, maximum: 4, description: 'FSRS rating for action="review": 1=Again, 2=Hard, 3=Good, 4=Easy.' },
      source: { type: 'string', maxLength: 80, description: 'Source label for review/error.' },
      note: { type: 'string', maxLength: 800, description: 'Optional note for review or error update.' },
      id: { type: 'string', maxLength: 200, description: 'Error Book entry id for action="update-error".' },
      status: { type: 'string', enum: ['active', 'improving', 'resolved'], description: 'New status for action="update-error".' },
      pattern: { type: 'string', maxLength: 200, description: 'Short pattern name for action="record-error".' },
      wrongMentalModel: { type: 'string', maxLength: 1000, description: 'Wrong mental model for action="record-error".' },
      misconception: { type: 'string', maxLength: 1000, description: 'Alias for wrongMentalModel.' },
      correctMechanism: { type: 'string', maxLength: 1000, description: 'Correct mechanism for action="record-error".' },
      triggerContext: { type: 'string', maxLength: 1000, description: 'Where the error occurred.' },
      exampleRef: { type: 'string', maxLength: 400, description: 'Optional reference id or link.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

export const knowledgeHealthTool = {
  name: 'board_knowledge_health',
  description: 'Audit Owner\'s Knowledge OS & LLM Wiki health: index stats, wiki coverage vs Library Tree, orphan entries, broken [[wikilinks]], uncompiled sources, bi-temporal conflicts/superseded items, FSRS due queue, Error Book hotspots, and prioritized consolidation actions.',
  inputSchema: {
    type: 'object',
    properties: {
      reindex: { type: 'boolean', description: 'Force a fresh full re-sync before computing health (default false).' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
