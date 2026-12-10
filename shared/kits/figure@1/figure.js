// Figures for a written explainer page (output `page` of the video skill).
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
// at each step. Autoplay: the first time the figure is 60 % on screen it plays to its first step.
// prefers-reduced-motion: no autoplay; the figure rests at its last step (or before the prediction).
// Linked terms: elements with data-term="key" light together when the reader hovers or focuses
// any of them (prose words and figure parts).
// Checks: window.__figs lists { id, duration, steps, predict, seek(t), set(name, v), answer(i) }.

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

    let playing = false, target = dur, last = 0, raf = 0, played = false;
    let play, scrub, chips = [];
    const draw = () => {
      cfg.draw(s, f);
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
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      s.t = Math.min(target, s.t + dt);
      if (s.t >= target - 1e-4) { s.t = target; playing = false; }
      if (pred && !s.answered && s.t >= pred.at - 1e-4) { playing = false; askPrediction(); }
      draw();
      if (playing) raf = requestAnimationFrame(tick);
    };
    const start = (to) => {
      if (!dur) return;
      if (s.t >= dur - 1e-3) s.t = 0;
      target = Math.min(to ?? stopAt(s.t), limit());
      if (target <= s.t + 1e-4) { draw(); if (pred && !s.answered && s.t >= pred.at - 1e-4) askPrediction(); return; }
      playing = true; played = true; last = performance.now();
      cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
    };
    const pause = () => { playing = false; cancelAnimationFrame(raf); draw(); };
    const seek = (t) => { pause(); s.t = clamp(t, 0, limit()); draw(); };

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

    let panel = null;
    function askPrediction() {
      if (!pred || s.answered || panel) return;
      panel = document.createElement("div");
      panel.className = "fig-predict"; panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", "Predict before you see it");
      const q = document.createElement("p");
      q.className = "fig-predict-q"; q.textContent = pred.question;
      const opts = document.createElement("div");
      opts.className = "fig-predict-options";
      pred.options.forEach((o, i) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "fig-option"; b.textContent = o;
        b.addEventListener("click", () => answer(i));
        opts.appendChild(b);
      });
      const skip = document.createElement("button");
      skip.type = "button"; skip.className = "fig-skip"; skip.textContent = "Show me without guessing";
      skip.addEventListener("click", () => answer(-1));
      panel.append(q, opts, skip);
      root.insertBefore(panel, root.querySelector("figcaption"));
      const first = opts.querySelector("button");
      if (first && played) first.focus({ preventScroll: true });
    }
    function answer(i) {
      if (!pred || s.answered) return;
      if (!panel) askPrediction();
      s.answered = true;
      panel.querySelectorAll(".fig-option").forEach((b, j) => {
        b.disabled = true;
        b.classList.toggle("right", j === pred.answer);
        b.classList.toggle("wrong", j === i && i !== pred.answer);
      });
      panel.querySelector(".fig-skip").remove();
      const r = document.createElement("p");
      r.className = "fig-predict-r";
      r.textContent = (i < 0 ? "" : i === pred.answer ? "Right. " : "Not quite. ") + (pred.explain || "");
      panel.appendChild(r);
      try { localStorage.setItem(`fig:${location.pathname}:${id}`, String(i)); } catch (e) { /* storage may be blocked */ }
      start();
    }

    // Rest state: t = 0 (the setup). Reduced motion: the last step before the prediction.
    if (reduce && dur) s.t = limit() === dur ? (steps.length ? steps[steps.length - 1].at : dur) : limit();
    draw();
    if (!reduce && dur && "IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => {
        for (const e of es) {
          if (e.isIntersecting && !played) start();
          else if (!e.isIntersecting && playing) pause();
        }
      }, { threshold: 0.6 });
      io.observe(root);
    }

    const api = {
      id, duration: dur, steps, predict: pred,
      seek: (t) => seek(t),
      set: (name, v) => { const sl = (cfg.sliders || []).find((x) => x.name === name); s[name] = v; if (sl) { sl._input.value = v; sl._sync(); } draw(); },
      answer: (i) => answer(i),
      redraw: draw,
    };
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
})();
