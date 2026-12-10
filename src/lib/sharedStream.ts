/**
 * One server stream per browser, shared by every Board tab.
 *
 * A browser opens at most 6 connections to one address. Each Board tab used to hold its own long-lived
 * streams (`/api/live`, `/api/companion/sight/events`), so three tabs used all 6, and every click then
 * waited 20 to 30 s for a free connection (05/11).
 *
 * Now one tab, the leader, holds the stream for a URL and passes each event to the other tabs over a
 * BroadcastChannel. The leader is the tab that holds a Web Lock named after the URL: when it closes, the
 * browser gives the lock, and the stream, to another tab. Without these APIs, each tab opens its own stream.
 *
 * A background tab that the browser freezes runs no code, so it must not lead or wait in line: on `freeze`
 * it gives up the stream and leaves the queue, and on `resume` it queues again (Sol, PR 61).
 */

export type StreamEvent = { type: string; data: string };
export type StreamListener = (event: StreamEvent) => void;

interface Hub {
  listeners: Set<StreamListener>;
  types: Set<string>;
  channel: BroadcastChannel | null;
  source: EventSource | null;
  /** The current lock request (waiting or held); aborting it leaves the queue. */
  turn: AbortController | null;
  /** Ends this tab's leadership: lets the browser give the lock to the next tab. */
  release: (() => void) | null;
  /** Set while this tab leads: listens to one more named event on the open stream. */
  attach: ((type: string) => void) | null;
  /** The last named event of each type (`build`), replayed to a tab that joins later: the server sends it only on connect. */
  last: Map<string, StreamEvent>;
  /** Removes the freeze and resume listeners. */
  unwatch: () => void;
  /** False once this tab stopped listening to the URL. */
  active: boolean;
}

export interface StreamDeps {
  EventSource?: typeof EventSource;
  BroadcastChannel?: typeof BroadcastChannel;
  locks?: LockManager;
  /** Where `freeze` and `resume` arrive (the document); tests pass their own. */
  lifecycle?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

const name = (url: string) => `master-board-stream:${url}`;
/** After a stream closes for good (an HTTP error, as during a restart), wait this long before trying again. */
export const RETRY_MS = 3_000;
const CLOSED = 2;

function globalDeps(): StreamDeps {
  return {
    EventSource: typeof EventSource === 'undefined' ? undefined : EventSource,
    BroadcastChannel: typeof BroadcastChannel === 'undefined' ? undefined : BroadcastChannel,
    locks: typeof navigator === 'undefined' ? undefined : navigator.locks,
    lifecycle: typeof document === 'undefined' ? undefined : document,
  };
}

function deliver(hub: Hub, event: StreamEvent) {
  for (const listener of [...hub.listeners]) {
    try { listener(event); } catch { /* One listener's error must not stop the others. */ }
  }
}

/** Opens the stream in this tab and sends each event to this tab's listeners and to the other tabs. */
function lead(hub: Hub, url: string, deps: StreamDeps) {
  const source = new deps.EventSource!(url);
  hub.source = source;
  const forward = (type: string) => (message: Event) => {
    const event = { type, data: String((message as MessageEvent).data ?? '') };
    if (type !== 'message') hub.last.set(type, event);
    deliver(hub, event);
    try { hub.channel?.postMessage(event); } catch { /* A closed channel: this tab is leaving. */ }
  };
  source.onmessage = forward('message');
  // An HTTP error closes an EventSource for good; it never reconnects by itself. Give up the lead so another tab
  // can try, and try again later from this tab too (Sol, PR 61). A network drop keeps CONNECTING and retries alone.
  source.onerror = () => {
    if (source.readyState !== CLOSED || hub.source !== source) return;
    if (!deps.locks || !deps.BroadcastChannel) { hub.source = null; setTimeout(() => { if (hub.active && !hub.source) lead(hub, url, deps); }, RETRY_MS); return; }
    stepDown(hub);
    setTimeout(() => { if (hub.active && !hub.turn) queue(hub, url, deps); }, RETRY_MS);
  };
  hub.attach = type => source.addEventListener(type, forward(type));
  for (const type of hub.types) hub.attach(type);
}

/** Leaves the line or gives up the lead: closes this tab's stream and frees the lock. */
function stepDown(hub: Hub) {
  hub.turn?.abort();
  hub.turn = null;
  hub.source?.close();
  hub.source = null;
  hub.attach = null;
  const release = hub.release;
  hub.release = null;
  release?.();
}

/** Queues for the lock; when this tab gets it, it opens the stream until it steps down. */
function queue(hub: Hub, url: string, deps: StreamDeps) {
  const turn = new AbortController();
  hub.turn = turn;
  void deps.locks!.request(name(url), { signal: turn.signal }, () => new Promise<void>(resolve => {
    if (turn.signal.aborted || hub.turn !== turn) { resolve(); return; }
    hub.release = resolve;
    lead(hub, url, deps);
  })).catch(() => { /* Aborted: this tab left the line before its turn. */ });
}

/** The streams of one tab. Tests make two of them to stand for two tabs. */
export function createStreams(deps: StreamDeps = globalDeps()) {
  const hubs = new Map<string, Hub>();
  /**
   * Listens to a server stream. `types` lists named events (`event: build`) besides plain messages.
   * Returns the function that stops listening; the last listener of a URL in a tab gives up its stream and lock.
   */
  return function subscribeStream(url: string, listener: StreamListener, types: string[] = []): () => void {
    if (!deps.EventSource) return () => {};
    let hub = hubs.get(url);
    if (!hub) {
      hub = { listeners: new Set(), types: new Set(types), channel: null, source: null, turn: null, release: null, attach: null, last: new Map(), unwatch: () => {}, active: true };
      hubs.set(url, hub);
      const current = hub;
      if (!deps.BroadcastChannel || !deps.locks) {
        // No way to share: this tab keeps its own stream, as before.
        lead(current, url, deps);
      } else {
        current.channel = new deps.BroadcastChannel(name(url));
        current.channel.onmessage = message => {
          const data = message.data as StreamEvent | { hello: true };
          // A new tab says hello: the leader replays the named events it already has.
          if ('hello' in data) { if (current.source) for (const event of current.last.values()) current.channel?.postMessage(event); return; }
          deliver(current, data);
        };
        current.channel.postMessage({ hello: true });
        queue(current, url, deps);
        // A frozen tab runs no code: it gives up the stream and its place in line, and queues again on resume.
        const onFreeze = () => stepDown(current);
        const onResume = () => { if (current.active && !current.turn) queue(current, url, deps); };
        deps.lifecycle?.addEventListener('freeze', onFreeze);
        deps.lifecycle?.addEventListener('resume', onResume);
        current.unwatch = () => { deps.lifecycle?.removeEventListener('freeze', onFreeze); deps.lifecycle?.removeEventListener('resume', onResume); };
      }
    }
    for (const type of types) if (!hub.types.has(type)) { hub.types.add(type); hub.attach?.(type); }
    hub.listeners.add(listener);
    const own = hub;
    return () => {
      own.listeners.delete(listener);
      if (own.listeners.size || hubs.get(url) !== own) return;
      hubs.delete(url);
      own.active = false;
      own.unwatch();
      stepDown(own);
      own.source?.close();
      own.channel?.close();
    };
  };
}

/** Listens to a server stream, shared with the other Board tabs of this browser. */
export const subscribeStream = createStreams();
