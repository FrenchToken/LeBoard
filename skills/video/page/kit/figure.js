// Figures for a written explainer page.
//
// Each figure draws one small SVG world as a pure function of its state. The reader drives it:
// Play and a time scrubber with labelled steps (a mechanism), sliders named after real
// quantities (a cost, a parameter), and an optional prediction that stops the figure until
// the reader answers. Plain JavaScript, no library.
//
//   <figure class="fig" id="fig-cache">
//     <svg viewBox="0 0 600 340" role="img" aria-labelledby="fig-cache-cap">...the t = 0 world...</svg>
//     <figcaption id="fig-cache-cap">What the figure shows at the end, in words.</figcaption>
//   </figure>
//   Fig.create("fig-cache", {
//     duration: 8,                                     // seconds; 0 = no timeline (sliders only)
//     steps: [{ at: 2, label: "The" }, { at: 4, label: "capital" }],   // chips; Play stops at each
//     sliders: [{ name: "tokens", label: "Chat length", unit: "tokens", min: 1024, max: 32768,
//                 step: 1024, value: 32768, fmt: (v) => v.toLocaleString("en-US") }],
//     predict: { at: 5, question: "Does the key of France change?", options: ["Yes", "No"],
//                answer: 1, explain: "No: a token only looks at itself and earlier tokens." },
//     draw(s, f) { f.show("k-france", f.ramp(s.t, 1, 1.5)); f.text("count", String(s.tokens)); },
//   });
//
// draw(s, f) gets s = { t, <slider names>, answered } and the helpers below. It must depend only
// on s. Steps: a chip plays from the previous step to its own `at`, then pauses; Play also pauses
// at each step. Each reader-triggered step settles within 150 ms. There is no autoplay.
// prefers-reduced-motion: steps change at once; the figure rests at its last step (or before the prediction).
// Linked terms: elements with data-term="key" light together when the reader hovers or focuses
// any of them (prose words and figure parts).
// Checks: window.__figs lists { id, duration, steps, predict, seek(t), set(name, v), answer(i) }.
// figure@2: predict.hints = [h1, h2] (shown after the 1st and 2nd wrong choice), an optional "why", "Show the answer",
// and data-after-answer="<figure id>" on any element that must stay hidden until the answer.
// figure@3: predict.wrong = one short string per option (empty or null at the answer's index), listed under explain when the
// question ends. Check({ id, mount, question, options, answer, hints, explain, wrong, why }) asks the same question with no figure:
// mount is an element or a selector; with no mount it renders right after the current script tag. why is the prompt of the reason field.
// figure@4 (calm reading look): the same API and the same saved answers as figure@3, with two changes. A figure never moves
// on its own: it rests at t = 0 until the reader presses Play or a step (no autoplay). A drawing never shows its text
// under 14 px: draw at the text width (viewBox about 680 wide, labels 15 to 17 units, so 1 unit is about 1 px); on a
// narrow screen the drawing shrinks only while its smallest text stays at 14 px, then it scrolls sideways in place.

