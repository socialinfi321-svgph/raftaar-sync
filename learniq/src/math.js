/*
 * Formulas: saved as LaTeX inside single dollar signs, e.g. "Answer is $\frac{3\pi}{2}$ m".
 * Text outside $…$ is ordinary text. Any app shows it like the book with KaTeX (see README).
 *
 *   fixMath(s)    — code-only cleanup: $$…$$, \(…\), \[…\] → $…$, and bare LaTeX such as "\frac{3\pi}{2}"
 *                   (no $ around it) gets its $ signs. Text with an odd number of $ is left as it is.
 *   splitMath(s)  — [{ math: false, text }, { math: true, text: "\frac{3\pi}{2}" }, …]
 *   mathProblem(s)— "" if every formula is fine, else the reason (odd $, or LaTeX KaTeX cannot read)
 *   mathHtml(s)   — safe HTML: text escaped, formulas drawn by KaTeX (for print; the page needs KaTeX's CSS and fonts).
 *                   Not MathML: without a math font the browser does not stretch it, so \overline{A+B} became a short dash
 */
import katex from "katex";

const GLUE = /[A-Za-z0-9.()^_'+\-=*\/|!<>]/; // characters a bare formula is made of (no spaces)
const TRIGGER = /\\[a-zA-Z]+|[\^_]\{/g;     // a LaTeX command, or ^{…} / _{…}

const dollars = s => (String(s).match(/(?<!\\)\$/g) || []).length;

// one bare formula around a trigger: glue to the left, commands / {…} groups / glue to the right
function wrapBare(text) {
  let out = "", last = 0;
  TRIGGER.lastIndex = 0;
  for (let m; (m = TRIGGER.exec(text)); ) {
    if (m.index < last) continue;
    let start = m.index;
    while (start > last && GLUE.test(text[start - 1])) start--;
    let i = m.index;
    while (i < text.length) {
      const c = text[i];
      if (c === "\\") {
        const cmd = text.slice(i).match(/^\\([a-zA-Z]+|.)/);
        i += cmd ? cmd[0].length : 1;
      } else if (c === "{") {
        let depth = 0, j = i;
        for (; j < text.length; j++) { if (text[j] === "{") depth++; else if (text[j] === "}" && --depth === 0) break; }
        if (j >= text.length) { i = text.length; break; }
        i = j + 1;
      } else if (GLUE.test(c)) i++;
      else break;
    }
    let end = i;
    while (end > m.index + 1 && /[.,;:!]/.test(text[end - 1])) end--; // a full stop after a formula stays text
    out += text.slice(last, start) + "$" + text.slice(start, end) + "$";
    last = end;
    TRIGGER.lastIndex = end;
  }
  return out + text.slice(last);
}

/* Lost backslashes. Gemini sometimes writes "\frac" in its JSON with ONE backslash. JSON then reads \f, \t, \b, \r, \n as
 * control characters, so "\frac{eE\tau}{m}" arrives as "rac{eE au}{m}". Two repairs:
 *   parseModelJson(raw) — doubles those backslashes BEFORE the JSON is read, so nothing is lost
 *   repairLost(s)       — puts them back in text that was saved damaged earlier
 */
const T_CMD = "times|theta|tau|text[a-z]*|tan|tanh|to|top|triangle[a-z]*|tfrac|tilde|therefore";
const N_CMD = "nabla|neq|nleq|ngeq|notin|nparallel|nrightarrow";
const LOST = { b: /^[a-zA-Z]/, f: /^[a-zA-Z]/, r: /^[a-zA-Z]/, t: new RegExp(`^(?:${T_CMD.replace(/(^|\|)t/g, "$1")})(?![a-zA-Z])`), n: new RegExp(`^(?:${N_CMD.replace(/(^|\|)n/g, "$1")})(?![a-zA-Z])`) };

export function parseModelJson(raw) {
  const text = String(raw);
  let inMath = false;
  const safe = text.replace(/\\([\s\S])|"|(\$)/g, (m, c, dollar, at) => {
    if (m === '"') { inMath = false; return m; }        // a string starts or ends
    if (dollar) { inMath = !inMath; return m; }
    const rest = text.slice(at + 2, at + 24);
    if (c === "u") return /^[0-9a-fA-F]{4}/.test(rest) ? m : "\\\\u";
    if (LOST[c]) return LOST[c].test(rest) || (c === "n" && inMath && /^(u|e|i)(?![a-zA-Z])/.test(rest)) ? `\\\\${c}` : m;
    return /["\\/]/.test(c) ? m : `\\\\${c}`;           // "\s" of \sqrt etc. is not valid JSON at all
  });
  return JSON.parse(safe);
}

const inMathOnly = (s, fn) => (dollars(s) % 2 ? s : s.split(/(?<!\\)\$/).map((p, i) => (i % 2 ? fn(p) : p)).join("$"));
export function repairLost(s) {
  if (typeof s !== "string" || !s) return s;
  const hadLost = /[\f\x08]/.test(s);
  let t = s.replace(/\f *(?=[a-zA-Z])/g, "\\f").replace(/\x08 *(?=[a-zA-Z])/g, "\\b").replace(/\r(?=[a-zA-Z])/g, "\\r")
    .replace(/\n(?=(abla|eq|leq|geq|otin)(?![a-zA-Z]))/g, "\\n")
    .replace(/(?<![\\a-zA-Z])[ \t]?(heta|imes)(?![a-zA-Z])/g, " \\t$1")
    .replace(/(?<!\\)\\\\(?=(frac|dfrac|sqrt|tau|times|theta|pi|rho|mu|lambda|omega|alpha|beta|Delta|vec|text|cdot|rightarrow)(?![a-zA-Z]))/g, "\\")
    .replace(/(?<!\\)\\n(?![a-zA-Z])/g, "\n");           // a printed "\n" is a line break
  const tabs = x => x.replace(/(^|[^\\a-zA-Z])au(?![a-zA-Z])/g, "$1\\tau").replace(/(^|[^\\a-zA-Z])ext(?=\{)/g, "$1\\text").replace(/(^|[^\\a-zA-Z])rac(?=\{)/g, "$1\\frac");
  return hadLost ? tabs(t) : inMathOnly(t, tabs);
}

export function fixMath(s) {
  if (typeof s !== "string" || !s) return s;
  let t = repairLost(s).replace(/\$\$([\s\S]+?)\$\$/g, (_, x) => `$${x.trim()}$`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, x) => `$${x.trim()}$`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, x) => `$${x.trim()}$`);
  if (dollars(t) % 2) return t; // unbalanced: leave it, mathProblem() sends it to Review
  const parts = t.split(/(?<!\\)\$/);
  // a wrapped formula touching an existing one ("$x\cdot$$y$") gets a space, so "$$" never appears
  return parts.map((p, i) => (i % 2 ? `$${p}$` : wrapBare(p))).join("").replace(/(?<!\\)\$\$/g, "$ $");
}

export function splitMath(s) {
  const text = String(s ?? "");
  if (!text.includes("$") || dollars(text) % 2) return [{ math: false, text }];
  return text.split(/(?<!\\)\$/).map((p, i) => ({ math: i % 2 === 1, text: p })).filter(p => p.text);
}

export const withoutMath = s => splitMath(s).filter(p => !p.math).map(p => p.text).join(" ");

export function mathProblem(s) {
  const text = String(s ?? "");
  if (!text) return "";
  if (dollars(text) % 2) return "formula ka $ adhoora hai";
  if (/\\[a-zA-Z]+/.test(withoutMath(text))) return "formula $ ke bahar hai";
  for (const p of splitMath(text)) {
    if (!p.math) continue;
    try { katex.renderToString(p.text, { throwOnError: true, strict: "ignore" }); }
    catch { return `formula padha nahi ja raha: $${p.text.slice(0, 40)}$`; }
  }
  return "";
}

const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const renderTex = (tex, output = "htmlAndMathml") => katex.renderToString(tex, { throwOnError: false, strict: "ignore", output });
export const mathHtml = s => splitMath(s).map(p => (p.math ? renderTex(p.text, "html") : esc(p.text))).join("");
