import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/* A minimal Chrome DevTools Protocol client: real input events on a real headless Chromium, with no new dependency. */

export function findChromium(options: { root?: string; systemCandidates?: string[] } = {}): string {
  if (!options.root && !options.systemCandidates && process.env.CHAT_BENCH_CHROMIUM) return process.env.CHAT_BENCH_CHROMIUM;
  const root = options.root ?? join(homedir(), 'Library/Caches/ms-playwright');
  if (existsSync(root)) {
    const builds = readdirSync(root).filter(name => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const build of builds) {
      for (const folder of readdirSync(join(root, build))) {
        for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
          const path = join(root, build, folder, app);
          if (existsSync(path)) return path;
        }
      }
    }
  }
  const systemCandidates = options.systemCandidates ?? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  for (const candidate of systemCandidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw Error(`No Chromium under ${root} or system Chrome`);
}

const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' }, Escape: { code: 'Escape', vk: 27 }, ArrowUp: { code: 'ArrowUp', vk: 38 }, ArrowDown: { code: 'ArrowDown', vk: 40 }, Tab: { code: 'Tab', vk: 9 },
};
const MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
export type Modifier = keyof typeof MODIFIER;

export class Page {
  dialogs = 0;
  private seq = 0;
  private waiting = new Map<number, { done: (value: any) => void; fail: (error: Error) => void }>();
  private child!: ChildProcess;
  private socket!: WebSocket;
  private session = '';
  private profile = '';

  async launch(width = 1440, height = 900) {
    this.profile = mkdtempSync(join(tmpdir(), 'chat-bench-chromium-'));
    this.child = spawn(findChromium(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${this.profile}`, `--window-size=${width},${height}`,
      '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=Translate,BackForwardCache', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const url = await new Promise<string>((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(Error(`Chromium did not start: ${text.slice(0, 500)}`)), 20_000);
      this.child.stderr!.on('data', chunk => {
        text += String(chunk);
        const found = /DevTools listening on (ws:\S+)/.exec(text);
        if (found) { clearTimeout(timer); resolve(found[1]); }
      });
    });
    this.socket = new WebSocket(url);
    await new Promise((resolve, reject) => { this.socket.onopen = resolve; this.socket.onerror = () => reject(Error('CDP socket failed')); });
    this.socket.onmessage = event => {
      const message = JSON.parse(String(event.data));
      // A page's "Leave site?" dialog would stop every later command. It is answered and counted.
      if (message.method === 'Page.javascriptDialogOpening') { this.dialogs += 1; void this.send('Page.handleJavaScriptDialog', { accept: true }); return; }
      const entry = message.id !== undefined ? this.waiting.get(message.id) : null;
      if (!entry) return;
      this.waiting.delete(message.id);
      if (message.error) entry.fail(Error(JSON.stringify(message.error))); else entry.done(message.result);
    };
    // The tab the browser opened: a created one can stay in the background, where animation frames never fire.
    const { targetInfos } = await this.raw('Target.getTargets');
    const targetId = targetInfos.find((target: { type: string }) => target.type === 'page').targetId;
    this.session = (await this.raw('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Page.bringToFront');
    // Each EventSource holds one of the browser's six connections to this host: counted for the scorecard's diagnostics.
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const Real = window.EventSource; window.__streams = []; window.EventSource = function (url, options) { const source = new Real(url, options); window.__streams.push(source); return source; }; window.EventSource.prototype = Real.prototype; Object.assign(window.EventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 }); })();` });
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await this.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => undefined);
  }

  private raw(method: string, params: unknown = {}): Promise<any> {
    const id = ++this.seq;
    return new Promise((done, fail) => { this.waiting.set(id, { done, fail }); this.socket.send(JSON.stringify({ id, method, params })); });
  }

  send(method: string, params: unknown = {}): Promise<any> {
    const id = ++this.seq;
    return new Promise((done, fail) => {
      // A command the browser never answers fails the step, rather than hanging the round.
      const timer = setTimeout(() => { this.waiting.delete(id); fail(Error(`CDP ${method} did not answer: ${JSON.stringify(params).slice(0, 200)}`)); }, 20_000);
      this.waiting.set(id, { done: value => { clearTimeout(timer); done(value); }, fail: error => { clearTimeout(timer); fail(error); } });
      this.socket.send(JSON.stringify({ id, method, params, sessionId: this.session }));
    });
  }

  /** Runs an expression in the page, awaits it, and returns its JSON value. */
  async eval<T = any>(expression: string): Promise<T> {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw Error(`${result.exceptionDetails.text}: ${result.exceptionDetails.exception?.description ?? ''} in ${expression.slice(0, 200)}`);
    return result.result.value as T;
  }

  async goto(url: string) {
    await this.send('Page.navigate', { url });
    await this.until('document.readyState === "complete"');
  }

  async reload() {
    await this.send('Page.reload', {});
    await new Promise(done => setTimeout(done, 60));
    await this.until('document.readyState === "complete"');
  }

  async until(condition: string, timeout = 8000, label = condition): Promise<void> {
    const end = Date.now() + timeout;
    for (;;) {
      try { if (await this.eval(`Boolean(${condition})`)) return; } catch { /* The page is navigating. */ }
      if (Date.now() > end) throw Error(`Timed out waiting for ${label.slice(0, 160)}`);
      await new Promise(done => setTimeout(done, 25));
    }
  }

  has(selector: string) { return this.eval<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`); }

  /** The real mouse: moves, presses and releases at the centre of the element. */
  async click(selector: string) {
    const box = await this.eval<{ x: number; y: number } | null>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!box) throw Error(`Nothing to click: ${selector}`);
    await this.clickAt(box.x, box.y);
  }

  async clickAt(x: number, y: number) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async wheel(selector: string, deltaY: number) {
    const box = await this.eval<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY });
  }

  async focus(selector: string) { await this.eval(`document.querySelector(${JSON.stringify(selector)}).focus()`); }
  async type(text: string) { await this.send('Input.insertText', { text }); }

  async press(key: string, ...modifiers: Modifier[]) {
    const known = KEYS[key];
    const single = key.length === 1;
    const code = known?.code ?? (single ? (/[0-9]/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`) : key);
    const vk = known?.vk ?? (single ? key.toUpperCase().charCodeAt(0) : 0);
    const flags = modifiers.reduce((sum, name) => sum + MODIFIER[name], 0);
    const text = modifiers.some(name => name !== 'shift') ? undefined : known?.text ?? (single ? key : undefined);
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: flags };
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text, unmodifiedText: text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async setColorScheme(value: 'light' | 'dark') { await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }); }

  async screenshot(): Promise<Buffer> {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(data, 'base64');
  }

  async close() {
    try { this.socket?.close(); } catch { /* Closing. */ }
    this.child?.kill('SIGKILL');
    await new Promise(done => setTimeout(done, 100));
    try { rmSync(this.profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* A temp folder. */ }
  }
}
