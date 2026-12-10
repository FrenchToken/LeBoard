// figure@4 reading components. No dependency, request, or author-coloured syntax.
(function () {
  if (!window.Fig) return;
  const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const labels = { python: "Python", json: "JSON", typescript: "TypeScript", shell: "Shell", diff: "Diff", text: "Text" };
  const scanners = {
    python: /(?<string>'''[\s\S]*?(?:'''|$)|"""[\s\S]*?(?:"""|$)|'(?:\\[^]|[^'\\\n])*'?|"(?:\\[^]|[^"\\\n])*"?)|(?<comment>#[^\n]*)|(?<keyword>\b(?:False|None|True|and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b)/y,
    json: /(?<string>"(?:\\[^]|[^"\\\n])*"?)|(?<keyword>\b(?:true|false|null)\b)/y,
    typescript: /(?<string>`(?:\\[^]|[^`\\])*`?|'(?:\\[^]|[^'\\\n])*'?|"(?:\\[^]|[^"\\\n])*"?)|(?<comment>\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<keyword>\b(?:as|async|await|boolean|break|case|catch|class|const|continue|debugger|declare|default|delete|do|else|enum|export|extends|false|finally|for|from|function|if|implements|import|in|instanceof|interface|let|namespace|never|new|null|number|of|private|protected|public|readonly|return|static|string|super|switch|this|throw|true|try|type|typeof|undefined|unknown|var|void|while|yield)\b)/y,
    shell: /(?<string>'[^']*'?|"(?:\\[^]|[^"\\])*"?)|(?<comment>#[^\n]*)|(?<keyword>\b(?:case|do|done|elif|else|esac|export|fi|for|function|if|in|local|then|until|while)\b)/y,
  };
  const span = (text, kind) => text.split("\n").map((line) => line ? `<span class="tok-${kind}">${esc(line)}</span>` : "").join("\n");

  /** Return escaped HTML. Tokens close at each newline so lines can be laid out separately. */
  function highlight(code, language = "text") {
    const text = String(code).replace(/\r\n?/g, "\n");
    if (language === "diff") return text.split("\n").map((line) => {
      const kind = /^(?:\+\+\+|---|@@)/.test(line) ? "comment" : line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : null;
      return kind ? span(line, kind) : esc(line);
    }).join("\n");
    const scan = Object.hasOwn(scanners, language) ? scanners[language] : null;
    if (!scan) return esc(text);
    let out = "", at = 0;
    while (at < text.length) {
      scan.lastIndex = at;
      const match = scan.exec(text);
      if (!match) { out += esc(text[at++]); continue; }
      const kind = Object.keys(match.groups).find((key) => match.groups[key] !== undefined);
      out += span(match[0], kind);
      at = scan.lastIndex;
    }
    return out;
  }

  /** A pure verdict: missing data never implies a pass. Names are exact tool identifiers. */
  function rankVerdict(items, { pass = null, forbid = [] } = {}) {
    const leaks = items.flatMap((item, i) => forbid.includes(item.name) ? [`${item.name} must not appear; it is ranked ${i + 1}`] : []);
    if (leaks.length) return { status: "fail", text: leaks.join(". ") + "." };
    const limit = pass === null ? null : /^(0|[1-9]\d*)$/.test(String(pass)) ? Number(pass) : NaN;
    if ((limit !== null && (!Number.isSafeInteger(limit) || limit > 100)) || (limit === null && !forbid.length)) {
      return { status: "warn", text: "Set a valid rank rule or name the items that must not appear." };
    }
    const causes = [], expected = items.map((item, i) => item.expected ? i + 1 : 0).filter(Boolean);
    if (limit > 0 && expected.length > 1) return { status: "warn", text: "Mark one expected item for this rank rule." };
    if (limit === 0 && items.length) causes.push(`expected an empty list; received ${items.length} ${items.length === 1 ? "result" : "results"}`);
    if (limit > 0 && !expected.length) causes.push(`the expected item is missing from the top ${limit}`);
    if (limit > 0 && expected.length && expected[0] > limit) causes.push(`the expected item is ranked ${expected[0]}; it must be in the top ${limit}`);
    if (causes.length) return { status: "fail", text: causes.join(". ") + "." };
    const passed = [];
    if (limit === 0) passed.push("the result list is empty");
    else if (limit > 0) passed.push(limit === 1 ? "the expected item is ranked 1st" : `the expected item is in the top ${limit} (rank ${expected[0]})`);
    if (forbid.length) passed.push("the blocked items do not appear");
    return { status: "pass", text: passed.join("; ") + "." };
  }

  const coded = new WeakMap(), rankedLists = new WeakMap();
  function code(pre) {
    if (coded.has(pre)) return coded.get(pre);
    const lines = [{ text: "", notes: [] }];
    const walk = (node) => {
      if (node.nodeType === 3) {
        const parts = node.textContent.replace(/\r\n?/g, "\n").split("\n");
        parts.forEach((part, i) => { if (i) lines.push({ text: "", notes: [] }); lines[lines.length - 1].text += part; });
      } else if (node.nodeType === 1 && node.matches(".note")) {
        lines[lines.length - 1].notes.push(node.cloneNode(true));
        lines[lines.length - 1].text = lines[lines.length - 1].text.trimEnd();
      } else for (const child of node.childNodes) walk(child);
    };
    for (const child of pre.childNodes) walk(child);
    const language = Object.hasOwn(labels, pre.dataset.lang) ? pre.dataset.lang : "text";
    const highlighted = highlight(lines.map((line) => line.text).join("\n"), language).split("\n");
    const block = document.createElement("div"); block.className = "code-block";
    const label = document.createElement("span"); label.className = "code-lang"; label.textContent = labels[language];
    pre.before(block); block.append(label, pre); pre.replaceChildren();
    if (!pre.hasAttribute("tabindex")) pre.tabIndex = 0;
    if (!pre.hasAttribute("aria-label")) pre.setAttribute("aria-label", `${labels[language]} code`);
    const texts = [];
    for (const [i, line] of lines.entries()) {
      if (i) {
        const newline = document.createElement("span"); newline.className = "code-break"; newline.textContent = "\n"; newline.setAttribute("aria-hidden", "true"); pre.append(newline);
      }
      const row = document.createElement("span"); row.className = "code-line";
      const text = document.createElement("span"); text.className = "code-text"; text.innerHTML = highlighted[i];
      const notes = document.createElement("span"); notes.className = "code-note"; notes.append(...line.notes);
      row.append(text, notes); pre.append(row); texts.push(text);
    }
    block.classList.toggle("has-notes", lines.some((line) => line.notes.length));
    const fit = () => {
      const width = Math.ceil(Math.max(0, ...texts.map((text) => text.getBoundingClientRect().width)));
      block.style.setProperty("--code-width", `${width}px`);
      block.classList.toggle("notes-under", pre.clientWidth < width + 184);
    };
    fit();
    // Ignore height changes caused by moving a note below its line.
    if (window.ResizeObserver) {
      let width = -1;
      const observer = new ResizeObserver((entries) => {
        const next = entries[0].contentRect.width;
        if (next !== width) { width = next; fit(); }
      });
      observer.observe(pre);
    }
    if (document.fonts) document.fonts.ready.then(fit);
    coded.set(pre, block);
    return block;
  }

  function ranked(list) {
    if (rankedLists.has(list)) return rankedLists.get(list);
    const rows = [...list.children].filter((row) => row.tagName === "LI");
    const items = rows.map((row) => {
      const name = (row.querySelector("summary") || row.querySelector("code") || row).cloneNode(true);
      name.querySelectorAll(".note, .rank-expected").forEach((note) => note.remove());
      return { name: row.dataset.tool || name.textContent.trim(), expected: row.hasAttribute("data-expected") };
    });
    const pass = list.hasAttribute("data-pass") ? list.dataset.pass : null;
    const forbid = (list.dataset.forbid || "").split(",").map((name) => name.trim()).filter(Boolean);
    const verdict = rankVerdict(items, { pass, forbid });
    for (const row of rows) {
      // Evidence is a native disclosure; every result begins closed.
      row.querySelectorAll("details").forEach((details) => { details.open = false; });
      if (row.hasAttribute("data-expected")) {
        const mark = document.createElement("span"); mark.className = "rank-expected"; mark.textContent = "expected";
        (row.querySelector("summary") || row.querySelector("code")?.parentElement || row).append(mark);
      }
    }
    const limit = Number(pass);
    if (pass !== null && /^(0|[1-9]\d*)$/.test(pass) && limit <= 100) {
      const rule = document.createElement("span"); rule.className = "rank-rule";
      rule.textContent = limit === 0 ? "Expected: empty list" : limit === 1 ? "Must be 1st" : `Must be in the top ${limit}`;
      if (limit === 0) list.before(rule);
      else {
        while (list.children.length < limit) {
          const placeholder = document.createElement("li"); placeholder.className = "rank-placeholder"; placeholder.textContent = "No result";
          list.append(placeholder);
        }
        list.children[limit - 1].append(rule);
      }
    }
    if (!rows.length && !(limit > 0)) {
      const empty = document.createElement("p"); empty.className = "rank-empty"; empty.textContent = "No results"; list.before(empty);
    }
    let tail = list;
    if (forbid.length) {
      const blocked = document.createElement("p"); blocked.className = "rank-forbid"; blocked.append("Must not appear: ");
      forbid.forEach((name, i) => { if (i) blocked.append(", "); const tool = document.createElement("code"); tool.textContent = name; blocked.append(tool); });
      tail.after(blocked); tail = blocked;
    }
    const result = document.createElement("p"); result.className = "rank-verdict"; result.dataset.verdict = verdict.status;
    const label = document.createElement("strong"); label.className = verdict.status;
    label.textContent = verdict.status === "pass" ? "Pass: " : verdict.status === "fail" ? "Fail: " : "Check: ";
    result.append(label, verdict.text); tail.after(result);
    rankedLists.set(list, verdict);
    return verdict;
  }

  Object.assign(window.Fig, { highlight, code, ranked, rankVerdict });
  const init = () => {
    document.querySelectorAll("pre.code").forEach(code);
    document.querySelectorAll("ol.ranked").forEach(ranked);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