(function () {
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);
  const figs = [];
  window.__figs = figs;

  function helpers(root) {
    const cache = new Map();
    const el = (id) => {
      if (!cache.has(id)) cache.set(id, root.querySelector(`[data-id="${id}"]`) || document.getElementById(id));
      return cache.get(id);
    };
    return {
      el,
      clamp,
      ease,
      // 0 before a, 1 after b, eased in between
      ramp: (t, a, b) => ease(clamp((t - a) / Math.max(b - a, 1e-6))),
      lerp: (a, b, p) => a + (b - a) * p,
      show(id, p = 1) { const e = el(id); if (e) { e.style.opacity = p; e.style.visibility = p > 0.001 ? "visible" : "hidden"; } },
      text(id, s) { const e = el(id); if (e && e.textContent !== s) e.textContent = s; },
      attr(id, k, v) { const e = el(id); if (e) e.setAttribute(k, v); },
      move(id, x, y, scale = 1) { const e = el(id); if (e) e.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`); },
      cls(id, name, on) { const e = el(id); if (e) e.classList.toggle(name, !!on); },
    };
  }

  // figure@4: each drawing of a figure goes in a .fig-canvas that scrolls sideways, and gets a min-width that keeps its
  // smallest text at 14 px or more, even when its author used smaller viewBox units.
  const MIN_TEXT = 14;
  // Wrapping happens once; measuring happens at each call, so text that Fig.create draws later is counted too.
  function fitDrawings(root) {
    for (const svg of [...root.querySelectorAll("svg")]) {
      let box = svg.parentNode;
      if (box === root) {
        box = document.createElement("div");
        box.className = "fig-canvas";
        root.insertBefore(box, svg);
        box.appendChild(svg);
      } else if (!(box.classList && box.classList.contains("fig-canvas") && box.parentNode === root)) continue; // nested or in other markup
      const width = svg.viewBox && svg.viewBox.baseVal ? svg.viewBox.baseVal.width : 0;
      const matrix = svg.getScreenCTM?.();
      const scale = matrix ? Math.hypot(matrix.c, matrix.d) : 1;
      const sizes = [...svg.querySelectorAll("text")].map((t) => {
        const transform = t.getScreenCTM?.();
        const localScale = transform && scale ? Math.hypot(transform.c, transform.d) / scale : 1;
        return parseFloat(getComputedStyle(t).fontSize) * localScale;
      }).filter((v) => v > 0);
      if (!width || !sizes.length) continue;
      const smallest = Math.min(...sizes);
      svg.style.minWidth = `${Math.ceil((width * MIN_TEXT) / smallest)}px`;
    }
  }
  // A figure drawn without Fig.create (a static SVG) gets the same rule once the page is parsed.
  const fitAll = () => document.querySelectorAll(".fig").forEach((f) => fitDrawings(f));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fitAll);
  else fitAll();

  const hash = (text) => { let h = 2166136261; for (let k = 0; k < text.length; k++) { h ^= text.charCodeAt(k); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

  // One multiple-choice question: the panel, the hint ladder, "Show the answer" and the saved answer.
  // A figure's prediction and Check both use it. s.answered is the state it shares with its owner. onEnd runs when the
  // reader ends the question, not when a saved answer comes back.
  function multipleChoice(id, root, pred, s, { label = "Predict before you see it", focusFirst = () => false, onEnd = () => {} } = {}) {
    // figure@2: two hints before the answer, an optional reason and "Show the answer". Elements marked
    // data-after-answer="<figure id>" stay hidden until the prediction is resolved, so a caption cannot leak the answer.
    let panel = null, wrong = [], why = null, hintBox = null;
    const hints = (pred && Array.isArray(pred.hints)) ? pred.hints.slice(0, 2) : [];
    const storeKey = `fig2:${location.pathname}:${id}`; // figure@3 saves the same record as figure@2.
    const marked = () => document.querySelectorAll(`[data-after-answer="${id}"]`);
    const reveal = () => {
      root.classList.add("answered");
      marked().forEach((el) => el.removeAttribute("hidden"));
    };
    marked().forEach((el) => el.setAttribute("hidden", ""));
    // A Check can run before the rest of the page is parsed: apply the same rule to what comes after it.
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => marked().forEach((el) => el.toggleAttribute("hidden", !s.answered)));
    function showQuestion() {
      const first = panel.querySelector(".fig-option");
      if (first) first.focus({ preventScroll: true });
      // On a phone the question opens below the fold.
      panel.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    }
    function askPrediction(takeFocus = focusFirst()) {
      if (!pred || s.answered) return;
      if (!panel) {
        panel = document.createElement("div");
        panel.className = "fig-predict"; panel.setAttribute("role", "group");
        panel.setAttribute("aria-label", label);
        const q = document.createElement("p");
        q.className = "fig-predict-q"; q.textContent = pred.question;
        const opts = document.createElement("div");
        opts.className = "fig-predict-options";
        pred.options.forEach((o, i) => {
          const b = document.createElement("button");
          b.type = "button"; b.className = "fig-option"; b.textContent = o;
          b.addEventListener("click", () => choose(i));
          opts.appendChild(b);
        });
        why = document.createElement("input");
        why.className = "fig-why"; why.type = "text"; why.maxLength = 300;
        why.placeholder = pred.why || "Why? One sentence (optional)"; why.setAttribute("aria-label", "Why do you think so (optional)");
        hintBox = document.createElement("p");
        hintBox.className = "fig-hint"; hintBox.setAttribute("aria-live", "polite"); hintBox.hidden = true;
        const show = document.createElement("button");
        show.type = "button"; show.className = "fig-skip"; show.textContent = "Show the answer";
        show.addEventListener("click", () => finish(-1));
        panel.append(q, opts, why, hintBox, show);
        root.insertBefore(panel, root.querySelector("figcaption"));
      }
      if (takeFocus) showQuestion();
    }
    function choose(i) {
      if (!pred || s.answered) return;
      if (!panel) askPrediction(false);
      if (i === pred.answer) { finish(i); return; }
      wrong.push(i);
      const b = panel.querySelectorAll(".fig-option")[i];
      if (b) { b.disabled = true; b.classList.add("wrong"); }
      // A hint after each wrong choice while hints remain; then the answer.
      if (wrong.length <= hints.length) {
        hintBox.hidden = false;
        hintBox.textContent = `Hint ${wrong.length}: ${hints[wrong.length - 1]}`;
        const next = [...panel.querySelectorAll(".fig-option")].find((x) => !x.disabled);
        if (next) next.focus({ preventScroll: true });
        return;
      }
      finish(i);
    }
    // figure@3: under explain, each wrong option and the confusion it reveals. It is built only when the question has ended, so it cannot leak.
    function confusions() {
      if (!Array.isArray(pred.wrong)) return;
      if (pred.wrong.length !== pred.options.length) { console.warn(`${id}: wrong needs one entry per option, so the list is not shown`); return; }
      const list = document.createElement("ul");
      list.className = "fig-wrong";
      pred.options.forEach((o, j) => {
        if (j === pred.answer || !pred.wrong[j]) return;
        const name = document.createElement("span");
        name.className = "fig-wrong-option"; name.textContent = `${o}: `;
        const item = document.createElement("li");
        item.append(name, String(pred.wrong[j]));
        list.appendChild(item);
      });
      if (list.children.length) panel.appendChild(list);
    }
    function finish(i) {
      if (!pred || s.answered) return;
      if (!panel) askPrediction(false);
      s.answered = true;
      const correct = i === pred.answer;
      panel.querySelectorAll(".fig-option").forEach((b, j) => {
        b.disabled = true;
        b.classList.toggle("right", j === pred.answer);
        b.classList.toggle("wrong", wrong.includes(j) || (j === i && !correct));
      });
      panel.querySelector(".fig-skip")?.remove();
      why.disabled = true;
      const r = document.createElement("p");
      r.className = "fig-predict-r";
      r.textContent = (i < 0 ? "" : correct ? (wrong.length ? `Right, after ${wrong.length} hint${wrong.length > 1 ? "s" : ""}. ` : "Right. ") : "Not quite. ") + (pred.explain || "");
      panel.appendChild(r);
      confusions();
      reveal();
      const chosen = [...wrong, ...(i >= 0 && !wrong.includes(i) ? [i] : []), ...(i < 0 ? [-1] : [])];
      const record = { figure: id, questionHash: hash(pred.question), chosen, correct, ...(why.value.trim() ? { why: why.value.trim().slice(0, 500) } : {}) };
      try { localStorage.setItem(storeKey, JSON.stringify(record)); } catch (e) { /* storage may be blocked */ }
      onEnd();
    }
    // An answer given earlier in this browser is shown again, never sent again.
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey) || "null");
      if (pred && saved && saved.questionHash === hash(pred.question)) {
        askPrediction(false); s.answered = true;
        const last = saved.chosen[saved.chosen.length - 1];
        panel.querySelectorAll(".fig-option").forEach((b, j) => { b.disabled = true; b.classList.toggle("right", j === pred.answer); b.classList.toggle("wrong", saved.chosen.includes(j) && j !== pred.answer); });
        panel.querySelector(".fig-skip")?.remove(); why.value = saved.why || ""; why.disabled = true;
        const r = document.createElement("p"); r.className = "fig-predict-r";
        r.textContent = (last === pred.answer ? "Right. " : last < 0 ? "" : "Not quite. ") + (pred.explain || ""); panel.appendChild(r);
        confusions();
        reveal();
      }
    } catch (e) { /* a damaged record only means asking again */ }
    return { ask: askPrediction, choose };
  }

  function create(id, cfg) {
    const root = document.getElementById(id);
    if (!root) throw new Error(`Fig.create: no element #${id}`);
    const dur = cfg.duration || 0;
    const steps = (cfg.steps || []).slice().sort((a, b) => a.at - b.at);
    const pred = cfg.predict || null;
    const f = helpers(root);
    const s = { t: 0, answered: false };
    for (const sl of cfg.sliders || []) s[sl.name] = sl.value;

    const bar = document.createElement("div");
    bar.className = "fig-bar";
    root.insertBefore(bar, root.querySelector("figcaption"));

    let playing = false, target = dur, fromTime = 0, last = 0, raf = 0, played = false;
    let play, scrub, chips = [];
    const draw = () => {
      cfg.draw(s, f);
      fitDrawings(root);
      if (scrub) { scrub.value = s.t; scrub.setAttribute("aria-valuetext", `${s.t.toFixed(1)} s`); }
      chips.forEach((c, i) => {
        const prev = i ? steps[i - 1].at : 0;
        c.classList.toggle("done", s.t >= steps[i].at - 1e-3);
        c.classList.toggle("now", s.t > prev + 1e-3 && s.t <= steps[i].at + 1e-3);
      });
      if (play) {
        play.textContent = playing ? "Pause" : s.t >= dur - 1e-3 ? "Replay" : "Play";
        play.setAttribute("aria-pressed", playing ? "true" : "false");
      }
    };
    const limit = () => (pred && !s.answered ? Math.min(dur, pred.at) : dur);
    const stopAt = (from) => {
      const next = steps.find((st) => st.at > from + 1e-3);
      return Math.min(next ? next.at : dur, limit());
    };
    const tick = (now) => {
      const progress = reduce ? 1 : clamp((now - last) / 150);
      s.t = fromTime + (target - fromTime) * ease(progress);
      if (s.t >= target - 1e-4) { s.t = target; playing = false; }
      if (pred && !s.answered && s.t >= pred.at - 1e-4) { playing = false; q.ask(); }
      draw();
      if (playing) raf = requestAnimationFrame(tick);
    };
    const start = (to) => {
      if (!dur) return;
      if (s.t >= dur - 1e-3) s.t = 0;
      target = Math.min(to ?? stopAt(s.t), limit());
      if (target <= s.t + 1e-4) { draw(); if (pred && !s.answered && s.t >= pred.at - 1e-4) q.ask(); return; }
      playing = true; played = true; fromTime = s.t; last = performance.now();
      cancelAnimationFrame(raf);
      if (reduce) tick(last); else raf = requestAnimationFrame(tick);
    };
    const pause = () => { playing = false; cancelAnimationFrame(raf); draw(); };
    const seek = (t) => {
      pause(); s.t = clamp(t, 0, limit()); draw();
      // The scrubber stops at the prediction, so the question must open there too.
      if (pred && !s.answered && s.t >= pred.at - 1e-4) q.ask(false);
    };

    if (dur) {
      play = document.createElement("button");
      play.type = "button"; play.className = "fig-play";
      play.addEventListener("click", () => (playing ? pause() : start()));
      bar.appendChild(play);
      scrub = document.createElement("input");
      scrub.type = "range"; scrub.min = 0; scrub.max = dur; scrub.step = 0.01; scrub.value = 0;
      scrub.className = "fig-scrub"; scrub.setAttribute("aria-label", "Time in the figure");
      scrub.id = `${id}-time`;
      scrub.addEventListener("input", () => { played = true; seek(parseFloat(scrub.value)); });
      // Focus moves to the question only when the drag ends, so the drag is not cut short.
      scrub.addEventListener("change", () => { if (pred && !s.answered && s.t >= pred.at - 1e-4) q.ask(true); });
      bar.appendChild(scrub);
      if (steps.length) {
        const row = document.createElement("div");
        row.className = "fig-steps";
        steps.forEach((st, i) => {
          const c = document.createElement("button");
          c.type = "button"; c.className = "fig-chip"; c.textContent = st.label;
          c.addEventListener("click", () => {
            played = true;
            const from = i ? steps[i - 1].at : 0;
            if (pred && !s.answered && st.at > pred.at) { seek(Math.min(from, pred.at)); start(pred.at); return; }
            seek(from); start(st.at);
          });
          row.appendChild(c); chips.push(c);
        });
        root.insertBefore(row, bar.nextSibling);
      }
    }

    for (const sl of cfg.sliders || []) {
      const wrap = document.createElement("label");
      wrap.className = "fig-slider";
      const name = document.createElement("span");
      name.className = "fig-slider-name"; name.textContent = sl.label || sl.name;
      const input = document.createElement("input");
      input.type = "range"; input.min = sl.min; input.max = sl.max; input.step = sl.step || 1; input.value = sl.value;
      input.id = `${id}-${sl.name}`;
      const out = document.createElement("output");
      out.className = "fig-slider-value";
      const fmt = sl.fmt || ((v) => String(v));
      const sync = () => { out.textContent = `${fmt(s[sl.name])}${sl.unit ? ` ${sl.unit}` : ""}`; };
      input.addEventListener("input", () => { s[sl.name] = parseFloat(input.value); sync(); played = true; draw(); });
      sync();
      wrap.append(name, input, out);
      bar.appendChild(wrap);
      sl._input = input; sl._sync = sync;
    }

    const q = multipleChoice(id, root, pred, s, { focusFirst: () => played, onEnd: () => start() });

    // Rest state: t = 0 (the setup). Reduced motion: the last step before the prediction.
    if (reduce && dur) s.t = limit() === dur ? (steps.length ? steps[steps.length - 1].at : dur) : limit();
    draw();
    // With reduced motion the figure already rests at the prediction: show the question there.
    if (reduce && pred && dur && !s.answered && s.t >= pred.at - 1e-4) q.ask(false);
    // figure@4: no autoplay. A figure the reader started pauses when it leaves the screen.
    if (dur && "IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => {
        for (const e of es) if (!e.isIntersecting && playing) pause();
      }, { threshold: 0.6 });
      io.observe(root);
    }

    const api = {
      id, duration: dur, steps, predict: pred,
      seek: (t) => seek(t),
      set: (name, v) => { const sl = (cfg.sliders || []).find((x) => x.name === name); s[name] = v; if (sl) { sl._input.value = v; sl._sync(); } draw(); },
      answer: (i) => q.choose(i),
      redraw: draw,
    };
    figs.push(api);
    return api;
  }

  // figure@3: a multiple-choice question with no figure, so no canvas and no SVG. Same panel and saved answer as a prediction.
  const lastAfterScript = new WeakMap(); // a script tag -> its last Check, so that two Checks in one script keep their order
  function check(cfg) {
    const { id, mount, question, options, answer } = cfg || {};
    if (!id || String(id).length > 80) throw new Error("Check: id must have 1 to 80 characters");
    if (figs.some((f) => f.id === id)) throw new Error(`Check: the id "${id}" is already used on this page`);
    if (!question) throw new Error(`Check ${id}: give a question`);
    if (!Array.isArray(options) || options.length < 2 || options.length > 8) throw new Error(`Check ${id}: give 2 to 8 options`);
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) throw new Error(`Check ${id}: answer must be an index of options`);
    const root = document.createElement("div");
    root.className = "fig fig-check";
    if (!document.getElementById(id)) root.id = id;
    if (mount != null) {
      const host = typeof mount === "string" ? document.querySelector(mount) : mount;
      if (!host) throw new Error(`Check ${id}: no element ${mount}`);
      host.appendChild(root);
    } else {
      const script = document.currentScript;
      if (!script || script.closest("head")) throw new Error(`Check ${id}: give a mount, because no script tag in the body is running`);
      (lastAfterScript.get(script) || script).after(root);
      lastAfterScript.set(script, root);
    }
    const q = multipleChoice(id, root, cfg, { answered: false }, { label: "Multiple-choice question" });
    q.ask();
    const api = { id, duration: 0, steps: [], predict: cfg, seek() {}, set() {}, answer: (i) => q.choose(i), redraw() {} };
    figs.push(api);
    return api;
  }

  // Linked terms: hover or focus any [data-term] lights every element with the same term.
  function linkTerms() {
    const on = (k, v) => document.querySelectorAll(`[data-term="${k}"]`).forEach((e) => e.classList.toggle("lit", v));
    document.querySelectorAll("[data-term]").forEach((e) => {
      const k = e.getAttribute("data-term");
      if (e.matches(".term") && !e.hasAttribute("tabindex")) e.setAttribute("tabindex", "0");
      e.addEventListener("mouseenter", () => on(k, true));
      e.addEventListener("mouseleave", () => on(k, false));
      e.addEventListener("focus", () => on(k, true));
      e.addEventListener("blur", () => on(k, false));
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", linkTerms);
  else linkTerms();

  window.Fig = { create };
  window.Check = check;
})();
