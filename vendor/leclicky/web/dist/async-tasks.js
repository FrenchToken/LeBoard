// Asynchronous background task manager for HeyClicky Web & iPhone SDK.
// Runs heavy tasks (Claude Code in the patient/app workspace, real-time Web Search) asynchronously
// on the host backend without ever blocking the live OpenAI Realtime voice session, and delivers
// completion events via SSE (with automatic polling fallback for mobile Safari / cellular links).
function makeSessionId() {
    const rand = Math.random().toString(36).slice(2, 10);
    return `hc_${Date.now().toString(36)}_${rand}`;
}
export class AsyncTaskManager {
    opts;
    sessionId;
    baseEndpoint;
    tasks = new Map();
    eventSource = null;
    pollTimer = null;
    disposed = false;
    runStreams = new Map();
    deliveredTerminalRuns = new Set();
    constructor(opts = {}) {
        this.opts = opts;
        this.sessionId = makeSessionId();
        this.baseEndpoint = (opts.baseEndpoint ?? '/api/tasks').replace(/\/$/, '');
    }
    /** Connects the SSE stream (lazy — opened automatically when the first task starts). */
    ensureStream() {
        if (this.disposed)
            return;
        if (!this.eventSource && typeof EventSource !== 'undefined') {
            try {
                const url = `${this.baseEndpoint}/stream?sessionId=${encodeURIComponent(this.sessionId)}`;
                const es = new EventSource(url);
                this.eventSource = es;
                const handlePayload = (ev) => {
                    if (this.disposed || typeof ev.data !== 'string')
                        return;
                    try {
                        const task = JSON.parse(ev.data);
                        if (task && typeof task.id === 'string') {
                            this.ingestTask(task);
                        }
                    }
                    catch {
                        // Ignore malformed SSE frame
                    }
                };
                es.addEventListener('task', handlePayload);
                es.onmessage = handlePayload;
                es.onerror = () => {
                    // Keep EventSource auto-reconnecting AND ensure polling fallback covers any gap.
                    this.ensurePolling();
                };
            }
            catch {
                this.ensurePolling();
            }
        }
        if (!this.eventSource)
            this.ensurePolling();
    }
    ensurePolling() {
        if (this.disposed || this.pollTimer !== null)
            return;
        this.pollTimer = setInterval(() => {
            if (this.disposed)
                return;
            const hasInFlight = [...this.tasks.values()].some((t) => t.status === 'queued' || t.status === 'running');
            if (!hasInFlight)
                return;
            void this.refreshFromServer();
        }, 2500);
    }
    async refreshFromServer() {
        try {
            const res = await fetch(`${this.baseEndpoint}?sessionId=${encodeURIComponent(this.sessionId)}`, {
                cache: 'no-store',
            });
            if (!res.ok)
                return;
            const json = (await res.json());
            if (Array.isArray(json.tasks)) {
                for (const t of json.tasks)
                    this.ingestTask(t);
            }
        }
        catch {
            // Non-fatal; retry on next tick
        }
    }
    ingestTask(task, followedRun) {
        if (this.disposed || task.sessionId !== this.sessionId)
            return;
        const terminal = task.status === 'completed' || task.status === 'failed';
        const prev = this.tasks.get(task.id);
        if (!followedRun && prev && (prev.updatedAt > task.updatedAt ||
            prev.status === 'completed' || prev.status === 'failed')) {
            return;
        }
        const notify = terminal && (Boolean(followedRun) || !task.replayed);
        if (notify) {
            const key = followedRun ?? `${this.opts.personId}:${this.opts.threadId}:${task.id}`;
            if (this.deliveredTerminalRuns.has(key))
                return;
            this.deliveredTerminalRuns.add(key);
        }
        this.tasks.set(task.id, task);
        this.opts.onUpdate?.(task);
        if (notify)
            this.opts.onTerminal?.(task);
    }
    async startClaudeCode(prompt, screenContext, signal) {
        if (this.disposed)
            return { ok: false, error: 'Session fermée.' };
        this.ensureStream();
        try {
            const res = await fetch(`${this.baseEndpoint}/claude-code`, {
                method: 'POST',
                signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sessionId: this.sessionId,
                    threadId: this.opts.threadId,
                    prompt,
                    screenContext,
                }),
            });
            const json = (await res.json().catch(() => ({})));
            if (!res.ok || !json.task) {
                return { ok: false, error: json.error || `Claude Code HTTP ${res.status}` };
            }
            this.ingestTask(json.task);
            return { ok: true, task: json.task };
        }
        catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }
    async startWebSearch(query, context, signal) {
        if (this.disposed)
            return { ok: false, error: 'Session fermée.' };
        this.ensureStream();
        try {
            const res = await fetch(`${this.baseEndpoint}/web-search`, {
                method: 'POST',
                signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sessionId: this.sessionId,
                    query,
                    context,
                }),
            });
            const json = (await res.json().catch(() => ({})));
            if (!res.ok || !json.task) {
                return { ok: false, error: json.error || `Recherche web HTTP ${res.status}` };
            }
            this.ingestTask(json.task);
            return { ok: true, task: json.task };
        }
        catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }
    followRun(runId, prompt, options = {}) {
        const { personId, threadId, runStreamUrl } = this.opts;
        const { signal, readTerminal } = options;
        const key = `${personId}:${threadId}:${runId}`;
        if (!personId || !threadId || this.disposed || signal?.aborted || this.runStreams.has(key) ||
            this.deliveredTerminalRuns.has(key))
            return () => { };
        const controller = new AbortController();
        const base = {
            id: runId, sessionId: this.sessionId, kind: 'claude_code',
            title: prompt.slice(0, 80), input: prompt, createdAt: Date.now(),
        };
        let stream;
        let stallTimer;
        let pollTimer;
        let deadline;
        let recovery;
        const stop = () => {
            if (controller.signal.aborted)
                return;
            signal?.removeEventListener('abort', stop);
            clearTimeout(stallTimer);
            clearTimeout(pollTimer);
            clearTimeout(deadline);
            stream?.removeEventListener('run_event', onEvent);
            stream?.removeEventListener('error', startPolling);
            stream?.close();
            controller.abort();
            recovery?.abort();
            this.runStreams.delete(key);
        };
        const deliver = (snapshot, replayed, updatedAt = Date.now()) => {
            if (controller.signal.aborted || (snapshot.status !== 'completed' && snapshot.status !== 'failed') ||
                (snapshot.personId !== undefined && snapshot.personId !== personId) ||
                (snapshot.threadId !== undefined && snapshot.threadId !== threadId))
                return;
            stop();
            this.ingestTask({
                ...base, status: snapshot.status, result: snapshot.text, error: snapshot.error,
                spokenSummary: snapshot.spokenSummary, updatedAt, replayed,
            }, key);
        };
        const poll = async (recoverySignal) => {
            if (!readTerminal || recoverySignal.aborted)
                return;
            try {
                const snapshot = await readTerminal(runId, recoverySignal);
                if (snapshot && !recoverySignal.aborted)
                    deliver(snapshot);
            }
            catch { /* Transient read failures retry within this follow's deadline. */ }
            if (!recoverySignal.aborted) {
                pollTimer = setTimeout(() => void poll(recoverySignal), Math.max(1, options.pollIntervalMs ?? 2500));
            }
        };
        const startPolling = () => {
            if (!readTerminal || recovery || controller.signal.aborted)
                return;
            recovery = new AbortController();
            clearTimeout(stallTimer);
            // Bound the recovery window even when a host does not supply a deadline.
            if (options.timeoutMs === undefined)
                deadline = setTimeout(stop, 120_000);
            void poll(recovery.signal);
        };
        const watchProgress = () => {
            if (!readTerminal)
                return;
            // A scoped SSE update proves reconnection. Stop this recovery cycle and watch for a fresh stall.
            recovery?.abort();
            recovery = undefined;
            clearTimeout(pollTimer);
            if (options.timeoutMs === undefined)
                clearTimeout(deadline);
            clearTimeout(stallTimer);
            stallTimer = setTimeout(startPolling, options.stallMs ?? 8000);
        };
        const onEvent = (raw) => {
            if (controller.signal.aborted)
                return;
            let event;
            try {
                event = JSON.parse(raw.data);
            }
            catch {
                return;
            }
            if (!event || event.runId !== runId || event.personId !== personId || event.threadId !== threadId)
                return;
            const updatedAt = Date.parse(event.createdAt);
            const payload = event.payload;
            const failed = ['error', 'interrupted', 'cancelled'].includes(event.type);
            if (event.type === 'done' || failed) {
                deliver({
                    status: failed ? 'failed' : 'completed',
                    spokenSummary: typeof payload?.spokenSummary === 'string' ? payload.spokenSummary : undefined,
                    text: typeof payload?.text === 'string' ? payload.text : undefined,
                    error: typeof payload?.error === 'string' ? payload.error : undefined,
                }, event.replayed, updatedAt);
                return;
            }
            watchProgress();
            if (event.type === 'proposal') {
                const proposal = event.payload;
                if (proposal?.personId === personId && proposal.threadId === threadId && proposal.runId === runId &&
                    proposal.status === 'pending')
                    this.opts.onRunProposal?.(proposal);
            }
            if (!controller.signal.aborted)
                this.ingestTask({
                    ...base, status: event.type === 'queued' ? 'queued' : 'running', updatedAt,
                    progress: typeof payload?.label === 'string' ? payload.label : undefined, replayed: event.replayed,
                });
        };
        this.runStreams.set(key, stop);
        signal?.addEventListener('abort', stop, { once: true });
        if (options.timeoutMs !== undefined)
            deadline = setTimeout(stop, options.timeoutMs);
        if (runStreamUrl && typeof EventSource !== 'undefined') {
            try {
                stream = new EventSource(runStreamUrl(runId));
                stream.addEventListener('run_event', onEvent);
                stream.addEventListener('error', startPolling);
                watchProgress();
            }
            catch { /* Start recovery below if SSE cannot open. */ }
        }
        if (!stream) {
            if (readTerminal)
                startPolling();
            else
                stop();
        }
        return stop;
    }
    getTasks() {
        return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt);
    }
    getActiveTasks() {
        return this.getTasks().filter((t) => t.status === 'queued' || t.status === 'running');
    }
    dispose() {
        this.disposed = true;
        for (const stop of this.runStreams.values())
            stop();
        this.runStreams.clear();
        if (this.eventSource) {
            try {
                this.eventSource.close();
            }
            catch {
                // ignore
            }
            this.eventSource = null;
        }
        if (this.pollTimer !== null) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }
}
//# sourceMappingURL=async-tasks.js.map