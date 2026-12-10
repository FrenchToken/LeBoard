#!/usr/bin/env node
// Turn the formulas of a built page into MathML: Chromium renders MathML with no library, so the published page
// holds <math> elements and no script or font for them. The page source writes each formula once in TeX,
// converted here at build time by KaTeX (MathML output only):
//   <span class="tex">TeX</span>   inline   ·   <div class="tex-d">TeX</div>   on its own line (display="block").
// \htmlClass{k}{...} gives a factor the role colour of its object (the page's CSS colours .k, .v, .q, .c).
// KaTeX is found in this order: $KATEX_DIR, then `katex` resolved from the repository root.
// Usage: node typeset.mjs PAGE.html   (rewrites the file in place)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
let katex;
try {
  katex = process.env.KATEX_DIR
    ? createRequire(path.join(process.env.KATEX_DIR, "package.json"))(path.join(process.env.KATEX_DIR, "dist/katex.js"))
    : createRequire(path.join(root, "package.json"))("katex");
} catch {
  console.error("typeset: KaTeX not found. Run `npm install` in the repository root, or set KATEX_DIR to a katex package folder.");
  process.exit(1);
}
const file = process.argv[2];
let s = fs.readFileSync(file, "utf8");
const unesc = (t) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const ROLE = { k: "#000001", v: "#000002", q: "#000003", c: "#000004" };
const mml = (tex, display) => katex.renderToString(unesc(tex).trim().replace(/\\htmlClass\{([kvqc])\}/g, (_, r) => `\\textcolor{${ROLE[r]}}`),
  { displayMode: display, output: "mathml", throwOnError: true, strict: "ignore" })
  .replace(/mathcolor="#00000([1-4])"/g, (_, d) => `class="${"kvqc"[d - 1]}"`)
  // KaTeX wraps \underset in <mi><munder><mo>…: unwrap it, or Chromium sets it on one line.
  .replace(/<mi>(<munder>[\s\S]*?<\/munder>)<\/mi>/g, "$1").replace(/<mo>(<mn>[^<]*<\/mn>)<\/mo>/g, "$1")
  .replace(/^(?:<span class="katex(?:-display)?">)+/, "").replace(/(?:<\/span>)+$/, "")
  .replace(/<annotation encoding="application\/x-tex">[\s\S]*?<\/annotation>/, "").replace(/<semantics>|<\/semantics>/g, "");
// Spacing: Chromium's operator dictionary gives × and = only about 3/18 em on each side, and the products read
// as one string (« 2×32×128 »). Give every infix operator TeX's spacing explicitly: binary 4/18 em, relation 5/18 em.
// An operator is infix when an operand closes just before it; a leading sign (−3, ±9.1) keeps no space.
const BIN = "×÷+−⋅·±", REL = "=≈≤≥<>";
const spaced = (m) => m.replace(/(<\/(?:mn|mi|mtext|msup|msub|msubsup|mrow|msqrt|mroot|mfrac|munder|mover|mstyle)>|<mo[^>]*>[)\]⋯]<\/mo>)<mo>([^<])<\/mo>/g,
  (all, before, op) => BIN.includes(op) ? `${before}<mo lspace="0.2222em" rspace="0.2222em">${op}</mo>` : REL.includes(op) ? `${before}<mo lspace="0.2778em" rspace="0.2778em">${op}</mo>` : all);
// A relation that opens a formula (« = 147,456 » after words) keeps the space on its right.
const mmlS = (tex, display) => spaced(mml(tex, display)).replace(/(<math[^>]*>(?:<mrow>)?)<mo>([=≈≤≥])<\/mo>/, '$1<mo lspace="0em" rspace="0.2778em">$2</mo>');
let n = 0;
s = s.replace(/<div class="tex-d">([\s\S]*?)<\/div>/g, (_, tex) => { n++; return `<div class="tex-d" data-typeset>${mmlS(tex, true)}</div>`; });
s = s.replace(/<span class="tex">([\s\S]*?)<\/span>/g, (_, tex) => { n++; return `<span class="tex" data-typeset>${mmlS(tex, false)}</span>`; });
// A formula inside a double-quoted JavaScript string (a figure's step text): <span class='tex'>…</span>, backslashes
// doubled; its MathML is written with single quotes so that the string stays valid.
s = s.replace(/<span class='tex'>([\s\S]*?)<\/span>/g, (_, tex) => { n++; return `<span class='tex' data-typeset>${mmlS(tex.replace(/\\\\/g, "\\"), false).replace(/ xmlns="[^"]*"/, "").replace(/"/g, "'")}</span>`; });
// Math size: 20 px at least, so that a superscript (one level down, 0.71) stays at 14 px or more.
const css = `math{font-size:max(1.12em,20px)}.tex-d{display:block;max-width:100%;overflow-x:auto;overflow-y:hidden;margin:14px 0;padding:4px 0}` +
  `.tex-d math{font-size:max(1.2em,21px)}` +
  // On a phone a long inline formula scrolls inside its own box instead of widening the page.
  `@media (max-width:520px){span.tex{display:inline-block;max-width:100%;overflow-x:auto;overflow-y:hidden;vertical-align:middle;padding:2px 0}}`;
// A converted formula carries data-typeset, so a second run (or an older copy of this script) leaves it alone.
if (n && !s.includes("/* formulas: MathML")) s = s.replace("</head>", `<style>/* formulas: MathML, page rule 22 */\n${css}</style>\n</head>`);
fs.writeFileSync(file, s);
console.log(`typeset ${n} formulas as MathML in ${file}`);
