import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLICKY_CHAT_STORAGE_KEY,
  CLICKY_VOICE_MODEL_STORAGE_KEY,
  MAX_CLICKY_MESSAGES,
  clickySpotlightStore,
} from '../src/lib/clickySpotlightStore';
import {
  CURATED_REALTIME_TOOL_NAMES,
  LIVE_CONTEXT_MAX_CHARS,
  MASTER_BOARD_TOOLS,
  SLIM_VOICE_STATIC_INSTRUCTIONS,
  buildSlimVoiceInstructions,
  getContextualClickyPrompts,
  resolveBoardRoute,
} from '../src/lib/clickyVoiceConfig';
import { consumeLeClickySseStream, parseLeClickyStreamEvent } from '../src/api';
import {
  formatVisibleGuideTargetsForPrompt,
  listVisibleGuideTargets,
  resolveGuideTarget,
} from '../src/lib/leclickyBridge';
import type { LeClickyStreamEvent } from '../shared/leclicky';

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeFakeElement(spec: {
  tag?: string;
  guideId?: string;
  ariaLabel?: string;
  text?: string;
  href?: string;
  hidden?: boolean;
  inNav?: boolean;
  inChrome?: boolean;
  width?: number;
  height?: number;
}): HTMLElement {
  const attrs = new Map<string, string>();
  if (spec.guideId) attrs.set('data-guide-id', spec.guideId);
  if (spec.ariaLabel) attrs.set('aria-label', spec.ariaLabel);
  if (spec.href) attrs.set('href', spec.href);
  const w = spec.width ?? 80;
  const h = spec.height ?? 32;
  const el = {
    tagName: (spec.tag ?? 'button').toUpperCase(),
    hidden: Boolean(spec.hidden),
    innerText: spec.text ?? '',
    textContent: spec.text ?? '',
    classList: { contains: () => false },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    getBoundingClientRect: () => ({ left: 10, top: 10, width: w, height: h, right: 10 + w, bottom: 10 + h }),
    closest: (sel: string) => {
      if (spec.inChrome && sel.includes('data-openclicky-ui')) return {};
      if (spec.inNav && sel.includes('nav')) return {};
      return null;
    },
  };
  return el as unknown as HTMLElement;
}

function makeFakeRoot(elements: HTMLElement[]): ParentNode {
  return {
    querySelectorAll: (selector: string) => {
      if (selector === '[data-guide-id]') {
        return elements.filter((el) => el.getAttribute('data-guide-id') !== null);
      }
      return elements;
    },
    querySelector: (selector: string) => {
      if (selector.startsWith('#')) {
        return elements.find((el) => el.getAttribute('id') === selector.slice(1)) ?? null;
      }
      return null;
    },
  } as unknown as ParentNode;
}

