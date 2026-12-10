import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ellipsis, toolStateOf } from '../src/lib/chatThread';

// #220: one chat type scale (CSS variables) and one message anatomy for the agent page, the dock and a group.
const css = (path: string) => readFileSync(path, 'utf8');

test('the chat type tokens form one scale on the shared tokens', () => {
  const tokens = css('src/styles/system/tokens.css'), thread = css('src/styles/chat-thread.css');
  assert.match(tokens, /--chat-size: 16px; --chat-leading: 1\.6; --chat-column: 680px;/);
  for (const name of ['--chat-body', '--chat-lh', '--chat-name', '--chat-meta', '--chat-title', '--chat-measure']) assert.match(thread, new RegExp(`${name}:`), name);
  assert.match(thread, /--chat-measure: 72ch;/);
  assert.match(thread, /\.tmsg__time, \.tmsg time \{ font-variant-numeric: tabular-nums;/);
});

test('chat surfaces size their text from the tokens, never below 14 px', () => {
  for (const path of ['src/styles/chat-thread.css', 'src/styles/chat-dock.css', 'src/styles/rooms.css', 'src/styles/agent-thread.css']) {
    for (const match of css(path).matchAll(/font(?:-size)?\s*:\s*[^;}]*?(\d+(?:\.\d+)?)px/g)) {
      assert.ok(Number(match[1]) >= 14, `${path}: ${match[0]}`);
    }
  }
  // Message text in the three surfaces reads the variables.
  assert.match(css('src/styles/chat-thread.css'), /\.tmsg__body \{[^}]*font-size: var\(--chat-body\)/);
  assert.match(css('src/styles/chat-dock.css'), /var\(--chat-/);
});

test('the agent page, the dock and the group render the one shared message component', () => {
  for (const path of ['src/components/ConversationReader.tsx', 'src/components/agents/ChatDock.tsx', 'src/views/Rooms.tsx', 'src/components/NativeChat.tsx']) {
    assert.match(css(path), /ThreadMessage/, path);
    assert.match(css(path), /from '\.{1,2}\/(?:\.\.\/)?(?:components\/)?chat\/Thread'/, path);
  }
});

test('tool rows have three states: ok, failed, running', () => {
  assert.equal(toolStateOf(['completed', 'completed']), 'ok');
  assert.equal(toolStateOf([undefined, null]), 'ok');
  assert.equal(toolStateOf(['completed', 'failed']), 'failed');
  assert.equal(toolStateOf(['Timed out']), 'failed');
  assert.equal(toolStateOf(['running']), 'running');
  assert.equal(toolStateOf(['completed'], true), 'running');
  assert.equal(toolStateOf(['error'], true), 'failed');
});

test('labels use the ellipsis character', () => {
  assert.equal(ellipsis('Message Coach...'), 'Message Coach…');
  assert.equal(ellipsis('v1...v2'), 'v1...v2');
});
