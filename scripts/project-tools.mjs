// board_project (#193): a Board-owned project for non-code work. The Board proves the caller like board_work.
const uuid = { type: 'string', format: 'uuid', description: 'Stable UUID. Reuse it when you retry this exact call.' };
const project = { type: 'string', minLength: 1, maxLength: 200, description: 'The project id (board:<uuid>) or its slug, from action list. For get, plan and log only: @learning names the Learning page.' };
const line = { type: 'string', minLength: 1, maxLength: 600 };
const day = { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD (a Paris day) or null.' };
const planFields = {
  projectGoal: { type: ['object', 'null'], description: '#450 « But du projet »: what exists when the whole project is over, shown above the goal of the week. Not the week\'s goal. null clears it.', properties: { text: line, due: { ...day, description: 'The day the project should end (YYYY-MM-DD, a Paris day), or null.' }, source: { type: ['string', 'null'], maxLength: 600, description: 'Who set it, in words: "Coach, 18 Nov".' } }, required: ['text'], additionalProperties: false },
  goal: { type: ['object', 'null'], description: 'Goal of the week. null clears it.', properties: { text: line, proof: { type: 'string', maxLength: 600, description: 'What he can show when it is met.' }, due: day, source: { type: 'string', maxLength: 600, description: 'Who set it, in words: "Coach, 16 Nov".' },
    progress: { type: ['object', 'null'], properties: { done: { type: 'integer', minimum: 0 }, total: { type: 'integer', minimum: 1 }, label: { type: 'string', maxLength: 80 } }, required: ['done', 'total', 'label'], additionalProperties: false },
    skill: { type: ['string', 'null'], maxLength: 600 } }, required: ['text', 'proof', 'due', 'source'], additionalProperties: false },
  now: { type: ['object', 'null'], description: 'The one next action. null clears it.', properties: { text: line, who: { type: 'string', minLength: 1, maxLength: 80, description: '"You", "Tutor", an agent name.' },
    minutes: { type: ['integer', 'null'], minimum: 1, maximum: 600 }, note: { type: ['string', 'null'], maxLength: 600 }, link: { type: ['string', 'null'], description: 'Where Start opens: a Board path (/inbox/<id>, /artifacts/<id>) or an http(s) address.' },
    taskId: { type: ['string', 'null'], description: 'Keep the taskId you read: it is the To-dos row Start made.' }, sameAs: { type: ['string', 'null'], description: 'Learning only: a project id whose NOW is the same step. One To-dos row serves both pages.' },
    then: { type: 'array', maxItems: 6, items: { type: 'object', properties: { when: { type: 'string', maxLength: 40 }, text: line }, required: ['when', 'text'], additionalProperties: false } } }, required: ['text', 'who', 'minutes'], additionalProperties: false },
  milestones: { type: 'array', maxItems: 24, items: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 120 }, date: day, text: line, state: { enum: ['planned', 'done'] }, goal: { type: 'boolean', description: 'The milestone that proves the goal.' } }, required: ['id', 'date', 'text', 'state'], additionalProperties: false } },
  courses: { type: 'array', maxItems: 24, items: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 120 }, code: { type: 'string', maxLength: 40 }, title: line, state: { type: 'string', maxLength: 600, description: '"In progress · lecture 1 done", "Planned · from 23 Nov".' }, ref: { type: ['string', 'null'], description: 'A Board course id or an http(s) address.' } }, required: ['id', 'code', 'title', 'state'], additionalProperties: false } },
  trains: { type: 'array', maxItems: 24, description: 'What this project trains. Learning shows "Used in: <project>" beside each one.', items: { type: 'object', properties: { via: { ...line, description: 'The part of the project that trains it.' }, kind: { enum: ['skill', 'concept', 'course'] }, ref: { type: 'string', minLength: 1, maxLength: 2000, description: 'skill: a competences.md id (core:evals). concept: a Learn topic id. course: a Board course id or an http(s) address.' }, label: { type: 'string', minLength: 1, maxLength: 120 } }, required: ['via', 'kind', 'ref', 'label'], additionalProperties: false } },
  resources: { type: 'array', maxItems: 24, description: 'Resources the record carries itself: Learning\'s pages, files, courses and links; a project\'s courses. A project\'s pages, files and URLs use link.', items: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 120 }, kind: { enum: ['page', 'file', 'course', 'url'] }, ref: { type: 'string', minLength: 1, maxLength: 2000 }, title: line, sub: { type: ['string', 'null'], maxLength: 600 } }, required: ['id', 'kind', 'ref', 'title'], additionalProperties: false } },
  cards: { type: 'array', maxItems: 24, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Inbox card ids this page waits on (Waiting for you shows them while they are open).' },
};
const revision = { type: 'integer', minimum: 1, description: 'The project revision you read with get or list. A stale revision is refused with the current one.' };
const todo = { type: 'string', minLength: 1, maxLength: 200, description: 'The to-do id (todo:<uuid>) from get: tasks of kind todo, or obsolete for todo_restore.' };
// #365: a task's one-line parts, and the links or paths that prove it.
const taskLine = { type: 'string', minLength: 1, maxLength: 300 };
const links = { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 2000 } };
// Chantier 3: the project's work mode, never per card.
const workMode = { enum: ['A', 'B', 'C', null], description: 'A: automatic loop on his benchmark and tests. B: he builds and explains the core piece. C: pure learning. null: not set.' };
export const projectTool = {
  name: 'board_project',
  description: 'Follow a non-code project on the Board: a title, a plan, a Home page, tasks, Markdown notes, linked pages, file paths and URLs (Work → project page, /projects/<slug>). '
    + 'Use it when Owner asks you to follow a project that has no GitHub ticket. The project opens on « Accueil »: its Home page (home), else its plan (plan). '
    + 'The Markdown body shows only under « Notes ». The status lives in the Home page or the plan, never in the body. '
    + 'list: the local projects with their counts, and labels (his to-do label set). get: one project page (its body, tasks of both stores, linked pages without their bodies, files, URLs). '
    + 'create: a new project, with an optional Markdown body (its notes); the same requestId returns the same project. '
    + 'Right after create, fill plan (projectGoal, goal, now, milestones) or publish a Home page: else Accueil opens empty. create and get return next while Accueil has neither. '
    + 'body: replace the whole Markdown body (headings, lists, tables, links) with the revision you read; read it with get first and keep what Owner wrote. '
    + 'rename: change the title with the revision you read; the address (slug) stays. describe: old name of body, limited to 4000 characters. '
    + 'A stale revision is refused with PROJECT_STALE and the current revision: read again, merge, retry. '
    + 'add_task (#365): a task in this project, with who acts as a field, never a title prefix (no « À TOI · », « AGENT … · »). owner: "owner" (his to-do: he ticks it, in his Inbox under « Tes tâches » and on the project page) or "me" (your own task: you start it and finish it with task_state). '
    + 'Required: why (one line: why the task exists) and doneWhen (one testable line: when it is finished). owner "owner" also requires origin {by, at, quote}: who asked, when (YYYY-MM-DD or date-time), his exact words if he asked. '
    + 'A missing field is refused with PROJECT_TASK_FIELDS, missing and a one-line hint. files: optional paths or links the task needs. due is YYYY-MM-DD (a Paris day) or an ISO date-time with offset. '
    + 'Record every task Owner gives you that is not code (#337): give label, one word from his label set (list returns labels; any other word is refused with PROJECT_TASK_LABEL_UNKNOWN and the set), '
    + 'and backlog: true for something far off (it goes to his Backlog fold, never Today). The Board records you as the agent he asked, with the date; his Work › Asked view lists it. '
    + 'Do not give him work an agent can do: a sub-agent\'s work or a well-explained ticket is your task (owner "me"), started at once. '
    + 'Code work is a GitHub ticket started with board_work instead. get returns each task\'s owner (null: his), label, backlog, createdBy, why, origin, doneWhen, result, proof and files. '
    + 'task_state (#365): only on your own task (owner you). start: à faire → en cours. done: needs result (one line: what was done) and at least one proof or file (a PR, an /artifacts/<id> page, a path); the Board writes its Since-yesterday row itself, so do not log it again. '
    + 'drop: needs reason. done_by_Owner: on HIS task that you recorded, when he did it outside the Board (he said so, or a proof exists): needs result and a proof; give quote, his exact words, when he said it; his task closes with that note. '
    + 'Any other write (his task, another agent\'s task) is refused with TASK_NOT_YOURS and you never tick his tasks. '
    + 'link: a Board page (kind page, ref = page id), an absolute local file path (kind file; the Board reads it only to show it to Owner: a preview and Reveal in Finder) or an http(s) URL; the same link twice returns the first. unlink: remove a link only; the page stays in Library. '
    + 'home (#381, #450): page = the id of the project\'s living page, a Board HTML page that explains the project (what it is for, where it stands, what he asked and who has it, what he must do now, drawn and interactive). '
    + 'The project opens on it, in its first tab « Accueil » (Home), at full width, with "updated <date> by <you>" and your latest version note as "What changed". The Markdown body is under « Notes ». It also links the page. Publish a new version of that page to update it; null clears it. '
    + 'It is the one page that says where the project stands: a state line reads the Board\'s data (tasks, tickets, cards) or names its source and date, never a hand-typed number the Board can compute. A status elsewhere goes in the plan, the ticket or a card; republish the same id, never a second status page. An audit argues and decides; the Home page can link it. '
    + 'audit (#286, #450): page = the id of the project\'s opening audit. It has its own tab « Audit », never Accueil: home and audit are two slots, and a project without a Home page shows its plan (project goal, timeline, NOW) under Accueil. Use home for the living page, audit for the audit only. '
    + 'First Home page: board_publish_artifact with title, project ("none" or a configured id), purpose "explain", reason "asked", origin "work", localProject (this slug) and localOnly true when it shows real captures; then home with page = its id. Update: republish the same id (purpose status is refused). '
    + 'To file a new page in a project, publish it with board_publish_artifact and localProject. An unknown project is refused with the available slugs. '
    + 'plan (#275): the page\'s sections: projectGoal (#450, « But du projet »: what is built at the end of the project, text, due, source; set it first, the week\'s goal is one step of it), goal of the week (text, proof, due, source), NOW (the one next action: who, minutes), milestones, courses, trains, resources and cards. '
    + 'Each field you give replaces the stored one; give expectedPlanRevision as read with get (plan.plan.revision, 0 when none). PLAN_STALE: read again, merge, retry. Keep what Owner wrote. '
    + 'log: one row of Since yesterday ("Morning brief v2 installed", result "Installed · 5 sections"). get returns the plan with his open cards and Since yesterday. '
    + 'project @learning is the Learning page: get, plan and log only. '
    + 'todo_obsolete (#287): one of his open to-dos in this project no longer applies (todo = its id from get, kind todo; reason required, 1 to 300 characters, what changed). '
    + 'It leaves his open, late and Today lists and every count; nothing is ticked or deleted. His project page folds it under Obsolete with your reason, your name and the date, and he restores it with one click. '
    + 'Use it only when the to-do truly no longer applies; never to tick work done. An unknown id is refused with PROJECT_TODO_NOT_FOUND and his open to-dos; a ticked one with PROJECT_TODO_DONE. '
    + 'todo_restore: put an obsolete to-do back in his lists, as it was. get lists obsolete to-dos under obsolete. '
    + 'His own row menu (#336): a to-do of kind todo in get carries postponed (each {from, to, reason, at}: he moved its date, reason optional); '
    + 'closed lists the to-dos he closed as not needed, with his reason (null when he gave none). Read both and adapt: do not ask him again why, do not re-add a closed to-do. '
    + 'A to-do he closed is refused for todo_obsolete with PROJECT_TODO_CLOSED. '
    + 'relate (#339): make project a sub-project of parent (id or slug); parent null removes the relation. One parent per project; a cycle (a project inside itself or inside one of its sub-projects) is refused with PROJECT_PARENT_CYCLE and the chain. '
    + 'Nothing moves: each project keeps its tasks, pages and address. The parent page lists its sub-projects with their open, late and due-today counts and NOW, and its counts, Since yesterday and Work views include the sub-projects\' tasks, each marked with its project; the child page shows the parent as a breadcrumb. '
    + 'get returns parent, children (with counts and now) and subTasks (each with its project); list returns parentId and treeCounts (the project and all its sub-projects). Use relate instead of a "Sub-project:" link. '
    + 'work_mode: the project\'s mode, stored once on the project, never per card. A: automatic loop on his benchmark and tests. B: he builds and explains the core piece. C: pure learning. null clears it. create also takes workMode; get and list return it.',
  inputSchema: { type: 'object', oneOf: [
    { type: 'object', properties: { action: { const: 'list' } }, required: ['action'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'get' }, project }, required: ['action', 'project'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'create' }, title: { type: 'string', minLength: 1, maxLength: 180 }, description: { type: 'string', maxLength: 4000, description: 'Old name of body.' }, body: { type: 'string', maxLength: 20000, description: 'Markdown notes, shown under « Notes », never on Accueil. Put the status in plan or home.' }, workMode, requestId: uuid }, required: ['action', 'title', 'requestId'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'describe' }, project, description: { type: 'string', maxLength: 4000 }, expectedRevision: revision }, required: ['action', 'project', 'description', 'expectedRevision'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'body' }, project, body: { type: 'string', maxLength: 20000, description: 'The whole new Markdown body. It replaces the old one.' }, expectedRevision: revision }, required: ['action', 'project', 'body', 'expectedRevision'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'rename' }, project, title: { type: 'string', minLength: 1, maxLength: 180 }, expectedRevision: revision }, required: ['action', 'project', 'title', 'expectedRevision'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'add_task' }, project, runMode: { enum: ['direct', 'subagent'], description: 'When Run is clicked, handle the ticket yourself or delegate from your own conversation.' }, title: { type: 'string', minLength: 1, maxLength: 600, description: 'What to do, as a short verb phrase (À faire). No owner prefix.' }, due: { type: ['string', 'null'], description: 'YYYY-MM-DD (Paris day) or an ISO date-time with offset. Omit or null: no date.' },
      owner: { enum: ['owner', 'me'], description: 'Who acts. owner: his to-do, he ticks it. me: your own task, you start and finish it with task_state.' },
      why: { ...taskLine, description: 'One line: why this task exists (Pourquoi).' },
      doneWhen: { ...taskLine, description: 'One testable line: when it is finished (Fini quand).' },
      origin: { type: 'object', description: 'Where it comes from (D\'où ça vient). Required when owner is owner. Default for your own task: you, now.', properties: { by: { type: 'string', minLength: 1, maxLength: 80, description: '"Owner", or an agent name.' }, at: { type: 'string', description: 'YYYY-MM-DD or an ISO date-time with offset.' }, quote: { type: 'string', minLength: 1, maxLength: 600, description: 'His exact words, when he asked.' } }, required: ['by', 'at'], additionalProperties: false },
      files: { ...links, description: 'Optional: paths or links the task needs (absolute paths, http(s) links, /artifacts/<id>).' },
      label: { type: 'string', minLength: 1, maxLength: 32, description: 'One word from his label set (action list returns labels). Another word is refused with the set.' },
      backlog: { type: 'boolean', description: 'true: someday, not soon. It goes to his Backlog fold, never Today or Late.' }, requestId: uuid }, required: ['action', 'project', 'title', 'owner', 'why', 'doneWhen', 'requestId'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'task_state' }, project, task: { type: 'string', minLength: 1, maxLength: 200, description: 'The task id (todo:<uuid>) from add_task or get.' },
      state: { enum: ['start', 'done', 'drop', 'done_by_Owner'], description: 'start, done or drop: your own task only. done_by_Owner: his task you recorded, done by him outside the Board.' },
      result: { ...taskLine, description: 'done and done_by_Owner: one line, what was done (Ce qui a été fait).' },
      proof: { ...links, description: 'done and done_by_Owner: at least one proof or file: a PR link, an /artifacts/<id> page, an absolute path.' },
      files: { ...links, description: 'Paths or links the work produced.' },
      reason: { ...taskLine, description: 'drop: why the task is no longer needed.' },
      quote: { type: 'string', minLength: 1, maxLength: 600, description: 'done_by_Owner: his exact words when he said he did it.' } }, required: ['action', 'project', 'task', 'state'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'link' }, project, kind: { enum: ['page', 'file', 'url'] }, ref: { type: 'string', minLength: 1, maxLength: 2000, description: 'page: the page id. file: an absolute path. url: an http or https address.' }, title: { type: 'string', maxLength: 180, description: 'Optional. Default: the page title, the file name or the URL.' }, requestId: uuid }, required: ['action', 'project', 'kind', 'ref', 'requestId'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'unlink' }, project, linkId: { type: 'string', format: 'uuid' } }, required: ['action', 'project', 'linkId'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'plan' }, project, ...planFields, expectedPlanRevision: { type: 'integer', minimum: 0, description: 'The plan revision you read with get; 0 when the page has no plan yet.' } }, required: ['action', 'project', 'expectedPlanRevision'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'log' }, project, text: line, result: { type: ['string', 'null'], maxLength: 600, description: 'The result in a few words.' }, requestId: uuid }, required: ['action', 'project', 'text', 'requestId'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'todo_obsolete' }, project, todo, reason: { type: 'string', minLength: 1, maxLength: 300, description: 'Why it no longer applies, in one short sentence he reads on the page: "The model was chosen on 12 Nov; this comparison is no longer needed."' } }, required: ['action', 'project', 'todo', 'reason'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'todo_restore' }, project, todo }, required: ['action', 'project', 'todo'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'audit' }, project, page: { type: ['string', 'null'], minLength: 1, maxLength: 80, description: 'The Board page id (from board_publish_artifact), or null to clear.' } }, required: ['action', 'project', 'page'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'home' }, project, page: { type: ['string', 'null'], minLength: 1, maxLength: 80, description: 'The Board page id (from board_publish_artifact), or null to clear.' } }, required: ['action', 'project', 'page'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'relate' }, project: { ...project, description: 'The sub-project: its id (board:<uuid>) or slug.' }, parent: { type: ['string', 'null'], minLength: 1, maxLength: 200, description: 'The parent project (id or slug), or null to remove the parent.' } }, required: ['action', 'project', 'parent'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'work_mode' }, project, workMode }, required: ['action', 'project', 'workMode'], additionalProperties: false },
  ] },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