test('clickySpotlightStore persists bounded messages, voice tool traces, and voiceModel in localStorage', () => {
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const storage = makeMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  try {
    clickySpotlightStore.clearMessages();
    assert.equal(storage.getItem(CLICKY_CHAT_STORAGE_KEY), null);

    // Voice model toggle persists cleanly
    clickySpotlightStore.setVoiceModel('gpt-realtime-2.1-mini');
    assert.equal(clickySpotlightStore.getVoiceModel(), 'gpt-realtime-2.1-mini');
    assert.equal(storage.getItem(CLICKY_VOICE_MODEL_STORAGE_KEY), 'gpt-realtime-2.1-mini');

    // Push 75 messages -> capped cleanly at MAX_CLICKY_MESSAGES (60)
    for (let i = 0; i < 75; i++) {
      clickySpotlightStore.pushMessage({
        role: i % 2 === 0 ? 'user' : 'assistant',
        text: `Message #${i}`,
        via: 'text',
        at: new Date(Date.UTC(2026, 11, 6, 14, 0, i)).toISOString(),
      });
    }
    assert.equal(clickySpotlightStore.getSnapshot().messages.length, MAX_CLICKY_MESSAGES);
    assert.equal(clickySpotlightStore.getSnapshot().messages[0]!.text, 'Message #15');

    // Voice tool trace attaches cleanly and merges with subsequent spoken assistant reply
    clickySpotlightStore.clearMessages();
    clickySpotlightStore.recordVoiceTool({
      id: 'vt-1',
      tool: 'work_today',
      label: 'work_today',
      status: 'running',
      kind: 'server',
      args: { includeProjects: true },
    });
    clickySpotlightStore.recordVoiceTool({
      id: 'vt-1',
      tool: 'work_today',
      label: 'work_today',
      status: 'done',
      kind: 'server',
      durationMs: 14,
      summary: '3 tâches ouvertes aujourd’hui',
      route: '/work-board',
    });
    clickySpotlightStore.pushMessage({
      role: 'assistant',
      text: 'Tu as 3 tâches ouvertes aujourd’hui.',
      via: 'voice',
    });
    assert.equal(clickySpotlightStore.getSnapshot().messages.length, 1);
    const merged = clickySpotlightStore.getSnapshot().messages[0]!;
    assert.equal(merged.actions?.length, 1);
    assert.equal(merged.actions?.[0]!.durationMs, 14);
    assert.equal(merged.actions?.[0]!.route, '/work-board');
    assert.equal(merged.text, 'Tu as 3 tâches ouvertes aujourd’hui.');

    // Reload from localStorage restores both messages & voiceModel
    clickySpotlightStore.reloadFromStorage();
    assert.equal(clickySpotlightStore.getVoiceModel(), 'gpt-realtime-2.1-mini');
    assert.equal(clickySpotlightStore.getSnapshot().messages.length, 1);
    assert.equal(clickySpotlightStore.getSnapshot().messages[0]!.actions?.[0]!.tool, 'work_today');

    clickySpotlightStore.setVoiceModel('gpt-realtime-2.1');
    clickySpotlightStore.clearMessages();
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
    }
  }
});

test('api SSE parser handles tool_start, tool_result, action, delta, flat done, error, and split UTF-8 chunks', async () => {
  const frames = [
    `data: ${JSON.stringify({ type: 'status', phase: 'context', label: 'Lecture route…', route: '/' })}\n\n`,
    `event: tool_start\ndata: ${JSON.stringify({ callId: 'c1', tool: 'work_today', args: { includeProjects: true }, kind: 'server' })}\n\n`,
    `data: ${JSON.stringify({ type: 'tool_result', callId: 'c1', tool: 'work_today', ok: true, summary: '4 tâches ouvertes', route: '/work-board', durationMs: 14 })}\n\n`,
    `data: ${JSON.stringify({ type: 'action', action: { id: 'a1', tool: 'living_paper', status: 'client', label: 'Living Paper', args: { mode: 'steps', title: 'Pipeline' } } })}\n\n`,
    `data: ${JSON.stringify({ type: 'delta', text: 'Voici tes **4 tâches** ' })}\n\n`,
    `data: ${JSON.stringify({ type: 'delta', text: 'sur `/work-board`.' })}\n\n`,
    `data: ${JSON.stringify({ type: 'done', text: 'Voici tes **4 tâches** sur `/work-board`.', model: 'gpt-4.1-mini', provider: 'openai', ttftMs: 240, totalMs: 510, turns: 2, toolCalls: ['work_today'], actions: [] })}\n\n`,
  ].join('');

  // Slice into tiny 11-byte chunks to verify arbitrary UTF-8 chunk boundary buffering
  const bytes = new TextEncoder().encode(frames);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 11) {
        controller.enqueue(bytes.slice(i, i + 11));
      }
      controller.close();
    },
  });

  const events: LeClickyStreamEvent[] = [];
  const finalResp = await consumeLeClickySseStream(stream, (ev) => events.push(ev));

  assert.equal(events.map((e) => e.type).join(','), 'status,tool_start,tool_result,action,delta,delta,done');
  const startEv = events[1]!;
  assert.equal(startEv.type, 'tool_start');
  if (startEv.type === 'tool_start') {
    assert.equal(startEv.callId, 'c1');
    assert.equal(startEv.tool, 'work_today');
  }
  const resultEv = events[2]!;
  assert.equal(resultEv.type, 'tool_result');
  if (resultEv.type === 'tool_result') {
    assert.equal(resultEv.ok, true);
    assert.equal(resultEv.durationMs, 14);
    assert.equal(resultEv.route, '/work-board');
  }
  assert.ok(finalResp);
  assert.equal(finalResp!.answer, 'Voici tes **4 tâches** sur `/work-board`.');
  assert.equal(finalResp!.model, 'gpt-4.1-mini');

  // Verify error normalization (`message` -> `error`)
  const errEv = parseLeClickyStreamEvent(`data: ${JSON.stringify({ type: 'error', code: 'UPSTREAM', message: 'Timeout' })}`);
  assert.ok(errEv && errEv.type === 'error');
  if (errEv && errEv.type === 'error') {
    assert.equal(errEv.error, 'Timeout');
    assert.equal(errEv.code, 'UPSTREAM');
  }
});

