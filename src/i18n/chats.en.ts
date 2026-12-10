/*
 * The chat list and the relationship graph, English. "Last interaction" is the
 * source's own latest interaction, never "your last message"; when the source
 * gives none, its latest activity is shown and called that.
 */

const count = new Intl.NumberFormat('en-GB');
const num = (n: number) => count.format(n);
const p = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

export const chatsEn = {
  listLabel: 'Chats',
  count: (n: number) => p(n, 'chat', 'chats'),
  countOf: (shown: number, total: number) => `${num(shown)} of ${num(total)}`,
  searchLabel: 'Search chats',
  searchPlaceholder: 'Search',
  clearSearch: 'Clear the search',

  views: { label: 'View', list: 'List', graph: 'Graph' },

  /** The list's own menu, beside its title: the rarer views and actions. */
  rail: { more: 'More', moreLabel: 'List actions', graph: 'Show as graph' },

  /** One word for where a conversation stands, when the native chat does not say it. */
  status: { seen: (when: string) => `Seen ${when}` },

  sort: {
    menu: 'Sort and group',
    label: (by: string, dir: string) => `Sort: ${by}, ${dir}`,
    by: 'Sort by',
    options: { interaction: 'Last interaction', name: 'Title', provider: 'Provider', attention: 'Needs you' },
    short: { interaction: 'Recent', name: 'Title', provider: 'Provider', attention: 'Needs you' },
    hints: {
      interaction: 'The latest interaction the source reports; its latest activity when it reports none. A subagent never moves its parent.',
      name: 'The name shown here: yours when you renamed the chat.',
      provider: 'Claude Code, Codex, then other agents; newest first within each.',
      attention: 'Questions and practice checks waiting for you, including those of its subagents, then an open process.',
    },
    direction: 'Direction',
    dirs: {
      interaction: { desc: 'Newest first', asc: 'Oldest first' },
      name: { asc: 'A to Z', desc: 'Z to A' },
      provider: { asc: 'Claude Code first', desc: 'Codex first' },
      attention: { desc: 'Most waiting first', asc: 'Least waiting first' },
    },
    toggleDirection: (current: string) => `Reverse the order (now: ${current})`,
    groupByProject: 'Group by project',
    expandAll: 'Open every project',
    collapseAll: 'Close every project',
  },

  filters: {
    button: 'Filters',
    active: (n: number) => `Filters, ${num(n)} active`,
    panel: 'Filters',
    provider: 'Provider',
    all: 'All',
    claudeShort: 'Claude',
    waiting: 'Waiting',
    activeNow: 'Active',
    needsYou: 'Only chats waiting for you',
    project: 'Project',
    allProjects: 'All projects',
    live: 'Activity',
    archive: 'Archive',
    clearAll: 'Clear filters',
    chipNeeds: 'Waiting for you',
    chipArchived: 'Archived only',
    chipAll: 'Including archived',
    activeList: 'Active filters',
    remove: (label: string) => `Remove the filter ${label}`,
  },

  sections: { needsYou: 'Needs you', working: 'Working', recent: 'Recent', pinned: 'Pinned', allChats: 'All chats', mainChats: 'Main conversations', noProject: 'No project' },

  /** The always-visible controls above the list: which agents, which project, and how the list is laid out. */
  quick: {
    label: 'Show',
    provider: 'Agents from',
    project: 'Project',
    layout: 'List layout',
    byState: 'By state',
    byStateHint: 'What needs you, what works, then the rest.',
    byProject: 'By project',
    recent: 'Recent interactions',
    byProjectHint: 'One section per project, newest first inside each.',
    recentHint: 'One list, newest interaction first. Each chat keeps its project and folder under its title.',
    folderTitle: (path: string) => `Folder: ${path}`,
  },

  /*
   * Workers: subagents (a proven `spawnedBy`) and background jobs proven by a
   * native receipt (`worker`). Never recognised from a name or a folder.
   */
  workers: {
    hidden: (n: number) => `${p(n, 'worker chat', 'worker chats')} hidden`,
    hiddenTitle: 'Projects holding only subagents are left out of the list. Those chats stay under their parent, in search and in filters. Scheduled tasks keep their own section. Nothing is archived.',
    foot: (groups: number) => `${p(groups, 'worker-only project', 'worker-only projects')} hidden`,
    show: 'Show',
    hide: 'Hide them',
    toggle: 'Show worker-only projects',
    toggleHint: 'Projects whose chats are all subagents or background sessions. Display only.',
    chip: 'Worker projects shown',
    groupTag: 'workers',
    groupTagTitle: 'Every chat in this project is a subagent or a background session.',
    job: { 'work-recall': 'recall job', 'morning-news': 'news job', 'course-consolidation': 'consolidation job', reader: 'reader job', 'mail-triage': 'mail triage job', 'wake-filter': 'wake filter job', 'workflow-repair': 'repair job', 'cold-reader': 'cold reader' } as Record<string, string>,
    jobTitle: (role: string) => `Background job, proven by its native receipt. Role: ${role}`,
    /** Recent interactions hides every worker, not only worker-only projects. */
    recent: {
      hiddenTitle: 'Recent interactions lists main conversations only: your chats, their native forks and continuations, and chats you show as their own. Subagents and native background sessions are left out, even when their parent is not loaded; scheduled-task runs are listed apart, without their subagents. Search or the toggle lists them. Nothing is archived.',
      toggle: 'Show subagents and background sessions',
      toggleHint: 'Adds subagents and background sessions to Recent interactions, under their parent when it is loaded; subagents of a scheduled-task run stay under Scheduled tasks. Display only.',
      chip: 'Subagents shown',
    },
  },

  /*
   * Scheduled tasks: conversations opened by a run of a scheduled task (work
   * recall, morning news, course consolidation), each proven by its own native
   * receipt. One row per run, never one per task.
   */
  scheduled: {
    title: 'Scheduled tasks',
    hint: 'Conversations opened by scheduled-task runs (work recall, morning news, course consolidation), each proven by its native receipt. One row per run, not per task. Never recognised from a title or a folder.',
    count: (n: number) => p(n, 'run conversation', 'run conversations'),
    stub: 'in Scheduled tasks',
  },

  group: {
    count: (n: number) => p(n, 'chat', 'chats'),
    needs: (n: number) => `${num(n)} waiting for you`,
    only: (name: string) => `Show only ${name}`,
    more: (n: number) => `Show ${num(n)} more`,
    fewer: 'Show fewer',
  },

  row: {
    toggle: (n: number, name: string) => `${p(n, 'subagent', 'subagents')} of ${name}`,
    childrenOf: (name: string) => `Subagents of ${name}`,
    subagents: (n: number) => p(n, 'subagent', 'subagents'),
    needs: (n: number) => `${num(n)} waiting for you`,
    needsBelow: (n: number) => `${num(n)} waiting in its subagents`,
    open: 'process open',
    context: 'shown for a matching subagent',
    interactionAt: (when: string) => `last interaction ${when}`,
    activityAt: (when: string) => `last activity ${when} (no interaction time reported)`,
    activityFallbackTitle: 'The source reports no interaction time: this is its latest activity.',
    subagentOf: (name: string) => `subagent of ${name}`,
    insideOf: (name: string) => `inside ${name}, launcher not known`,
    parentMissing: 'subagent of a chat not loaded',
    parentMissingTitle: (id: string) => `Its parent ${id} is not among the loaded chats. Nothing is assumed about it.`,
    forkOf: (name: string) => `fork of ${name}`,
    forkOfUnknown: 'fork of a chat not loaded',
    disambiguationTitle: 'Another chat shown has the same name: this tells them apart.',
    renamedTitle: (native: string) => `Your name for this chat. Native name: ${native}`,
    renamedNative: (native: string) => `native name: ${native}`,
    pinnedMark: 'Pinned',
    stubPinned: 'pinned',
    stubPromoted: 'shown separately',
    stubTitle: (name: string) => `${name} is listed on its own. Go to it.`,
  },

  runs: {
    previous: 'previous run',
    previousTitle: 'An earlier native run of a desktop conversation that has since moved on to a new run. This is its own history.',
    previousNote: 'Previous run of this desktop conversation: its own history, read as it was.',
    current: (name: string) => `Current conversation: ${name}`,
    openedPrevious: 'You opened a previous run; the current conversation is selected.',
    readPrevious: 'Read that run',
    heading: (n: number) => p(n, 'previous run', 'previous runs'),
    unlisted: 'not listed on the board',
  },

  menu: {
    label: (name: string) => `Actions for ${name}`,
    openChat: 'Open chat',
    rename: 'Rename',
    resetName: 'Use native name',
    pin: 'Pin',
    unpin: 'Unpin',
    hide: 'Hide',
    hideNote: 'Hidden at the bottom of the list. Not archived.',
    promote: 'Show as its own chat',
    demote: (parent: string) => `Put back under ${parent}`,
    demoteUnknown: 'Put back under its parent',
    copyId: 'Copy ID',
    copied: (id: string) => `Copied ${id}`,
    graph: 'Show in graph',
    list: 'Show in list',
    archive: 'Archive on the board',
    restore: 'Restore on the board',
  },

  rename: {
    label: (name: string) => `Rename ${name}`,
    hint: 'Enter saves, Escape cancels. Leave it empty to use the native name again.',
    saved: (name: string) => `Renamed: ${name}`,
    restored: (native: string) => `Native name back: ${native}`,
    failed: 'Name not changed',
    resetTitle: (native: string) => `Back to the native name: ${native}`,
    note: 'A name on LeBoard only: the native conversation keeps its own title.',
    boardName: 'Your name',
    nativeName: 'Native name',
    noBoardName: 'none, the native name is shown',
  },

  pin: {
    pinned: (name: string) => `${name} pinned`,
    unpinned: (name: string) => `${name} unpinned`,
    failed: 'Pin not changed',
  },

  promote: {
    done: (name: string) => `${name} shown as its own chat`,
    undone: (name: string, parent: string) => `${name} back under ${parent}`,
    itsParent: 'its parent',
    failed: 'Display not changed',
    note: 'Display only: its parent, its permissions and its native actions do not change.',
  },

  header: {
    rename: 'Rename',
    pin: 'Pin',
    unpin: 'Unpin',
    pinTitle: 'Keep this chat at the top of the list',
    unpinTitle: 'Take it out of the pinned chats',
    noRelations: 'No launcher, subagent or fork reported.',
    renameHint: 'Double-click to rename',
    closeDetails: 'Close details',
  },

  empty: {
    noMatch: 'No chat matches',
    noMatchText: 'Clear a filter or change the search.',
    noMatchArchived: 'Clear a filter, or look in the archived chats.',
  },

  foot: {
    noSource: 'No presence source',
    archived: (n: number) => `${num(n)} archived`,
  },

  overview: {
    title: 'Pick up where you left off',
    pick: 'Select a conversation',
    text: 'Chats are grouped by project, the latest interaction first. Pin the ones you come back to, rename any of them, and open a chat to read and reply.',
    waiting: 'Waiting for you',
    keysTitle: 'Keyboard',
    keyMove: 'Move between chats',
    keyExpand: 'Open or close subagents and projects',
    keyOpen: 'Open the chat',
    keyRename: 'Rename',
    keyMenu: 'All actions on a chat',
    keySearch: 'Search',
    graph: 'Who launched whom',
  },

  graph: {
    loading: 'Loading the graph…',
    count: (placed: number, total: number) => `${num(placed)} of ${p(total, 'chat', 'chats')}`,
    drawerLabel: 'Selected chat',
    legend: 'Legend',
    legendSpawn: 'launched',
    legendInside: 'inside, launcher not known',
    legendFork: 'fork',
    legendNote: 'Only relations the sources report.',
    linkedOnly: 'Linked only',
    linkedOnlyTitle: 'Leave out chats with no reported launcher, subagent or fork',
    familyOnly: 'This family',
    familyOnlyTitle: 'Only the selected chat and the chats related to it',
    familyOnlyNeedsSelection: 'Select a chat first',
    bandCount: (families: number, chats: number) => `${p(families, 'family', 'families')} · ${p(chats, 'chat', 'chats')}`,
    bandLabel: (name: string) => `Families in ${name}`,
    more: (n: number) => `+ ${p(n, 'more subagent', 'more subagents')}`,
    unlinkedHidden: (n: number) => `${p(n, 'chat without a link is', 'chats without links are')} not shown.`,
    showThem: 'Show them',
    noLinked: 'No relations to draw',
    noLinkedText: (n: number) => `None of the ${p(n, 'chat', 'chats')} shown has a reported launcher, subagent or fork.`,
    showUnlinked: (n: number) => `Show the ${p(n, 'chat', 'chats')}`,
    launchedBy: (name: string) => `launched by ${name}`,
    insideOf: (name: string) => `inside ${name}, launcher not known`,
    forkOf: (name: string) => `fork of ${name}`,
    forkedFrom: 'Forked from ',
    forks: (n: number) => p(n, 'fork', 'forks'),
    andMore: (n: number) => `and ${num(n)} more`,
    notPlaced: 'Not drawn with the current filters.',
    introTitle: 'Who launched whom',
    introText: 'Each project is a band; each family reads left to right, from the chat that launched to the chats it launched. Select a chat to see its relations here.',
    keyMove: 'Follow the links',
    keyOpen: 'Open the chat',
    selectedHint: 'Double-click or Enter on a chat opens it.',
  },
};

export type ChatsMessages = typeof chatsEn;