// board_work_item (15/11): a Work item as a page. Read it, replace its Markdown body, or rename it, against what you read.
const item = { type: 'string', minLength: 1, maxLength: 300, description: 'The item: a local task id (local:<uuid>), a to-do id, a GitHub issue id (github:<node>) or owner/repo#12.' };
export const workItemTool = {
  name: 'board_work_item',
  description: 'Read or write the page of one Work item: a GitHub issue, a local task or one of his to-dos (Work → item page, /work/item/<id>). '
    + 'get: its title, Markdown body, body revision, source and links. '
    + 'body: replace the whole Markdown body with the revision you read with get; keep what Owner wrote. A GitHub issue body is written back to GitHub. '
    + 'rename: change the title; give the title you read as expectedTitle. '
    + 'A changed item is refused with WORK_ITEM_STALE and its current text: read again, merge, retry. WORK_ITEM_SYNC_FAILED: GitHub did not take the write; nothing was retried. '
    + 'It never moves, ticks or deletes an item: use board_work for your work state. For a local project page, use board_project.',
  inputSchema: { type: 'object', oneOf: [
    { type: 'object', properties: { action: { const: 'get' }, item }, required: ['action', 'item'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'body' }, item, body: { type: 'string', maxLength: 20000, description: 'The whole new Markdown body.' }, expectedRevision: { type: 'string', pattern: '^[0-9a-f]{16}$', description: 'The revision you read with get.' } }, required: ['action', 'item', 'body', 'expectedRevision'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'rename' }, item, title: { type: 'string', minLength: 1, maxLength: 180 }, expectedTitle: { type: 'string', description: 'The title you read with get.' } }, required: ['action', 'item', 'title', 'expectedTitle'], additionalProperties: false },
  ] },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
