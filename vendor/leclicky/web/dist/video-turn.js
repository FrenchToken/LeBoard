export const TURN_PHOTO_ACK_CAP_MS = 800;
class PhotoTurn {
    index;
    trigger;
    captureController;
    earlyAcks = new Set();
    photoId = null;
    capturePending = false;
    attempts = 0;
    captured = 0;
    sent = 0;
    acked = 0;
    ackCapMs;
    spec = null;
    responded = false;
    timer;
    constructor(index, trigger, capMs) {
        this.index = index;
        this.trigger = trigger;
        this.ackCapMs = capMs;
    }
}
export class TurnGate {
    deps;
    turn = null;
    sequence = 0;
    totalCaptured = 0;
    totalSent = 0;
    totalAcked = 0;
    constructor(deps) {
        this.deps = deps;
    }
    get currentTurnIndex() { return this.sequence; }
    get stats() { return this.getStats(); }
    getStats() {
        const t = this.turn;
        return {
            turnIndex: this.sequence, trigger: t?.trigger ?? 'start',
            captured: t?.captured ?? 0, sent: t?.sent ?? 0, acked: t?.acked ?? 0,
            totalCaptured: this.totalCaptured, totalSent: this.totalSent, totalAcked: this.totalAcked,
        };
    }
    beginTurn(trigger) {
        this.reset();
        const turn = new PhotoTurn(++this.sequence, trigger, this.deps.capMs ?? TURN_PHOTO_ACK_CAP_MS);
        this.turn = turn;
        this.deps.onStats?.(this.stats);
        void this.capture(turn);
        return turn.index;
    }
    onItemAdded(itemId) {
        const t = this.turn;
        if (!t || !itemId || t.acked)
            return;
        if (itemId === t.photoId) {
            this.acknowledge(t);
            this.deps.onStats?.(this.stats);
            this.advance(t);
        }
        else if (t.capturePending) {
            t.earlyAcks.add(itemId);
        }
    }
    requestResponse(spec, fallbackTrigger = 'vad') {
        if (!this.turn || this.turn.responded)
            this.beginTurn(fallbackTrigger);
        const t = this.turn;
        if (t.spec)
            return;
        t.spec = spec;
        this.advance(t);
    }
    triggerAndRespond(trigger, spec) {
        this.beginTurn(trigger);
        this.requestResponse(spec, trigger);
    }
    reset() {
        if (!this.turn)
            return;
        clearTimeout(this.turn.timer);
        this.turn.captureController?.abort();
        this.turn = null;
    }
    acknowledge(t) {
        t.acked++;
        this.totalAcked++;
    }
    async capture(t) {
        t.attempts++;
        t.capturePending = true;
        const controller = new AbortController();
        t.captureController = controller;
        t.timer = setTimeout(() => {
            controller.abort();
            t.capturePending = false;
            t.earlyAcks.clear();
            if (t.spec)
                this.respond(t);
        }, this.deps.captureDeadlineMs ?? 2500);
        let result;
        try {
            result = await this.deps.captureAndSendPhoto(controller.signal);
        }
        catch { /* A failed capture can be retried once at the gate. */ }
        if (this.turn !== t || controller.signal.aborted)
            return;
        clearTimeout(t.timer);
        t.timer = undefined;
        t.capturePending = false;
        if (result?.captured) {
            t.captured++;
            this.totalCaptured++;
        }
        if (result?.sent && result.id) {
            t.sent++;
            this.totalSent++;
            t.photoId = result.id;
            t.ackCapMs = result.capMs ?? t.ackCapMs;
            if (result.acked || t.earlyAcks.has(result.id))
                this.acknowledge(t);
        }
        t.earlyAcks.clear();
        this.deps.onStats?.(this.stats);
        this.advance(t);
    }
    advance(t) {
        if (this.turn !== t || !t.spec || t.responded || t.capturePending)
            return;
        if (t.photoId && !t.acked) {
            t.timer ??= setTimeout(() => this.respond(t), t.ackCapMs);
        }
        else if (!t.photoId && t.attempts < 2) {
            void this.capture(t);
        }
        else {
            this.respond(t);
        }
    }
    respond(t) {
        if (this.turn !== t || !t.spec || t.responded)
            return;
        clearTimeout(t.timer);
        t.responded = true;
        this.deps.emitResponse(t.spec, { hasPhoto: t.acked > 0, photoAcked: t.acked > 0, photoSent: t.sent > 0 });
    }
}
/** Record a frame only after send succeeds. Delete the ID returned by recordSent. */
export class SentFrameRing {
    keepCount;
    ids = [];
    constructor(keepCount = 3) {
        this.keepCount = keepCount;
        if (!Number.isSafeInteger(keepCount) || keepCount < 1)
            throw new RangeError('keepCount must be positive');
    }
    /** Preview the next eviction without changing retention. */
    nextEvictionId() {
        return this.ids.length === this.keepCount ? this.ids[0] : null;
    }
    recordSent(id) {
        if (!id || this.ids.includes(id))
            return null;
        this.ids.push(id);
        return this.ids.length > this.keepCount ? this.ids.shift() : null;
    }
}
export function canSendDataChannel(dc, byteLength, maxBufferedBytes = 1_048_576) {
    return dc?.readyState === 'open' && Number.isSafeInteger(byteLength) && byteLength >= 0 &&
        dc.bufferedAmount + byteLength <= maxBufferedBytes;
}
export class VideoResponseFence {
    activeResponseId = null;
    retiredResponseIds = new Set();
    activeTurnGen = 0;
    turn = new AbortController();
    candidates = new Map();
    // A final consumes its item. A timed-out candidate can still receive a genuine final in the same turn.
    speechGenerations = new Map();
    waiters = new Set();
    watchdog;
    work = new Set();
    get signal() { return this.turn.signal; }
    get activeWorkCount() { return this.work.size; }
    get isBusy() {
        return this.activeResponseId !== null || this.work.size > 0 || this.watchdog !== undefined || this.hasProvisionalSpeech();
    }
    /** The returned release function is idempotent and safe across turn rotations. */
    beginWork() {
        const token = Symbol();
        this.work.add(token);
        return () => { this.work.delete(token); };
    }
    endWork() {
        const token = this.work.values().next().value;
        if (token)
            this.work.delete(token);
    }
    beginProvisionalSpeech(itemId, opts = {}) {
        if (!itemId || this.speechGenerations.has(itemId))
            return;
        this.speechGenerations.set(itemId, this.activeTurnGen);
        this.candidates.set(itemId, setTimeout(() => {
            this.candidates.delete(itemId);
            if (!this.hasProvisionalSpeech())
                this.releaseWaiters(true);
            opts.onExpire?.(itemId);
        }, opts.expireMs ?? 8000));
    }
    commitSpeech(itemId, transcript) {
        const generation = this.speechGenerations.get(itemId);
        if (!itemId || (generation !== undefined && generation !== this.activeTurnGen)) {
            return { committed: false, supersededPrevious: false };
        }
        if (!/[\p{L}\p{N}]/u.test(transcript.trim())) {
            this.cancelProvisionalSpeech(itemId);
            return { committed: false, supersededPrevious: false };
        }
        const supersededPrevious = this.activeResponseId !== null || this.work.size > 0 || this.watchdog !== undefined;
        this.resolveCandidate(itemId);
        this.rotate();
        return { committed: true, supersededPrevious };
    }
    cancelProvisionalSpeech(itemId) {
        if (itemId !== undefined)
            this.resolveCandidate(itemId);
        else
            for (const id of this.candidates.keys())
                this.resolveCandidate(id);
        if (!this.hasProvisionalSpeech())
            this.releaseWaiters(true);
    }
    resolveCandidate(id) {
        this.speechGenerations.set(id, -1);
        clearTimeout(this.candidates.get(id));
        this.candidates.delete(id);
    }
    hasProvisionalSpeech() { return this.candidates.size > 0; }
    waitForProvisionalResolution(signal) {
        if (signal?.aborted)
            return Promise.resolve(false);
        if (!this.hasProvisionalSpeech())
            return Promise.resolve(true);
        return new Promise(resolve => {
            const finish = (deliver) => {
                this.waiters.delete(finish);
                signal?.removeEventListener('abort', abort);
                resolve(deliver);
            };
            const abort = () => finish(false);
            this.waiters.add(finish);
            signal?.addEventListener('abort', abort, { once: true });
        });
    }
    releaseWaiters(deliver) {
        for (const finish of this.waiters)
            finish(deliver);
    }
    armResponseWatchdog(ms, onTimeout) {
        this.clearResponseWatchdog();
        this.watchdog = setTimeout(() => {
            this.watchdog = undefined;
            onTimeout();
        }, ms);
    }
    clearResponseWatchdog() {
        clearTimeout(this.watchdog);
        this.watchdog = undefined;
    }
    rotate() {
        this.finish();
        for (const id of this.candidates.keys())
            this.resolveCandidate(id);
        this.releaseWaiters(false);
        this.turn.abort();
        this.turn = new AbortController();
        this.activeTurnGen++;
    }
    tag(event) {
        const response = event.response;
        return { ...event, response: { ...response, metadata: { ...response?.metadata, video_turn: String(this.activeTurnGen) } } };
    }
    accept(event) {
        const response = event.response;
        const item = event.item;
        const id = event.response_id ?? response?.id ?? item?.response_id;
        const generation = response?.metadata?.video_turn;
        if (typeof id === 'string' && this.retiredResponseIds.has(id))
            return false;
        if (event.type === 'response.created') {
            if (typeof id !== 'string')
                return false;
            if (generation !== String(this.activeTurnGen) || (this.activeResponseId && this.activeResponseId !== id)) {
                this.retire(id);
                return false;
            }
            this.activeResponseId = id;
            return true;
        }
        if (generation !== undefined && generation !== String(this.activeTurnGen))
            return false;
        if (typeof id === 'string')
            return id === this.activeResponseId;
        const type = String(event.type);
        return !type.startsWith('response.') && !type.startsWith('output_audio_buffer.');
    }
    finish() {
        if (this.activeResponseId)
            this.retire(this.activeResponseId);
        this.activeResponseId = null;
        this.clearResponseWatchdog();
    }
    retire(id) {
        this.retiredResponseIds.add(id);
        if (this.retiredResponseIds.size > 64)
            this.retiredResponseIds.delete(this.retiredResponseIds.values().next().value);
    }
}
/** Call inside the tap handler, before awaiting getUserMedia or a session token. */
export function primeAudioElement(audioEl) {
    audioEl.setAttribute('playsinline', '');
    audioEl.setAttribute('webkit-playsinline', '');
    audioEl.autoplay = true;
    if (audioEl.srcObject || audioEl.src)
        return;
    const silence = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQQAAAAAAAAA';
    audioEl.src = silence;
    const release = () => {
        if (audioEl.src === silence && !audioEl.srcObject) {
            audioEl.pause();
            audioEl.removeAttribute('src');
        }
    };
    try {
        void audioEl.play().then(release, release);
    }
    catch {
        release();
    }
}
/** A remote track can arrive even in a session configured for text output. */
export function attachRemoteAudio(stream, audioEl, policy, onBlocked) {
    const tracks = stream.getAudioTracks();
    if (policy === 'hostApproved') {
        for (const track of tracks)
            track.enabled = false;
        if (audioEl) {
            audioEl.muted = true;
            audioEl.volume = 0;
            audioEl.autoplay = false;
            audioEl.pause();
            audioEl.srcObject = null;
            audioEl.removeAttribute('src');
        }
        return () => { };
    }
    if (!audioEl)
        return () => { };
    audioEl.setAttribute('playsinline', '');
    audioEl.setAttribute('webkit-playsinline', '');
    audioEl.removeAttribute('src');
    audioEl.autoplay = true;
    audioEl.muted = false;
    audioEl.volume = 1;
    for (const track of tracks)
        track.enabled = true;
    audioEl.srcObject = stream;
    const blocked = (error) => {
        if (audioEl.srcObject === stream)
            onBlocked?.(error);
    };
    try {
        void audioEl.play().catch(blocked);
    }
    catch (error) {
        blocked(error);
    }
    return () => {
        if (audioEl.srcObject !== stream)
            return;
        audioEl.pause();
        audioEl.srcObject = null;
    };
}
//# sourceMappingURL=video-turn.js.map