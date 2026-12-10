// K1-B: client-side multi-step UI runner (`do_steps`) and DOM settle wait.
// Runs navigate / click / focus / open_document / scroll_to / wait_for in order with NO model round trip
// between steps, waiting for route change + 150 ms of DOM quiet (2 s max) after navigate or click.
import { captureDomSnapshot, isGuideProtected, clickableFor, formatCompactSnapshot, resolveTargetElement, } from './dom-snapshot.js';
function defaultNow() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
}
function foldText(raw) {
    return raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}
export function normalizeRoute(raw) {
    const s = (raw ?? '').trim();
    if (!s)
        return '/';
    const withoutHash = s.split('#')[0] ?? '';
    const withoutQuery = withoutHash.split('?')[0] ?? '';
    const cleaned = withoutQuery.replace(/\/+$/, '');
    if (!cleaned)
        return '/';
    return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}
/** Extracts a same-origin pathname if `el` is a link that navigates to another route. */
export function extractHrefPath(el) {
    const href = el.getAttribute?.('href')?.trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:')) {
        return null;
    }
    const target = el.getAttribute?.('target')?.trim().toLowerCase();
    if (target === '_blank')
        return null;
    if (href.startsWith('/'))
        return normalizeRoute(href);
    try {
        if (typeof window !== 'undefined' && window.location?.origin) {
            const u = new URL(href, window.location.origin);
            if (u.origin === window.location.origin)
                return normalizeRoute(u.pathname);
        }
    }
    catch {
        return null;
    }
    return null;
}
function isOverlayMutationTarget(node) {
    if (!node)
        return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || typeof el.closest !== 'function')
        return false;
    return Boolean(el.closest('[data-openclicky-ui], .oc-focus-layer, .oc-hud-root'));
}
/**
 * Waits until the DOM settles after a navigation or click:
 * - If `expectRouteChange` is true, waits until the route changes (or matches `expectedRoute`).
 * - Then waits until there is no non-overlay DOM mutation for `quietMs` (default 150 ms).
 * - Always resolves within `maxMs` (default 2000 ms) or immediately on `shouldAbort()`.
 */
