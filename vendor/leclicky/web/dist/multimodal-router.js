import { buildToolOutputEvents } from '@leclicky/core/openai-events';
import { attachRemoteAudio } from './video-turn.js';
const priorities = ['immediate', 'normal', 'background'];
function copyBinding(binding) {
    return { ...binding, sceneSignature: binding.sceneSignature?.slice() };
}
function sameScope(a, b) {
    return a.sessionGen === b.sessionGen && a.subjectId === b.subjectId && a.threadId === b.threadId;
}
function message(error) { return error instanceof Error ? error.message : String(error); }
/** One router per ordered Realtime transport. Disable VAD create_response when using this scheduler. */
export class MultimodalRouter {
    opts;
    slot;
    requests = new Map();
    deliveries = [];
    outputs = new Set();
    calls = new Map();
    jobs = new Map();
    retired = new Set();
    finished = new Set();
    turn = new AbortController();
    binding;
    remote;
    audioEnded = new Set();
    local = false;
    playback;
    detachRemote;
    echoItems = new Set();
    remoteElement = null;
    speaking = false;
    disposed = false;
    draining = false;
    sequence = 0;
    audioRequestedAt;
    counters = { activeJobs: 0, droppedStaleJobs: 0, responseRetries: 0 };
    constructor(opts) {
        this.opts = opts;
        this.binding = copyBinding(opts.binding ?? { sessionGen: 0, turnGen: 0 });
    }
    get currentBinding() { return copyBinding(this.binding); }
    get metrics() { return { ...this.counters, activeJobs: this.jobs.size }; }
    get responseState() { return this.slot?.state ?? 'idle'; }
    get remoteAudioPlaying() { return !!this.remote; }
    get localAudioPlaying() { return this.local || !!this.playback; }
    get playbackPolicy() { return this.opts.playbackPolicy; }
    applyRemoteTrack(stream, audioEl) {
        this.detachRemote?.();
        this.remoteElement = audioEl;
        this.detachRemote = attachRemoteAudio(stream, audioEl, this.disposed ? 'hostApproved' : this.playbackPolicy, this.opts.onPlaybackBlocked);
    }
    requestResponse(event, opts = {}) {
        if (this.disposed || event.type !== 'response.create')
            return false;
        const priority = opts.priority ?? 'normal';
        this.requests.set(priority, { event, priority, retried: false });
        this.flush();
        return true;
    }
    send(events) {
        if (this.disposed)
            return false;
        try {
            return this.opts.send(events) !== false;
        }
        catch {
            return false;
        }
    }
    get blocked() {
        return this.disposed || !!this.slot || this.speaking || this.localAudioPlaying ||
            (this.playbackPolicy === 'native' && this.remoteAudioPlaying);
    }
    flush() {
        if (this.draining || this.blocked)
            return;
        this.draining = true;
        try {
            while (!this.blocked) {
                const priority = priorities.find(p => this.deliveries.some(d => d.priority === p) || this.requests.has(p));
                if (!priority)
                    break;
                const index = this.deliveries.findIndex(d => d.priority === priority);
                if (index >= 0) {
                    const [delivery] = this.deliveries.splice(index, 1);
                    if (this.valid(delivery.binding, delivery.job?.tool.tier))
                        delivery.run();
                    else {
                        delivery.discard?.();
                        if (delivery.job)
                            this.finish(delivery.job, 'stale');
                    }
                    continue;
                }
                const request = this.requests.get(priority);
                this.requests.delete(priority);
                const eventId = 'lc_response_' + ++this.sequence;
                const slot = { state: 'reserved', request, eventId };
                this.slot = slot; // A synchronous callback or fast job must already see the reservation.
                if (request.retried)
                    this.counters.responseRetries++;
                this.audioRequestedAt = performance.now();
                const event = { ...request.event, event_id: eventId };
                if (this.playbackPolicy === 'hostApproved') {
                    event.response = { ...event.response, output_modalities: ['text'] };
                }
                if (!this.send([event]) && this.slot === slot)
                    this.slot = undefined;
            }
        }
        finally {
            this.draining = false;
        }
    }
    /** Returns false for discarded events. Hosts must also discard those before updating their UI. */
    handleRealtimeEvent(event, options = {}) {
        if (this.disposed)
            return false;
        const response = event.response;
        const id = typeof event.response_id === 'string' ? event.response_id : response?.id;
        const slot = this.slot;
        const itemId = typeof event.item_id === 'string' ? event.item_id : undefined;
        if (itemId && this.echoItems.has(itemId))
            return false;
        switch (event.type) {
            case 'error': {
                const error = event.error;
                if (!slot || !error || (error.event_id && error.event_id !== slot.eventId))
                    return true;
                if (error.code === 'conversation_already_has_active_response') {
                    if (slot.reconciling)
                        return false;
                    const request = slot.request;
                    if (request && !request.retried && !slot.interrupted && !this.requests.has(request.priority)) {
                        this.requests.set(request.priority, { ...request, retried: true });
                    }
                    // The rejected create owns no remote slot. Wait for the server's active response to finish.
                    const activeId = error.response_id ?? error.message?.match(/\b(resp_[\w-]+)/)?.[1] ?? slot.responseId;
                    if (activeId && this.finished.has(activeId)) {
                        this.slot = undefined;
                        this.flush();
                    }
                    else {
                        this.slot = { state: 'generating', reconciling: true, interrupted: slot.interrupted, responseId: activeId };
                    }
                    return false;
                }
                if (error.event_id && slot.state === 'reserved') {
                    this.slot = undefined;
                    this.flush();
                }
                return true;
            }
            case 'response.created':
                if (!id || this.retired.has(id) || this.finished.has(id) || (slot?.responseId && slot.responseId !== id))
                    return false;
                this.slot = { ...slot, state: 'generating', responseId: id };
                if (slot?.interrupted)
                    this.retired.add(id);
                return !slot?.interrupted;
            case 'response.done': {
                if (!id || this.finished.has(id))
                    return false;
                this.finished.add(id);
                if (!slot || (slot.responseId !== id && !(slot.reconciling && !slot.responseId)))
                    return false;
                this.slot = undefined;
                // A short response can finish generating before WebRTC starts playing its buffered audio.
                if (this.playbackPolicy === 'native' && !slot.interrupted && !this.audioEnded.has(id) &&
                    response?.output?.some(item => item.content?.some(part => part.type === 'audio' || part.type === 'output_audio'))) {
                    this.remote = { id };
                }
                this.flush();
                return !slot.interrupted;
            }
            case 'output_audio_buffer.started':
                if (this.playbackPolicy === 'hostApproved' || slot?.interrupted || (id && (this.retired.has(id) || this.audioEnded.has(id))))
                    return false;
                this.remote = { id: id ?? slot?.responseId };
                if (this.remoteElement)
                    this.remoteElement.muted = false;
                this.recordFirstAudio();
                return true;
            case 'output_audio_buffer.stopped':
            case 'output_audio_buffer.cleared':
                if (this.playbackPolicy === 'hostApproved' || (id && this.retired.has(id)))
                    return false;
                const endedId = id ?? this.remote?.id ?? slot?.responseId;
                if (endedId)
                    this.audioEnded.add(endedId);
                if (id && this.remote?.id && this.remote.id !== id)
                    return false;
                this.remote = undefined;
                this.flush();
                return true;
            case 'input_audio_buffer.speech_started':
                if (this.opts.isPlaybackEcho?.(event)) {
                    if (itemId)
                        this.echoItems.add(itemId);
                    return false;
                }
                this.onUserSpeechStart();
                return true;
            case 'input_audio_buffer.speech_stopped':
                if (!options.waitForAudioCommit)
                    this.onUserSpeechEnd();
                return true;
            default:
                if (this.playbackPolicy === 'hostApproved' && /^response\.(output_)?audio\./.test(String(event.type)))
                    return false;
                if (!String(event.type).startsWith('response.'))
                    return true;
                return !slot?.interrupted && !(id && (this.retired.has(id) || this.finished.has(id)));
        }
    }
    recordFirstAudio() {
        if (this.audioRequestedAt === undefined)
            return;
        this.counters.firstAudioMs = performance.now() - this.audioRequestedAt;
        this.audioRequestedAt = undefined;
    }
    onLocalPlaybackStart() { this.local = true; this.recordFirstAudio(); }
    onLocalPlaybackEnd() { this.local = false; this.flush(); }
    onUserSpeechStart(opts = {}) {
        if (this.disposed || opts.playbackEcho || this.speaking)
            return;
        this.speaking = true;
        this.deliveries = this.deliveries.filter(item => {
            if (item.job)
                return true;
            item.discard?.();
            return false;
        });
        this.interrupt();
    }
    onUserSpeechEnd() { this.speaking = false; this.flush(); }
    onExplicitInterrupt() {
        this.speaking = false;
        const pending = this.deliveries;
        this.deliveries = [];
        for (const { job, discard } of pending) {
            discard?.();
            if (job?.settled)
                this.finish(job, 'cancelled');
        }
        this.interrupt();
    }
    interrupt() {
        this.requests.clear();
        this.turn.abort();
        this.turn = new AbortController();
        const slot = this.slot;
        const events = [];
        if (slot && !slot.interrupted) {
            slot.interrupted = true;
            if (slot.responseId)
                this.retired.add(slot.responseId);
            events.push({ type: 'response.cancel', ...(slot.responseId && { response_id: slot.responseId }) });
        }
        if (this.remote?.id)
            this.retired.add(this.remote.id);
        if (this.remote || slot) {
            if (this.remoteElement)
                this.remoteElement.muted = true;
            events.push({ type: 'output_audio_buffer.clear' });
        }
        this.remote = undefined;
        this.stopPlayback();
        if (events.length)
            this.send(events);
    }
    stopPlayback() {
        const playback = this.playback;
        this.playback = undefined;
        playback?.controller.abort();
        if (playback?.isResult && playback.job)
            this.finish(playback.job, 'cancelled');
        if (this.local || playback)
            this.opts.stopLocalPlayback?.();
        this.local = false;
    }
    setBinding(next) {
        if (!sameScope(next, this.binding)) {
            this.binding = copyBinding(next);
            this.invalidate();
        }
        else {
            this.binding = copyBinding(next);
            for (const job of this.jobs.values()) {
                if (!this.valid(job.event.binding, job.tool.tier))
                    this.finish(job, 'stale');
            }
        }
    }
    onSubjectChange(subjectId) {
        this.setBinding({ ...this.binding, subjectId, frameId: undefined, sceneSignature: undefined });
    }
    invalidate() {
        this.speaking = false;
        for (const item of this.deliveries)
            item.discard?.();
        this.deliveries = [];
        for (const job of this.jobs.values())
            this.finish(job, 'stale');
        this.interrupt();
    }
    valid(binding, tier) {
        if (this.disposed || !sameScope(binding, this.binding))
            return false;
        if (tier !== 'vlm')
            return true;
        if (this.opts.isSceneStillValid) {
            try {
                return this.opts.isSceneStillValid(binding);
            }
            catch {
                return false;
            }
        }
        if (binding.frameId !== undefined && binding.frameId !== this.binding.frameId)
            return false;
        const signature = binding.sceneSignature;
        const current = this.binding.sceneSignature;
        return !signature || (!!current && signature.length === current.length && signature.every((value, i) => value === current[i]));
    }
    dispose() {
        if (this.disposed)
            return;
        this.invalidate();
        this.disposed = true;
        this.slot = undefined;
        this.detachRemote?.();
        this.remoteElement = null;
        this.calls.clear();
    }
    speakApproved(utterance) {
        if (!this.valid(utterance.binding) || !this.opts.speakApproved)
            return Promise.resolve(false);
        const approved = { ...utterance, binding: copyBinding(utterance.binding) };
        this.audioRequestedAt ??= performance.now();
        return new Promise(resolve => {
            this.deliveries.push({ binding: approved.binding, priority: approved.priority ?? 'normal',
                run: () => { void this.play(approved).then(resolve); }, discard: () => resolve(false) });
            this.flush();
        });
    }
    async play(utterance, job, onEnd) {
        const controller = new AbortController();
        this.playback = { controller, job, isResult: !!onEnd };
        try {
            if (!this.opts.speakApproved)
                throw new Error('No approved player configured');
            await this.opts.speakApproved(utterance, controller.signal);
            if (controller.signal.aborted)
                return false;
            onEnd?.();
            return true;
        }
        catch (error) {
            if (!controller.signal.aborted) {
                if (job && onEnd)
                    this.finish(job, 'failed', { error: message(error) });
                this.opts.onPlaybackBlocked?.(error);
            }
            return false;
        }
        finally {
            if (this.playback?.controller === controller) {
                this.playback = undefined;
                this.flush();
            }
        }
    }
    /** Shared output ledger for hosts migrating existing synchronous tools. */
    sendToolOutput(callId, data) {
        if (this.disposed || this.outputs.has(callId))
            return false;
        const events = buildToolOutputEvents(callId, data, false);
        this.outputs.add(callId);
        return this.send(events);
    }
    dispatchToolCall(call) {
        const { callId, toolName, args } = call;
        if (this.disposed)
            return Promise.resolve({ status: 'rejected', tier: 'realtime', error: 'Router disposed' });
        const existing = this.calls.get(callId);
        if (existing)
            return existing;
        const binding = copyBinding(call.binding ?? this.binding);
        const tools = this.opts.tools ?? {};
        const tool = Object.hasOwn(tools, toolName) ? tools[toolName] : undefined;
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        this.calls.set(callId, promise); // Before any host hook, including synchronous send.
        const receipt = (output) => {
            const sent = this.sendToolOutput(callId, { ...output });
            resolve(sent ? output : { ...output, status: 'failed', error: 'Receipt transport unavailable' });
            return sent;
        };
        if (!tool || !this.valid(binding, tool.tier) || !callId) {
            receipt({ status: 'rejected', tier: tool?.tier ?? 'realtime', error: 'Unknown tool or invalid binding' });
        }
        else if (tool.tier === 'realtime') {
            void this.quick(tool, args, { callId, binding, signal: this.turn.signal }, receipt);
        }
        else {
            const jobId = crypto.randomUUID();
            const idempotencyKey = JSON.stringify([binding.sessionGen, binding.threadId, binding.subjectId, callId]);
            const now = Date.now();
            const event = { jobId, idempotencyKey, callId, toolName, tier: tool.tier, status: 'queued',
                label: tool.label, binding, startedAt: now, updatedAt: now };
            const job = { event, tool, controller: new AbortController(), settled: false };
            this.jobs.set(jobId, job);
            if (!receipt({ status: 'queued', tier: tool.tier, jobId, idempotencyKey })) {
                this.finish(job, 'failed', { error: 'Receipt transport unavailable' });
                return promise;
            }
            this.opts.onJobEvent?.({ ...event });
            if (tool.acknowledgement && this.opts.speakApproved) {
                const ack = { ...tool.acknowledgement, binding, priority: 'immediate' };
                // In verified-only mode the remote generator is silent. A local ack can play during its tool call.
                if (this.playbackPolicy === 'hostApproved' && !this.speaking && !this.localAudioPlaying) {
                    void this.play(ack, job);
                }
                else {
                    this.deliveries.push({ binding, priority: 'immediate', job, run: () => { void this.play(ack, job); } });
                    this.flush();
                }
            }
            else
                this.requestResponse({ type: 'response.create' }, { priority: 'background' });
            // Backend setup (even synchronous work before its first await) is off the receipt path.
            setTimeout(() => { void this.admit(job, args, { callId, binding, jobId, idempotencyKey, signal: job.controller.signal }); }, 0);
        }
        return promise;
    }
    async quick(tool, args, ctx, receipt) {
        const start = performance.now();
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.signal]);
        const timer = setTimeout(() => controller.abort(new Error('Quick tool timed out')), tool.timeoutMs ?? 250);
        let rejectAbort;
        const abort = new Promise((_, reject) => { rejectAbort = reject; });
        const aborted = () => rejectAbort(signal.reason);
        signal.addEventListener('abort', aborted, { once: true });
        try {
            const result = await Promise.race([tool.run(args, { ...ctx, signal }), abort]);
            signal.throwIfAborted();
            if (receipt({ status: 'completed', tier: 'realtime', data: result.data, spokenAck: result.spokenSummary })) {
                if (result.spokenSummary && this.opts.speakApproved)
                    this.speakApproved({ binding: ctx.binding, text: result.spokenSummary, clipId: result.clipId });
                else
                    this.requestResponse({ type: 'response.create' });
            }
        }
        catch (error) {
            if (receipt({ status: 'failed', tier: 'realtime', error: message(error) }) && !ctx.signal.aborted) {
                this.requestResponse({ type: 'response.create' });
            }
        }
        finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', aborted);
            this.counters.tier1ReceiptMs = performance.now() - start;
        }
    }
    async admit(job, args, context) {
        if (job.controller.signal.aborted || job.settled)
            return;
        try {
            const admitted = await job.tool.admit(args, context);
            // A stream may already have supplied the terminal event during admission.
            if (!job.settled && !job.controller.signal.aborted) {
                job.event = { ...job.event, status: 'running', updatedAt: Date.now() };
                this.opts.onJobEvent?.({ ...job.event });
            }
            if (admitted?.completion)
                this.settleJob(context.jobId, { status: 'completed', result: await admitted.completion });
        }
        catch (error) {
            this.settleJob(context.jobId, { status: 'failed', error: message(error) });
        }
    }
    /** First terminal source wins. Check binding again at the actual delivery boundary. */
    settleJob(jobId, outcome) {
        const job = this.jobs.get(jobId);
        if (!job || job.settled)
            return;
        job.settled = true;
        if (!this.valid(job.event.binding, job.tool.tier)) {
            this.finish(job, 'stale');
            return;
        }
        if (outcome.status !== 'completed') {
            this.finish(job, outcome.status, outcome.status === 'failed' ? { error: outcome.error } : {});
            return;
        }
        this.deliveries.push({ binding: job.event.binding, job, priority: 'background', run: () => this.deliver(job, outcome.result) });
        this.flush();
    }
    deliver(job, result) {
        const { binding, toolName, jobId } = job.event;
        const direct = job.tool.deliverMode === 'speakDirectly';
        const complete = () => {
            if (!this.jobs.has(jobId))
                return;
            if (!this.valid(binding, job.tool.tier)) {
                this.finish(job, 'stale');
                return;
            }
            let summary;
            try {
                summary = (result.spokenSummary ?? JSON.stringify(result.data ?? {})).slice(0, 2048);
            }
            catch {
                this.finish(job, 'failed', { error: 'Tool result must be JSON serializable' });
                return;
            }
            const note = JSON.stringify({ source: 'application', toolName, jobId, spoken: direct, summary });
            if (!this.send([{ type: 'conversation.item.create', item: { type: 'message', role: 'user',
                        content: [{ type: 'input_text', text: note }] } }])) {
                this.finish(job, 'failed', { error: 'Result transport unavailable' });
                return;
            }
            this.finish(job, 'completed', { result: result.data, spokenSummary: result.spokenSummary });
            if (!direct && this.valid(binding, job.tool.tier))
                this.requestResponse({ type: 'response.create' }, { priority: 'background' });
        };
        if (!direct) {
            complete();
            return;
        }
        if (!result.spokenSummary) {
            this.finish(job, 'failed', { error: 'Missing approved sentence' });
            return;
        }
        this.play({ binding, text: result.spokenSummary, clipId: result.clipId, priority: 'background', source: toolName }, job, complete);
    }
    cancelJob(jobId) {
        const job = this.jobs.get(jobId);
        if (!job)
            return;
        this.finish(job, 'cancelled');
        this.flush();
    }
    finish(job, status, extra = {}) {
        if (!this.jobs.delete(job.event.jobId))
            return;
        job.settled = true;
        job.controller.abort();
        if ((status === 'stale' || status === 'cancelled') && this.playback?.job === job)
            this.stopPlayback();
        this.deliveries = this.deliveries.filter(d => d.job !== job);
        if (status === 'stale')
            this.counters.droppedStaleJobs++;
        const updatedAt = Date.now();
        this.opts.onJobEvent?.({ ...job.event, ...extra, status, updatedAt, durationMs: updatedAt - job.event.startedAt });
    }
}
//# sourceMappingURL=multimodal-router.js.map