test('MasterBoardGuide slim voice prompt is <2,000 chars, toolset <=17 orthogonal tools, and route context is capped at 4 KB without double injection', () => {
  assert.ok(
    SLIM_VOICE_STATIC_INSTRUCTIONS.length < 2_000,
    `Expected SLIM_VOICE_STATIC_INSTRUCTIONS < 2000 chars, got ${SLIM_VOICE_STATIC_INSTRUCTIONS.length}`,
  );
  assert.ok(SLIM_VOICE_STATIC_INSTRUCTIONS.length > 400);
  assert.ok(MASTER_BOARD_TOOLS.length <= 17, `Expected <= 17 tools, got ${MASTER_BOARD_TOOLS.length}`);
  assert.equal(CURATED_REALTIME_TOOL_NAMES.size, MASTER_BOARD_TOOLS.length);

  const schemaBytes = JSON.stringify(MASTER_BOARD_TOOLS).length;
  assert.ok(schemaBytes < 9_000, `Expected compact tool schemas < 9 KB, got ${schemaBytes} bytes`);

  const requiredTools = [
    'read_page',
    'search_knowledge',
    'work_today',
    'inbox_list',
    'list_agents',
    'read_agent',
    'create_work_item',
    'update_work_item',
    'create_page',
    'message_agent',
    'save_page_note',
    'edit_artifact',
    'open_route_or_page',
    'click_ui',
    'highlight_text',
    'living_paper',
    'look_at_screen',
  ];
  for (const name of requiredTools) {
    assert.ok(CURATED_REALTIME_TOOL_NAMES.has(name), `Missing orthogonal tool: ${name}`);
  }

  // Dedupe brief + 4 KB cap on liveContext
  const hugeContent = 'A'.repeat(12_000);
  const fullPrompt = buildSlimVoiceInstructions({
    brief: 'Inbox: 2 cartes.\n## Page ouverte actuellement devant Owner\nDUPLICATE_DUMP_SHOULD_BE_STRIPPED',
    liveContext: { route: '/bibliotheque/doc-1', title: 'Doc 1', kind: 'artifact', content: hugeContent },
    visibleControlsBlock: '- [nav-work] Work → /tickets\n- [new-page] Nouvelle page',
  });
  assert.ok(!fullPrompt.includes('DUPLICATE_DUMP_SHOULD_BE_STRIPPED'), 'Duplicate route dump in brief must be stripped');
  assert.ok(fullPrompt.includes('## Route active (artifact — /bibliotheque/doc-1)'));
  assert.ok(fullPrompt.includes('[nav-work]'));
  // Ensure total length respects 4 KB liveContext cap + lean static prompt
  assert.ok(
    fullPrompt.length < SLIM_VOICE_STATIC_INSTRUCTIONS.length + LIVE_CONTEXT_MAX_CHARS + 1_200,
    `Prompt too bloated: ${fullPrompt.length} chars`,
  );

  // Route-aware contextual prompts & route alias resolver
  assert.equal(resolveBoardRoute('Work'), '/work-board');
  assert.equal(resolveBoardRoute('Knowledge Graph'), '/bibliotheque?view=graph');
  assert.equal(getContextualClickyPrompts('/', true)[0], "Mes priorités aujourd'hui");
  assert.equal(getContextualClickyPrompts('/bibliotheque/my-doc', true)[0], 'Résume cette page');
  assert.equal(getContextualClickyPrompts('/inbox', false)[0], 'Which cards await my answer?');
});