export function waitForDomSettle(opts) {
    const now = opts.now ?? defaultNow;
    const quietMs = opts.quietMs ?? 150;
    const maxMs = opts.maxMs ?? 2000;
    const pollMs = opts.pollMs ?? 20;
    const t0 = now();
    const initialRoute = normalizeRoute(opts.getRoute());
    const normBefore = normalizeRoute(opts.beforeRoute || initialRoute);
    const normExpected = opts.expectedRoute ? normalizeRoute(opts.expectedRoute) : null;
    const routeMatches = (cur) => {
        if (normExpected)
            return cur === normExpected;
        return cur !== normBefore;
    };
    // If we expected a route change to the route we are already on, no change is needed.
    const needRouteChange = Boolean(opts.expectRouteChange) && (!normExpected || normExpected !== normBefore);
    return new Promise((resolve) => {
        let done = false;
        let lastObservedRoute = initialRoute;
        let routeReady = !needRouteChange || routeMatches(initialRoute);
        let lastActivityAt = now();
        let stopObserver = null;
        let pollTimer = null;
        let quietTimer = null;
        let maxTimer = null;
        const cleanup = () => {
            if (stopObserver) {
                try {
                    stopObserver();
                }
                catch {
                    // ignore
                }
                stopObserver = null;
            }
            if (pollTimer !== null) {
                clearInterval(pollTimer);
                pollTimer = null;
            }
            if (quietTimer !== null) {
                clearTimeout(quietTimer);
                quietTimer = null;
            }
            if (maxTimer !== null) {
                clearTimeout(maxTimer);
                maxTimer = null;
            }
        };
        const finish = (flags) => {
            if (done)
                return;
            done = true;
            cleanup();
            const cur = normalizeRoute(opts.getRoute());
            resolve({
                ...flags,
                routeChanged: cur !== normBefore,
                route: cur,
                ms: Math.max(0, Math.round(now() - t0)),
            });
        };
        const scheduleQuietCheck = () => {
            if (done || !routeReady)
                return;
            if (quietTimer !== null)
                clearTimeout(quietTimer);
            const elapsedSinceActivity = Math.max(0, now() - lastActivityAt);
            const remaining = Math.max(0, quietMs - elapsedSinceActivity);
            quietTimer = setTimeout(() => {
                quietTimer = null;
                if (done)
                    return;
                if (opts.shouldAbort?.()) {
                    finish({ settled: false, timedOut: false, aborted: true });
                    return;
                }
                const cur = normalizeRoute(opts.getRoute());
                if (cur !== lastObservedRoute) {
                    lastObservedRoute = cur;
                    lastActivityAt = now();
                    scheduleQuietCheck();
                    return;
                }
                if (now() - lastActivityAt >= quietMs - 1) {
                    finish({ settled: true, timedOut: false, aborted: false });
                }
                else {
                    scheduleQuietCheck();
                }
            }, remaining);
        };
        const checkRoute = () => {
            if (done)
                return;
            if (opts.shouldAbort?.()) {
                finish({ settled: false, timedOut: false, aborted: true });
                return;
            }
            const cur = normalizeRoute(opts.getRoute());
            if (cur !== lastObservedRoute) {
                lastObservedRoute = cur;
                lastActivityAt = now();
                if (!routeReady && routeMatches(cur)) {
                    routeReady = true;
                }
                if (routeReady)
                    scheduleQuietCheck();
            }
            else if (!routeReady && routeMatches(cur)) {
                routeReady = true;
                lastActivityAt = now();
                scheduleQuietCheck();
            }
        };
        const onMutation = () => {
            if (done)
                return;
            lastActivityAt = now();
            checkRoute();
            if (routeReady)
                scheduleQuietCheck();
        };
        if (opts.observeMutations) {
            stopObserver = opts.observeMutations(onMutation);
        }
        else if (typeof MutationObserver !== 'undefined') {
            const targetRoot = opts.root ?? (typeof document !== 'undefined' ? document.body : null);
            if (targetRoot) {
                const obs = new MutationObserver((records) => {
                    const relevant = records.some((r) => !isOverlayMutationTarget(r.target));
                    if (relevant)
                        onMutation();
                });
                obs.observe(targetRoot, { childList: true, subtree: true, attributes: true, characterData: true });
                stopObserver = () => obs.disconnect();
            }
        }
        maxTimer = setTimeout(() => {
            finish({ settled: false, timedOut: true, aborted: false });
        }, maxMs);
        pollTimer = setInterval(checkRoute, pollMs);
        if (routeReady) {
            scheduleQuietCheck();
        }
    });
}
function normalizeStep(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const obj = raw;
    if (typeof obj['navigate'] === 'string' && obj['navigate'].trim()) {
        return { navigate: obj['navigate'].trim() };
    }
    if (typeof obj['click'] === 'string' && obj['click'].trim()) {
        return { click: obj['click'].trim() };
    }
    if (Array.isArray(obj['focus'])) {
        const targets = obj['focus']
            .filter((x) => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim());
        if (targets.length > 0)
            return { focus: targets };
    }
    else if (typeof obj['focus'] === 'string' && obj['focus'].trim()) {
        return { focus: [obj['focus'].trim()] };
    }
    if (typeof obj['open_document'] === 'string' && obj['open_document'].trim()) {
        return { open_document: obj['open_document'].trim() };
    }
    if (typeof obj['scroll_to'] === 'string' && obj['scroll_to'].trim()) {
        return { scroll_to: obj['scroll_to'].trim() };
    }
    if (typeof obj['wait_for'] === 'string' && obj['wait_for'].trim()) {
        return { wait_for: obj['wait_for'].trim() };
    }
    return null;
}
async function waitForTextOnPage(text, env, now) {
    const needle = foldText(text);
    if (!needle)
        return true;
    const maxMs = env.maxWaitForMs ?? 2000;
    const deadline = now() + maxMs;
    const resolveTarget = env.resolveTarget ?? ((t) => resolveTargetElement(t));
    const getPageText = env.getPageText ??
        (() => (typeof document !== 'undefined' ? document.body?.textContent ?? '' : ''));
    const present = () => {
        if (foldText(getPageText()).includes(needle))
            return true;
        try {
            return Boolean(resolveTarget(text));
        }
        catch {
            return false;
        }
    };
    if (env.shouldAbort?.() || env.signal?.aborted)
        return false;
    if (present())
        return true;
    return new Promise((resolve) => {
        const abort = () => finish(false);
        const check = () => {
            if (env.shouldAbort?.())
                finish(false);
            else if (present())
                finish(true);
        };
        const timer = setTimeout(() => finish(present() && !env.shouldAbort?.()), Math.max(0, deadline - now()));
        let stop = () => { };
        function finish(found) {
            clearTimeout(timer);
            stop();
            env.signal?.removeEventListener('abort', abort);
            resolve(found);
        }
        if (env.observeMutations)
            stop = env.observeMutations(check);
        else if (typeof MutationObserver !== 'undefined') {
            const observer = new MutationObserver(check);
            observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
            stop = () => observer.disconnect();
        }
        env.signal?.addEventListener('abort', abort, { once: true });
    });
}
export async function runDoSteps(rawArgs, env) {
    const now = env.now ?? defaultNow;
    const t0 = now();
    const goal = typeof rawArgs.goal === 'string' ? rawArgs.goal.trim() : '';
    const rawSteps = Array.isArray(rawArgs.steps) ? rawArgs.steps : [];
    const done = [];
    let failed = null;
    const resolveTarget = env.resolveTarget ?? ((t) => resolveTargetElement(t));
    const resolveClickable = env.resolveClickable ?? clickableFor;
    const capturePage = () => {
        const snap = env.captureSnapshot
            ? env.captureSnapshot()
            : captureDomSnapshot({ route: env.getRoute() });
        return formatCompactSnapshot(snap, 1500);
    };
    if (rawSteps.length === 0) {
        return {
            ok: false,
            goal,
            done,
            failed: { index: 0, step: { wait_for: '' }, reason: 'Aucune étape fournie.', ms: 0 },
            page: capturePage(),
            totalMs: Math.max(0, Math.round(now() - t0)),
        };
    }
    for (let i = 0; i < rawSteps.length; i++) {
        if (env.shouldAbort?.()) {
            const step = normalizeStep(rawSteps[i]) ?? { wait_for: '' };
            failed = {
                index: i,
                step,
                reason: 'Séquence interrompue par l’utilisateur.',
                ms: 0,
            };
            break;
        }
        const step = normalizeStep(rawSteps[i]);
        const stepT0 = now();
        if (!step) {
            failed = {
                index: i,
                step: { wait_for: '' },
                reason: `Étape #${i + 1} invalide.`,
                ms: 0,
            };
            break;
        }
        try {
            if ('navigate' in step) {
                const beforeRoute = normalizeRoute(env.getRoute());
                const expectedRoute = step.navigate.startsWith('/')
                    ? normalizeRoute(step.navigate)
                    : env.resolveRoute
                        ? env.resolveRoute(step.navigate)
                        : null;
                const ok = await env.navigate(step.navigate);
                if (!ok) {
                    failed = {
                        index: i,
                        step,
                        reason: `Route "${step.navigate}" introuvable.`,
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                const alreadyThere = Boolean(expectedRoute && normalizeRoute(expectedRoute) === beforeRoute);
                if (!env.acknowledgedNavigation && !alreadyThere) {
                    await waitForDomSettle({
                        getRoute: env.getRoute,
                        beforeRoute,
                        expectRouteChange: true,
                        expectedRoute,
                        quietMs: env.quietMs ?? 150,
                        maxMs: env.maxSettleMs ?? 2000,
                        observeMutations: env.observeMutations,
                        shouldAbort: env.shouldAbort,
                        now,
                    });
                }
                done.push({
                    index: i,
                    step,
                    ms: Math.max(0, Math.round(now() - stepT0)),
                    detail: normalizeRoute(env.getRoute()),
                });
            }
            else if ('click' in step) {
                const found = resolveTarget(step.click);
                if (!found) {
                    failed = {
                        index: i,
                        step,
                        reason: `Élément "${step.click}" introuvable sur la page.`,
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                const el = resolveClickable(found);
                if (isGuideProtected(found) || isGuideProtected(el))
                    throw new Error('Action réservée à la personne.');
                const htmlEl = el;
                if (htmlEl.disabled || el.getAttribute?.('aria-disabled') === 'true') {
                    failed = {
                        index: i,
                        step,
                        reason: `L'élément "${step.click}" est désactivé.`,
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                const beforeRoute = normalizeRoute(env.getRoute());
                const hrefPath = extractHrefPath(el);
                const expectRouteChange = Boolean(hrefPath && hrefPath !== beforeRoute);
                await env.pulseClick?.(el);
                if (env.shouldAbort?.()) {
                    failed = {
                        index: i,
                        step,
                        reason: 'Séquence interrompue par l’utilisateur.',
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                if (isGuideProtected(el))
                    throw new Error('Action réservée à la personne.');
                if (env.acknowledgedNavigation && expectRouteChange) {
                    const href = el.getAttribute('href');
                    if (!href || !await env.navigate(href))
                        throw new Error('Navigation non confirmée.');
                }
                else {
                    if (env.performClick)
                        env.performClick(el);
                    else
                        htmlEl.click();
                    if (!env.acknowledgedNavigation)
                        await waitForDomSettle({
                            getRoute: env.getRoute, beforeRoute, expectRouteChange, expectedRoute: hrefPath,
                            quietMs: env.quietMs, maxMs: env.maxSettleMs, observeMutations: env.observeMutations,
                            shouldAbort: env.shouldAbort, now,
                        });
                }
                const label = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
                done.push({
                    index: i,
                    step,
                    ms: Math.max(0, Math.round(now() - stepT0)),
                    detail: label || step.click,
                });
            }
            else if ('fill' in step) {
                const { target, value, submit } = step.fill;
                const found = resolveTarget(target);
                const inputEl = found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement
                    ? found
                    : found?.querySelector?.('input, textarea') ?? null;
                if (!inputEl || !(inputEl instanceof HTMLInputElement || inputEl instanceof HTMLTextAreaElement)) {
                    failed = {
                        index: i,
                        step,
                        reason: `Champ "${target}" introuvable sur la page.`,
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                if (isGuideProtected(inputEl) || inputEl.type === 'password') {
                    throw new Error('Action réservée à la personne.');
                }
                await env.pulseClick?.(inputEl);
                inputEl.focus();
                const proto = inputEl instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter)
                    setter.call(inputEl, value);
                else
                    inputEl.value = value;
                inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                if (submit) {
                    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                    inputEl.form?.requestSubmit?.();
                }
                await waitForDomSettle({
                    getRoute: env.getRoute,
                    beforeRoute: normalizeRoute(env.getRoute()),
                    expectRouteChange: false,
                    quietMs: env.quietMs ?? 120,
                    maxMs: env.maxSettleMs ?? 1200,
                    observeMutations: env.observeMutations,
                    shouldAbort: env.shouldAbort,
                    now,
                });
                done.push({
                    index: i,
                    step,
                    ms: Math.max(0, Math.round(now() - stepT0)),
                    detail: `${target} = ${value.slice(0, 40)}`,
                });
            }
            else if ('focus' in step) {
                const items = step.focus.map((target) => ({ target }));
                const res = await env.focus(items);
                if (!res.ok || res.found === false || (Array.isArray(res.shown) && res.shown.length === 0)) {
                    failed = {
                        index: i,
                        step,
                        reason: res.error ?? `Impossible de cadrer : ${step.focus.join(', ')}.`,
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                done.push({
                    index: i,
                    step,
                    ms: Math.max(0, Math.round(now() - stepT0)),
                    detail: `${res.shown?.length ?? items.length} élément(s) cadré(s)`,
                });
            }
            else if ('open_document' in step) {
                if (!env.openDocument) {
                    failed = {
                        index: i,
                        step,
                        reason: 'open_document non connecté.',
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                const res = await env.openDocument(step.open_document);
                if (!res || res['ok'] !== true) {
                    failed = {
                        index: i,
                        step,
                        reason: String(res?.['error'] ?? `Document "${step.open_document}" introuvable.`),
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                done.push({
                    index: i,
                    step,
                    ms: Math.max(0, Math.round(now() - stepT0)),
                    detail: typeof res['opened'] === 'string' ? res['opened'] : step.open_document,
                });
            }
            else if ('scroll_to' in step) {
                const found = resolveTarget(step.scroll_to);
                if (!found) {
                    failed = {
                        index: i,
                        step,
                        reason: `Élément "${step.scroll_to}" introuvable pour défiler.`,
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                if (env.scrollTo) {
                    await env.scrollTo(found);
                }
                else {
                    found.scrollIntoView?.({ behavior: 'auto', block: 'center', inline: 'nearest' });
                }
                done.push({
                    index: i,
                    step,
                    ms: Math.max(0, Math.round(now() - stepT0)),
                    detail: step.scroll_to,
                });
            }
            else if ('wait_for' in step) {
                const ok = await waitForTextOnPage(step.wait_for, env, now);
                if (!ok) {
                    failed = {
                        index: i,
                        step,
                        reason: `Texte "${step.wait_for}" non apparu dans le délai.`,
                        ms: Math.max(0, Math.round(now() - stepT0)),
                    };
                    break;
                }
                done.push({
                    index: i,
                    step,
                    ms: Math.max(0, Math.round(now() - stepT0)),
                    detail: step.wait_for,
                });
            }
        }
        catch (err) {
            failed = {
                index: i,
                step,
                reason: err instanceof Error ? err.message : String(err),
                ms: Math.max(0, Math.round(now() - stepT0)),
            };
            break;
        }
    }
    return {
        ok: failed === null,
        goal,
        done,
        failed,
        page: capturePage(),
        totalMs: Math.max(0, Math.round(now() - t0)),
    };
}
//# sourceMappingURL=do-steps.js.map