test('leclickyBridge resolveGuideTarget prioritizes data-guide-id (exact & fuzzy alias) and caps visible targets to 35 / ~1.5 KB', () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const navWork = makeFakeElement({ tag: 'a', guideId: 'nav-work', text: 'Work', href: '/tickets', inNav: true });
  const navInbox = makeFakeElement({ tag: 'a', guideId: 'nav-inbox', text: 'Inbox', href: '/inbox', inNav: true });
  const newPage = makeFakeElement({ tag: 'button', guideId: 'new-page', ariaLabel: 'Nouvelle page', text: '+' });
  const graphBtn = makeFakeElement({ tag: 'button', guideId: 'open-knowledge-graph', text: 'Carte' });
  const hiddenBtn = makeFakeElement({ tag: 'button', guideId: 'hidden-btn', text: 'Hidden', hidden: true });
  const chromeBtn = makeFakeElement({ tag: 'button', guideId: 'nav-work', text: 'Work chrome', inChrome: true });
  const plainBtn = makeFakeElement({ tag: 'button', text: 'Save changes' });

  const many: HTMLElement[] = [chromeBtn, navWork, navInbox, newPage, graphBtn, hiddenBtn, plainBtn];
  for (let i = 0; i < 45; i++) {
    many.push(makeFakeElement({ tag: 'button', guideId: `extra-control-${i}`, text: `Extra Control Number ${i}` }));
  }
  const fakeRoot = makeFakeRoot(many);
  Object.defineProperty(globalThis, 'document', { value: fakeRoot, configurable: true, writable: true });
  try {
    // Exact data-guide-id wins and skips Clicky chrome
    assert.equal(resolveGuideTarget('nav-work', { root: fakeRoot }), navWork);
    // Fuzzy alias resolves cleanly
    assert.equal(resolveGuideTarget('Work', { root: fakeRoot }), navWork);
    assert.equal(resolveGuideTarget('Nouvelle page', { root: fakeRoot }), newPage);
    assert.equal(resolveGuideTarget('Knowledge Graph', { root: fakeRoot }), graphBtn);
    // Hidden elements are skipped
    assert.equal(resolveGuideTarget('hidden-btn', { root: fakeRoot }), null);
    // Fallback to visible button text when no data-guide-id exists
    assert.equal(resolveGuideTarget('Save changes', { root: fakeRoot }), plainBtn);

    // listVisibleGuideTargets caps to 35 visible controls and formatted prompt stays <= 1500 chars
    const listed = listVisibleGuideTargets({ root: fakeRoot });
    assert.equal(listed.length, 35);
    assert.equal(listed[0]!.id, 'nav-work');
    const formatted = formatVisibleGuideTargetsForPrompt({ root: fakeRoot, maxItems: 35, maxChars: 1500 });
    assert.ok(formatted.includes('[nav-work]'));
    assert.ok(formatted.length <= 1500, `Expected <= 1500 chars, got ${formatted.length}`);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
    }
  }
});

test('La Régie src/ has >= 40 distinct semantic data-guide-id controls instrumented', () => {
  const srcDir = join(process.cwd(), 'src');
  const ids = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (full.endsWith('.tsx') || full.endsWith('.ts')) {
        const text = readFileSync(full, 'utf8');
        for (const m of text.matchAll(/data-guide-id="([a-z0-9-]+)"/g)) {
          ids.add(m[1]!);
        }
        // Count static nav guide IDs mapped in NAV_GUIDE_IDS
        for (const m of text.matchAll(/'(nav-[a-z0-9-]+)'/g)) {
          ids.add(m[1]!);
        }
        if (text.includes("'sidebar-collapse'")) ids.add('sidebar-collapse');
      }
    }
  };
  walk(srcDir);
  assert.ok(ids.size >= 40, `Expected >= 40 distinct data-guide-id controls in src/, found ${ids.size}: ${[...ids].join(', ')}`);
});
