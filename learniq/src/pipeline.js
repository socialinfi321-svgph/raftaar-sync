/*
 * Learniq extraction pipeline — simple, fast, nothing changed behind your back.
 *
 * Per page, all pages in parallel under one shared limit (gemini.js):
 *   1. Extract: ONE call with only that page. The PDF prints English AND Hindi; both are copied exactly as printed.
 *      Nothing is translated by AI. A language missing in the PDF stays empty and the question goes to Review.
 *      A question cut off at the bottom is read again from just those two pages.
 *   2. Figures are cropped from that same page at high resolution.
 *   3. Blind solve: ONE call per page with question + options + figure only (no PDF, no answer key). It starts as soon
 *      as the page is extracted.
 * Then, in reading order (page → column → position):
 *   - the chapter heading is carried forward to every question; numbers restart per chapter, so de-duplication,
 *     missing-number checks and answer-key matching are done PER CHAPTER
 *   - the answer printed in the PDF is ALWAYS the answer. Gemini only writes the explanation (English + Hindi).
 *     If the blind solver's answer differs from the PDF, the question is solved again WITH the PDF answer given,
 *     and that explanation is used. The answer is never changed.
 *   - every question with a diagram goes to Review, as does any question failing a code check.
 *   - options printed twice ("Fe / Fe", or "Iron / लोहा" in the English field) are cleaned by code (fixRepeats).
 *
 * Progress is checkpointed per page in db.runs: a run stopped by the daily quota, a lost connection or a closed tab
 * resumes where it stopped (runPipeline({ runId })).
 */
import { db, emptyQuestion } from "./db.js";
import { callGemini, runPool, resetLimiter, stopAll, clearStop, limiterStats, limits, isOnline, FatalError } from "./gemini.js";
import { openPdf } from "./pdf.js";
import { fixMath, mathProblem, withoutMath } from "./math.js";

export const DEFAULT_MODEL = "gemini-2.5-flash";
export const RETIRED_MODELS = ["gemini-2.5-pro"]; // closed to new API users
const PAGE_TRIES = 3;    // first try + 2 retries for a failed page
const SOLVE_BATCH = 20;

/* ------------------------------ fields ------------------------------ */
export const SRC_FIELDS = ["question_text_en","question_text_hi","option_a_en","option_a_hi","option_b_en","option_b_hi","option_c_en","option_c_hi","option_d_en","option_d_hi"];
const TEXT_FIELDS = [...SRC_FIELDS, "solution_short_en", "solution_short_hi"];
const LANG_FIELDS = { en: SRC_FIELDS.filter(f => f.endsWith("_en")), hi: SRC_FIELDS.filter(f => f.endsWith("_hi")) };
const lockedFor = lang => (lang === "both" ? SRC_FIELDS : LANG_FIELDS[lang] || LANG_FIELDS.en);
const STR = { type: "STRING" }, INT = { type: "INTEGER" }, BOOL = { type: "BOOLEAN" }, BOX = { type: "ARRAY", items: INT };
const obj = (properties, order) => ({ type: "OBJECT", properties, required: order, propertyOrdering: order });

/* ------------------------------ schemas ----------------------------- */
const ITEM_ORDER = ["question_number", "column", "y", "chapter_heading", "printed_language", ...SRC_FIELDS, "printed_answer", "exam_year",
  "continues_on_next_page", "has_figure", "figure_page", "figure_box", "options_are_figures", "options_box"];
const PAGE_ITEM = obj({
  question_number: STR, column: INT, y: INT, chapter_heading: STR, printed_language: { type: "STRING", enum: ["en", "hi", "both"] },
  ...Object.fromEntries(SRC_FIELDS.map(f => [f, STR])), printed_answer: STR, exam_year: STR,
  continues_on_next_page: BOOL, has_figure: BOOL, figure_page: INT, figure_box: BOX, options_are_figures: BOOL, options_box: BOX
}, ITEM_ORDER);
const PAGE_SCHEMA = obj({
  subject: { type: "STRING", enum: ["Physics", "Chemistry", "Mathematics", "Biology", "Other"] },
  starts_with_continuation: BOOL,
  chapter_headings: { type: "ARRAY", items: obj({ text: STR, y: INT, name_en: STR, name_hi: STR }, ["text", "y", "name_en", "name_hi"]) },
  questions: { type: "ARRAY", items: PAGE_ITEM },
  answer_key: { type: "ARRAY", items: obj({ question_number: STR, answer: STR, chapter_heading: STR }, ["question_number", "answer", "chapter_heading"]) }
}, ["subject", "starts_with_continuation", "chapter_headings", "questions", "answer_key"]);

const SOLVE_SCHEMA = obj({
  answers: { type: "ARRAY", items: obj({ index: INT, answer: { type: "STRING", enum: ["A", "B", "C", "D"] }, solution_en: STR, solution_hi: STR }, ["index", "answer", "solution_en", "solution_hi"]) }
}, ["answers"]);

/* ------------------------------ prompts ----------------------------- */
const PAGE_RULES = `
You read a scanned MCQ question bank for Indian exams (NEET / JEE / CBSE, NCERT style).

COPY WHAT IS PRINTED — NEVER TRANSLATE
- The PDF prints each question in English AND Hindi. Copy the English into the _en fields and the Hindi into the _hi fields, each EXACTLY as printed. Never translate, rewrite or fill one language from the other. If a language is really not printed for a question, leave its fields "".
- printed_language: "both" if the question is printed in both languages, "en" if only in English, "hi" if only in Hindi.
- An option printed as "English / Hindi" on one line: the English part goes only into _en, the Hindi part only into _hi. Never put both parts in one field and never write a part twice.
- Copy EXACTLY: every word, number, sign, unit and variable (r and n are different letters). Greek letters stay Greek (ρ rho is NOT p; Ω σ μ λ θ α Δ). No markdown, no option labels like "(A)" or "1." inside option text.
- MATH: write every mathematical expression (fractions, roots, powers, indices, integrals, sums, limits, vectors, matrices, trigonometric/log expressions, formulas with Greek letters) as LaTeX INSIDE SINGLE DOLLAR SIGNS, e.g. $\\frac{3\\pi}{2}$, $\\sqrt{2gh}$, $2\\times10^{-3}$ m, $\\vec{F}=m\\vec{a}$, $\\int_0^1 x\\,dx$. Never write LaTeX without the $ signs, never use $$, \\( \\) or \\[ \\]. Words, plain numbers and units stay normal text outside the $ signs. The Hindi fields use the same formula as the English fields.
- Chemistry stays Unicode text, never LaTeX: formulas and ions (SiO₂, Fe³⁺, SO₄²⁻) and equations or reactions, which are TEXT, never a figure (e.g. 2H₂ + O₂ → 2H₂O, N₂ + 3H₂ ⇌ 2NH₃).
- Never write your own comments, reasoning or notes (such as "Wait, let's look") in any field.

STRUCTURE
- question_number: the printed number, e.g. "23". column: 1 = left or single column, 2 = right column. y: top of the question on a 0–1000 scale of its page.
- chapter_headings: every chapter / unit heading printed on the page after which question numbering starts again (not "Exercise", running page headers or footers): text exactly as printed, its y, name_en and name_hi (the chapter name in English and in Hindi as printed; "" if that language is not printed).
- chapter_heading (per question and per answer-key entry): the text of the chapter heading printed ABOVE it on this page, or "" if no chapter heading is printed above it on this page.
- starts_with_continuation: true if the top of the first page only continues a question from the page before. Do not return that text as a question.
- continues_on_next_page: true if the question or its options are cut off at the bottom of the page.
- printed_answer: the answer printed with the question (A/B/C/D; convert 1/2/3/4 or a/b/c/d), else "".
- answer_key: every entry of an answer-key table or list printed on the page (question number → A/B/C/D), else [].
- exam_year: the exam name and year printed with THAT question (often in brackets at its start or end), copied as printed, e.g. "NEET 2019", "[AIPMT 2015]" → "AIPMT 2015", "CBSE 2020", "(2018)" → "2018", "JEE Main 2021, 2022". Only a tag printed with this question — never guess, never take it from another question, the page header or the file name. "" if no year is printed with it.

FIGURES
- has_figure: true if the question has a figure, circuit, graph, structure or drawn table. figure_page: the page it is on (1 = first page given). figure_box: [ymin, xmin, ymax, xmax] on a 0–1000 scale of that page, around the figure only (not the question text); [] if none.
- options_are_figures: true if the four options are pictures or graphs. options_box: ONE box around all four option pictures INCLUDING their (A)–(D) labels, on the same page as figure_page; [] otherwise. Then the option text fields hold only "Figure (A)" … "Figure (D)" / "चित्र (A)" … "चित्र (D)".`;

const EXPLAIN_SCHEMA = obj({
  answers: { type: "ARRAY", items: obj({ index: INT, solution_en: STR, solution_hi: STR }, ["index", "solution_en", "solution_hi"]) }
}, ["answers"]);

const EXPLANATION_STYLE = `solution_en: a short step-by-step explanation in English (2–4 short lines: the key formula or fact, the working, and why that option is right). solution_hi: the same explanation in natural NCERT Hindi (digits 0–9). Both are required. Write every mathematical expression as LaTeX inside single dollar signs (e.g. $\\frac{3\\pi}{2}$, $v=\\sqrt{2gh}$); chemistry formulas and reactions stay Unicode text (H₂O, 2H₂ + O₂ → 2H₂O).`;

const SOLVE_RULES = `
Solve each MCQ above yourself. You get only the question, its four options and, where given, its figure. Work it out from first principles (physics / chemistry / maths / biology) and only then choose.
For each question return: index, answer (A/B/C/D), ${EXPLANATION_STYLE}`;

const EXPLAIN_RULES = `
Each MCQ above comes with correct_option: the answer from the official answer key printed in the book. It IS correct — never question or change it.
Solve the question again carefully so that your working reaches exactly that option, and explain it.
For each question return: index, ${EXPLANATION_STYLE}`;

/* ------------------------------ helpers ----------------------------- */
const DEV_DIGITS = "०१२३४५६७८९";
const clean = s => String(s ?? "").normalize("NFC").replace(/[​﻿]/g, "").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
const qNum = q => { const m = String(q.question_number ?? "").match(/\d+/); return m ? parseInt(m[0], 10) : null; };
const ABCD = s => { const m = String(s || "").toUpperCase().match(/[ABCD1-4]/); return m ? ("ABCD"["1234".indexOf(m[0])] || m[0]) : ""; };
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const short = err => String(err?.message || err).slice(0, 140);
const chunksOf = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
const pdfPart = data => ({ inline_data: { mime_type: "application/pdf", data } });
// pages s..e-1 for Gemini. Online, Vercel refuses requests over 4.5 MB: heavier pages go as pictures instead of PDF.
const MAX_ONLINE_PDF = 3_900_000;
const pageParts = async (pdf, s, e) => {
  const data = await pdf.chunk(s, e);
  if (!isOnline() || data.length <= MAX_ONLINE_PDF) return [pdfPart(data)];
  const out = []; for (let p = s; p < e; p++) out.push(imgPart(await pdf.pageImage(p)));
  return out;
};
const imgPart = url => ({ inline_data: { mime_type: url.slice(5, url.indexOf(";")) || "image/jpeg", data: url.split(",")[1] } });
const filled = q => SRC_FIELDS.filter(f => q[f]).length;
const validBox = b => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);

const CHATTER = /\b(wait|let'?s (look|check|see|re-?\w+)|let me|on second thought|hmm+|i think|re-?check(ing)?|looking closely|actually, (the|let|i))\b/i;
const normOpt = s => clean(s).toLowerCase().replace(/[\s.,;:()'"`]/g, "");
const numbersIn = s => (String(s || "").replace(/[०-९]/g, d => DEV_DIGITS.indexOf(d)).match(/\d+(?:\.\d+)?/g) || []).sort().join(",");
const HAS_DEV = /[ऀ-ॿ]/;
// Repeated option text, fixed by code (no AI). Splits on " / " with spaces around it, so 1/2, km/h, x/y are left alone.
const splitSlash = s => String(s ?? "").split(/\s+\/\s+/).map(p => p.trim()).filter(Boolean);
const dedupeParts = s => {
  const parts = splitSlash(s);
  if (parts.length < 2) return String(s ?? "");
  const seen = new Set();
  return parts.filter(p => { const k = normOpt(p) || p; if (seen.has(k)) return false; seen.add(k); return true; }).join(" / ");
};
// "Fe / Fe" → "Fe". English field "Iron / लोहा" → "Iron" (and "लोहा" goes to an EMPTY Hindi field).
// Hindi field "Iron / लोहा" with English "Iron" → "लोहा". Returns a new object.
export function fixRepeats(row) {
  const q = { ...row };
  for (const f of TEXT_FIELDS) if (typeof q[f] === "string") q[f] = fixMath(q[f]); // bare LaTeX gets its $ signs
  for (const k of ["a", "b", "c", "d"]) {
    const E = `option_${k}_en`, H = `option_${k}_hi`;
    let en = dedupeParts(q[E]), hi = dedupeParts(q[H]);
    const ep = splitSlash(en);
    if (ep.length > 1 && ep.some(p => HAS_DEV.test(p)) && ep.some(p => !HAS_DEV.test(p))) {
      en = ep.filter(p => !HAS_DEV.test(p)).join(" / ");
      if (!hi) hi = ep.filter(p => HAS_DEV.test(p)).join(" / ");
    }
    const hp = splitSlash(hi);
    if (hp.length > 1 && en) {
      const kept = hp.filter(p => normOpt(p) !== normOpt(en));
      if (kept.length) hi = kept.join(" / ");
    }
    if (q[E] !== undefined || en) q[E] = en;
    if (q[H] !== undefined || hi) q[H] = hi;
  }
  return q;
}
const UNIT_WORDS = /\b(ohms?|volts?|amperes?|amps?|watts?|joules?|kelvin|met(er|re)s?|seconds?|coulombs?|tesla|weber|henry|farad|hertz|newtons?|pascal|mho|siemens|figure)\b/gi;
const hasWords = s => /[A-Za-z]{4,}/.test(String(s || "").replace(UNIT_WORDS, ""));
const PAIRS = [["question_text_en", "question_text_hi"], ...["a", "b", "c", "d"].map(k => [`option_${k}_en`, `option_${k}_hi`])];
// the question talks about a figure / graph / circuit that must be shown
const MENTIONS_FIGURE = /\b(graph|figure|fig\.|diagram|as shown|shown (below|above|in))\b|following (circuit|figure|graph|diagram|structure|arrangement)|(चित्र|ग्राफ|आरेख|आलेख)/i;
// the question points to an equation that must be printed in it
const MENTIONS_EQUATION = /\b(following|given|above|below) (chemical )?(equations?|reactions?)\b|निम्न(लिखित)? (समीकरण|अभिक्रिया)|दी गई (समीकरण|अभिक्रिया)/i;
const HAS_EQUATION = /→|⇌|⟶|⇄|->|=/;
const normChapter = s => clean(s).toLowerCase().replace(/^(chapter|unit|ch\.?|अध्याय|इकाई)\s*[\divxl]*\s*[:.\-–]?\s*/i, "").replace(/[^a-z0-9ऀ-ॿ]+/g, "");

function untranslatedFields(q) {
  return PAIRS.flatMap(([e, h]) => {
    const E = withoutMath(q[e] || ""), H = withoutMath(q[h] || ""); // formulas are the same in both languages
    if (hasWords(E) && !HAS_DEV.test(H)) return [h];
    if (/[ऀ-ॿ]{3,}/.test(H) && !/[A-Za-z]/.test(E)) return [e];
    return [];
  });
}
const sourceView = q => {
  const l = q.printed_lang === "hi" ? "hi" : "en";
  const t = f => q[`${f}_${l}`] || q[`${f}_${l === "en" ? "hi" : "en"}`] || "";
  return { question: t("question_text"), A: t("option_a"), B: t("option_b"), C: t("option_c"), D: t("option_d") };
};

// Model output → our question object. page = first page of the call, span = pages in that call (1 or 2).
function normalize(r, page, span = 1) {
  const q = { question_number: clean(r.question_number), page, column: Number(r.column) === 2 ? 2 : 1, y: clamp(Number(r.y) || 0, 0, 1000), chapter_heading: clean(r.chapter_heading) };
  SRC_FIELDS.forEach(f => { q[f] = clean(r[f]); });
  q.printed_lang = ["en", "hi", "both"].includes(r.printed_language) ? r.printed_language : (q.question_text_en ? "en" : "hi");
  q.printed_answer = ABCD(r.printed_answer);
  q.exam_year = clean(r.exam_year).replace(/^[\[(【{\s]+|[\])】}\s.,;:]+$/g, ""); // "[NEET 2019]" → "NEET 2019"; nothing printed → ""
  q.cont = !!r.continues_on_next_page;
  q.figure_page = page + clamp((Number(r.figure_page) || 1) - 1, 0, span - 1);
  q.has_figure = !!r.has_figure && validBox(r.figure_box);
  q.figure_box = q.has_figure ? r.figure_box : [];
  q.options_are_figures = !!r.options_are_figures && validBox(r.options_box);
  q.options_box = q.options_are_figures ? r.options_box : [];
  q.diagram = ""; q.option_diagram = "";
  return fixRepeats(q);
}

// Checks that need no AI. Each one sends the question to Review.
function codeChecks(q) {
  const issues = [];
  const optsOf = l => ["a", "b", "c", "d"].map(k => normOpt(q[`option_${k}_${l}`]));
  if (!q.option_diagram) {
    for (const l of ["en", "hi"]) {
      const o = optsOf(l);
      if (o.some(x => !x)) { issues.push(`Koi option khali hai (${l === "en" ? "English" : "Hindi"})`); break; }
    }
    const src = optsOf(q.printed_lang === "hi" ? "hi" : "en").filter(Boolean);
    if (new Set(src).size < src.length) issues.push("Do options bilkul same hain");
  }
  if (!q.question_text_en || !q.question_text_hi) issues.push("Question ka text ek language mein khali hai");
  if (SRC_FIELDS.some(f => CHATTER.test(q[f] || ""))) issues.push("Question/option mein model ka apna text mila (jaise \"Wait, let's look…\")");
  const text = SRC_FIELDS.map(f => q[f]).join(" ");
  if (q.has_figure && !q.diagram) issues.push("Figure tha par crop nahi hua");
  else if (!q.diagram && !q.option_diagram && MENTIONS_FIGURE.test(text)) issues.push("Question mein figure/graph ka zikr hai par figure nahi mila");
  if (q.options_are_figures && !q.option_diagram) issues.push("Options figure the par crop nahi hue");
  if (MENTIONS_EQUATION.test(text) && !HAS_EQUATION.test(text) && !q.diagram) issues.push("Question mein equation ka zikr hai par equation text mein nahi hai");
  const badMath = SRC_FIELDS.map(f => [f, mathProblem(q[f])]).filter(([, m]) => m);
  if (badMath.length) issues.push(`Formula theek nahi (${badMath.map(([f, m]) => `${f}: ${m}`).join("; ")})`);
  const left = untranslatedFields(q);
  if (left.length) issues.push(`English/Hindi text PDF se poora nahi mila (${left.join(", ")})`);
  const bad = PAIRS.filter(([e, h]) => q[e] && q[h] && numbersIn(q[e]) !== numbersIn(q[h])).map(([e]) => e.replace("_en", ""));
  if (bad.length) issues.push(`Hindi aur English mein numbers alag hain (${bad.join(", ")})`);
  return issues;
}

const DIAGRAM_REASON = "Diagram wala question — diagram aur text check karke approve karo";
// Sets the answer (always the PDF's) and the explanation on q; returns the reasons it must stay in Review.
function answerChecks(q, key, sol) {
  const issues = [];
  if (!key) issues.push("PDF mein is question ka answer nahi mila");
  if (q.diagram || q.option_diagram || q.has_figure || q.options_are_figures) issues.push(DIAGRAM_REASON);
  if (key && !sol) issues.push("Explanation nahi bani (Gemini ne jawab nahi diya)");
  else if (sol && (!sol.solution_en || !sol.solution_hi)) issues.push("Explanation English aur Hindi dono mein nahi bani");
  q.correct_option = key; // always the printed answer
  q.solution_short_en = fixMath(sol?.solution_en || "");
  q.solution_short_hi = fixMath(sol?.solution_hi || "");
  const solMath = [q.solution_short_en, q.solution_short_hi].map(mathProblem).filter(Boolean);
  if (solMath.length) issues.push(`Explanation mein formula theek nahi (${solMath.join("; ")})`);
  return issues;
}

/* ================================ PIPELINE ================================ */
function makeSaver(runId, state) {
  let timer = null, chain = Promise.resolve();
  const write = () => (chain = chain.then(() => db.runs.update(runId, {
    state, stage: state.stage, progress_text: state.progressText || "", updated_at: new Date().toISOString()
  })).catch(e => console.warn("checkpoint fail", e)));
  return {
    soon() { if (!timer) timer = setTimeout(() => { timer = null; write(); }, 2000); },
    async now() { clearTimeout(timer); timer = null; await write(); }
  };
}
const runFile = run => (run.file_blob instanceof File ? run.file_blob : new File([run.file_blob], run.file_name, { type: "application/pdf" }));

/**
 * Start a new run (file) or resume a stopped one (runId). The model and key come from the current settings, so a
 * run stopped by one model's daily quota can resume with another model. On a stop: err.resumable = true, err.runId.
 */
export async function runPipeline({ file, runId, key, model, meta = {}, log, progress }) {
  resetLimiter();
  let run;
  if (runId) {
    run = await db.runs.get(runId);
    if (!run) throw new Error("Yeh run ab maujood nahi hai.");
    file = runFile(run);
    log(`Resume: ${run.file_name} · ${run.progress_text || ""} · aage se shuru…`);
  } else {
    const now = new Date().toISOString();
    runId = await db.runs.add({ file_name: file.name, file_size: file.size, file_blob: file, status: "running", stage: "pages", progress_text: "", state: { stage: "pages", meta, pages: [], elapsedMs: 0, apiCalls: 0 }, error: "", created_at: now, updated_at: now });
    run = await db.runs.get(runId);
  }
  await db.runs.update(runId, { status: "running", error: "" });
  const state = run.state;
  const saver = makeSaver(runId, state);
  const started = performance.now();
  const keepTime = () => { state.elapsedMs = (state.elapsedMs || 0) + (performance.now() - started); state.apiCalls = (state.apiCalls || 0) + limiterStats().calls; };
  try {
    return await pipelineBody({ file, runId, key, model: model || DEFAULT_MODEL, log, progress, state, saver, started });
  } catch (err) {
    if (err.fatal) stopAll(err);
    keepTime();
    await saver.now();
    await db.runs.update(runId, { status: "paused", error: err.message, updated_at: new Date().toISOString() });
    log(`⏸ Run ruka: ${err.message} · ab tak ka kaam save hai — "Resume" se wahi se chalega.`);
    err.runId = runId; err.resumable = true;
    throw err;
  }
}

async function pipelineBody({ file, runId, key, model, log, progress, state, saver, started }) {
  const pdf = await openPdf(new Uint8Array(await file.arrayBuffer()));
  const pageCount = pdf.pageCount;
  const meta = state.meta || {};
  const hint = meta.subject ? `Subject: ${meta.subject}.` : "";
  state.pages ||= [];

  // one Gemini call; a model this key cannot use stops the run (choose another model, then Resume)
  const ask = async (parts, schema, thinking = "off", temperature = 0.1) => {
    try { return await callGemini({ key, model, parts, schema, thinking, temperature }); }
    catch (err) {
      if (!err.fatal && (err.status === 404 || /no longer available|not found|not supported|limit: 0\b/i.test(err.message)))
        throw new FatalError(`Model "${model}" is key par available nahi (${short(err)}). Settings mein doosra model likho aur Resume karo.`, "model");
      throw err;
    }
  };
  const cropFigures = async q => {
    const at = async (page, box) => { try { return await pdf.crop(page, box); } catch (err) { log(`Q${q.question_number}: crop fail (${short(err)})`); return ""; } };
    if (q.has_figure) q.diagram = await at(q.figure_page, q.figure_box);
    if (q.options_are_figures) {
      q.option_diagram = await at(q.figure_page, q.options_box);
      ["a", "b", "c", "d"].forEach(k => { const L = k.toUpperCase(); q[`option_${k}_en`] ||= `Figure (${L})`; q[`option_${k}_hi`] ||= `चित्र (${L})`; });
    }
  };

  /* ---- solve: question + options + figure only; never the PDF or its answer key ---- */
  const solve = async (list, label) => {
    for (const batch of chunksOf(list, SOLVE_BATCH)) {
      const payload = batch.map((q, i) => ({ index: i, has_figure: !!(q.diagram || q.option_diagram), ...sourceView(q) }));
      const figs = batch.flatMap((q, i) => [
        ...(q.diagram ? [{ text: `FIGURE for index ${i}:` }, imgPart(q.diagram)] : []),
        ...(q.option_diagram ? [{ text: `OPTION FIGURES (A)–(D) for index ${i}:` }, imgPart(q.option_diagram)] : [])
      ]);
      let r = null;
      for (let t = 1; t <= 2 && !r; t++) {
        try { r = await ask([{ text: `QUESTIONS (JSON):\n${JSON.stringify(payload)}` }, ...figs, { text: SOLVE_RULES }], SOLVE_SCHEMA, "low"); }
        catch (err) { if (err.fatal) throw err; log(`Solve fail (${label}, try ${t}): ${short(err)}`); }
      }
      (r?.answers || []).forEach(a => {
        const q = batch[Number(a.index)], ans = ABCD(a.answer);
        if (q && ans) q.ai = { answer: ans, solution_en: clean(a.solution_en), solution_hi: clean(a.solution_hi) };
      });
    }
  };

  /* ---- explain: the solver disagreed with the PDF (or gave nothing). Solve again WITH the PDF answer given;
         the answer stays the PDF's, Gemini only writes the explanation (English + Hindi) ---- */
  const explain = async (list, keyOf) => {
    for (const batch of chunksOf(list, SOLVE_BATCH)) {
      const payload = batch.map((q, i) => ({ index: i, has_figure: !!(q.diagram || q.option_diagram), ...sourceView(q), correct_option: keyOf(q) }));
      const figs = batch.flatMap((q, i) => [
        ...(q.diagram ? [{ text: `FIGURE for index ${i}:` }, imgPart(q.diagram)] : []),
        ...(q.option_diagram ? [{ text: `OPTION FIGURES (A)–(D) for index ${i}:` }, imgPart(q.option_diagram)] : [])
      ]);
      let r = null;
      for (let t = 1; t <= 2 && !r; t++) {
        try { r = await ask([{ text: `QUESTIONS (JSON):\n${JSON.stringify(payload)}` }, ...figs, { text: EXPLAIN_RULES }], EXPLAIN_SCHEMA, "low"); }
        catch (err) { if (err.fatal) throw err; log(`Explanation fail (try ${t}): ${short(err)}`); }
      }
      (r?.answers || []).forEach(a => {
        const q = batch[Number(a.index)];
        if (q) q.explained = { answer: keyOf(q), solution_en: clean(a.solution_en), solution_hi: clean(a.solution_hi) };
      });
    }
  };

  /* ---- a question cut off at the bottom: read again from just those two pages ---- */
  const joinAcrossPages = async (q, p) => {
    const parts = [{ text: `PAGES ${p + 1}–${p + 2} of ${pageCount}:` }, ...(await pageParts(pdf, p, p + 2)),
      { text: `TASK: Question ${q.question_number} starts on the first page and continues on the second page. Return ONLY that question, complete (text, all four options, printed answer, figure). Ignore every other question.\n${hint}\n${PAGE_RULES}` }];
    try {
      const out = await ask(parts, PAGE_SCHEMA);
      const r = (out.questions || []).find(x => qNum(x) === qNum(q)) || (out.questions?.length === 1 ? out.questions[0] : null);
      if (!r) { q.contFail = "Agle page se poora question nahi mila"; return; }
      const full = normalize(r, p, 2);
      [...SRC_FIELDS, "printed_lang", "exam_year", "figure_page", "has_figure", "figure_box", "options_are_figures", "options_box"].forEach(f => { q[f] = full[f]; });
      q.printed_answer = full.printed_answer || q.printed_answer;
      q.cont = false; q.joined = true;
    } catch (err) { if (err.fatal) throw err; q.contFail = `Agle page wala hissa nahi jud paya (${short(err)})`; }
  };

  /* --------------------------- per page --------------------------- */
  let pagesDone = state.pages.filter(st => st?.done && (st.failed || st.solved)).length;
  const tick = () => {
    state.progressText = `${pagesDone}/${pageCount} pages ho chuke`;
    progress({ label: `Pages: extract + solve`, done: pagesDone, total: pageCount });
  };
  const processPage = async p => {
    const st = state.pages[p] ||= { done: false };
    if (st.done && (st.failed || st.solved)) return;
    if (!st.done) {
      let out = null, lastErr = null;
      for (let t = 1; t <= PAGE_TRIES && !out; t++) {
        try {
          out = await ask([{ text: `PAGE ${p + 1} of ${pageCount}:` }, ...(await pageParts(pdf, p, p + 1)),
            { text: `TASK: Return every MCQ that STARTS on this page, in reading order.\n${hint}\n${PAGE_RULES}` }], PAGE_SCHEMA);
        } catch (err) { if (err.fatal) throw err; lastErr = err; log(`Page ${p + 1}: try ${t}/${PAGE_TRIES} fail (${short(err)})`); }
      }
      if (!out) {
        Object.assign(st, { done: true, failed: true, error: short(lastErr), questions: [], headings: [], keys: [] });
        log(`✖ Page ${p + 1}: ${PAGE_TRIES} baar fail — report mein dikhega.`);
        pagesDone++; tick(); saver.soon(); return;
      }
      const startsCont = !!out.starts_with_continuation;
      const qs = (out.questions || []).map(r => normalize(r, p))
        .filter(q => q.question_text_en || q.question_text_hi)
        .filter(q => !(startsCont && !q.question_number && q.y < 150)); // the tail of the previous page's question
      for (const q of qs.filter(q => q.cont && p + 1 < pageCount)) await joinAcrossPages(q, p);
      for (const q of qs) await cropFigures(q);
      Object.assign(st, {
        done: true, failed: false, subject: out.subject || "", questions: qs,
        headings: (out.chapter_headings || []).map(h => ({ text: clean(h.text), y: Number(h.y) || 0, name_en: clean(h.name_en), name_hi: clean(h.name_hi) })).filter(h => h.text || h.name_en),
        keys: (out.answer_key || []).map(k => ({ n: qNum(k), answer: ABCD(k.answer), chapter_heading: clean(k.chapter_heading) })).filter(k => k.n != null && k.answer)
      });
      log(`Page ${p + 1}: ${qs.length} questions${st.keys.length ? ` · answer key: ${st.keys.length}` : ""}${st.headings.length ? ` · chapter: ${st.headings.map(h => h.name_en || h.text).join(", ")}` : ""}${qs.some(q => q.joined) ? " · agle page se joda" : ""}`);
      saver.soon();
    }
    await solve(st.questions.filter(q => !q.ai), `page ${p + 1}`);
    st.solved = true;
    pagesDone++; tick(); saver.soon();
  };
  tick();
  log(`${pageCount} pages · model: ${model} · ek saath ${limits().maxInFlight} calls · ${limits().rpm}/min`);
  await runPool(Array.from({ length: pageCount }, (_, p) => p), limits().maxInFlight, processPage);

  /* --------------------- chapters, in reading order --------------------- */
  const chapters = new Map(); // key → { key, name_en, name_hi, qs: [], keys: Map(num → answer), missing: [] }
  const chapterFor = (text, pageHeadings) => {
    const h = pageHeadings.find(x => x.text === text) || state.pages.flatMap(st => st?.headings || []).find(x => normChapter(x.text) === normChapter(text)) || { text, name_en: text, name_hi: text };
    const name_en = h.name_en || h.text, name_hi = h.name_hi || name_en;
    const k = normChapter(name_en) || normChapter(h.text);
    if (!chapters.has(k)) chapters.set(k, { key: k, name_en, name_hi, qs: [], keys: new Map(), missing: [] });
    return chapters.get(k);
  };
  const fallbackName = meta.chapterEn || file.name.replace(/\.pdf$/i, "");
  let current = null;
  const fallback = () => current || chapterFor(fallbackName, [{ text: fallbackName, name_en: fallbackName, name_hi: meta.chapterHi || fallbackName }]);
  const all = [];
  state.pages.forEach((st, p) => {
    if (!st) return;
    const start = current;
    const pick = text => (text ? chapterFor(text, st.headings) : (start || fallback()));
    [...st.questions].sort((a, b) => a.column - b.column || a.y - b.y).forEach(q => { const c = pick(q.chapter_heading); q.chapter = c.key; all.push(q); });
    st.keys.forEach(k => { const c = pick(k.chapter_heading); if (!c.keys.has(k.n)) c.keys.set(k.n, k.answer); });
    if (st.headings.length) current = chapterFor(st.headings[st.headings.length - 1].text, st.headings);
  });
  // answer keys that landed on a chapter without questions: if there is only one chapter, they belong to it
  const withQs = () => [...chapters.values()].filter(c => all.some(q => q.chapter === c.key));
  if (withQs().length === 1) { const only = withQs()[0]; chapters.forEach(c => { if (c !== only) c.keys.forEach((a, n) => { if (!only.keys.has(n)) only.keys.set(n, a); }); }); }

  // reading order: page → column → position. Never by question number alone.
  const order = list => list.sort((a, b) => a.page - b.page || a.column - b.column || a.y - b.y);
  order(all);

  /* ---- per chapter: drop duplicates (same number on the same or next page) ---- */
  let merged = [];
  for (const q of all) {
    const n = qNum(q);
    const dupAt = n == null ? -1 : merged.findIndex(m => m.chapter === q.chapter && qNum(m) === n && Math.abs(m.page - q.page) <= 1);
    if (dupAt < 0) merged.push(q);
    else if (filled(q) > filled(merged[dupAt])) merged[dupAt] = q;
  }

  /* ---- per chapter: missing numbers → one more look at the pages where they should be ---- */
  const missingOf = c => { const nums = new Set(merged.filter(q => q.chapter === c.key).map(qNum).filter(n => n != null)); const max = Math.max(0, ...nums); const out = []; for (let n = 1; n <= max; n++) if (!nums.has(n)) out.push(n); return out; };
  if (!state.retryDone) {
    const jobs = new Map(); // page → [{ chapter, n }]
    chapters.forEach(c => {
      const qs = merged.filter(q => q.chapter === c.key && qNum(q) != null);
      missingOf(c).forEach(n => {
        const before = qs.filter(q => qNum(q) < n).sort((a, b) => qNum(b) - qNum(a))[0], after = qs.filter(q => qNum(q) > n).sort((a, b) => qNum(a) - qNum(b))[0];
        const from = before ? before.page : after.page, to = after ? after.page : before.page;
        for (let p = from; p <= to; p++) { if (state.pages[p]?.failed) continue; if (!jobs.has(p)) jobs.set(p, []); jobs.get(p).push({ chapter: c, n }); }
      });
    });
    if (jobs.size) {
      log(`Missing numbers dobara dhoondh rahe hain (${jobs.size} pages)…`);
      progress({ label: "Missing questions dobara dhoondh rahe hain…", done: 0, total: 0 });
      const found = [];
      await runPool([...jobs.entries()], limits().maxInFlight, async ([p, want]) => {
        const text = [...new Set(want.map(w => w.chapter))].map(c => `chapter "${c.name_en}": ${want.filter(w => w.chapter === c).map(w => w.n).join(", ")}`).join("; ");
        try {
          const out = await ask([{ text: `PAGE ${p + 1} of ${pageCount}:` }, ...(await pageParts(pdf, p, p + 1)),
            { text: `TASK: These questions are missing — ${text}. Return ONLY those of them that START on this page (look in both columns and at the bottom). Return an empty list if none is here.\n${hint}\n${PAGE_RULES}` }], PAGE_SCHEMA);
          for (const r of out.questions || []) {
            const w = want.find(x => x.n === qNum(r)); if (!w) continue;
            const q = normalize(r, p); if (!(q.question_text_en || q.question_text_hi)) continue;
            q.chapter = w.chapter.key; q.foundOnRetry = true;
            await cropFigures(q);
            found.push(q);
          }
        } catch (err) { if (err.fatal) throw err; log(`Page ${p + 1}: missing retry fail (${short(err)})`); }
      });
      const fresh = found.filter(q => !merged.some(m => m.chapter === q.chapter && qNum(m) === qNum(q)));
      if (fresh.length) { await solve(fresh, "missing"); merged.push(...fresh); order(merged); log(`${fresh.length} missing questions mil gaye`); }
      (state.extra ||= []).push(...fresh);
    }
    state.retryDone = true; await saver.now();
  } else if (state.extra?.length) {
    // resumed after the retry: its finds are kept in state.extra
    state.extra.forEach(q => { if (!merged.some(m => m.chapter === q.chapter && qNum(m) === qNum(q))) merged.push(q); });
    order(merged);
  }
  chapters.forEach(c => { c.missing = missingOf(c); });

  /* ---------------- decide: the PDF answer is always the answer ---------------- */
  const keyOf = q => {
    const fromTable = chapters.get(q.chapter)?.keys.get(qNum(q)) || "";
    return { fromTable, key: q.printed_answer || fromTable };
  };
  // solver disagreed with the PDF (or gave no answer): solve again with the PDF answer, for the explanation only
  const redo = merged.filter(q => { const { key } = keyOf(q); return key && (!q.ai || q.ai.answer !== key) && q.explained?.answer !== key; });
  if (redo.length) {
    log(`${redo.length} questions mein Gemini ka answer PDF se alag tha — PDF answer ke saath dobara solve ho rahe hain (sirf explanation ke liye)…`);
    progress({ label: "PDF answer ke saath explanation likh rahe hain…", done: 0, total: 0 });
    await explain(redo, q => keyOf(q).key);
    await saver.now();
  }
  for (const q of merged) {
    const { fromTable, key } = keyOf(q);
    const issues = codeChecks(q);
    if (q.contFail) issues.push(q.contFail);
    if (q.printed_answer && fromTable && q.printed_answer !== fromTable) issues.push(`PDF mein do alag answer: question ke saath ${q.printed_answer}, answer key mein ${fromTable}`);
    const sol = q.ai && q.ai.answer === key ? q.ai : q.explained?.answer === key ? q.explained : null;
    issues.push(...answerChecks(q, key, sol));
    q.key = key; q.issues = issues;
  }

  /* ------------------------------- save ------------------------------- */
  progress({ label: "Saving…", done: 0, total: 0 });
  const subject = meta.subject || mostCommon(state.pages.map(st => st?.subject).filter(s => s && s !== "Other")) || "Other";
  const now = new Date().toISOString();
  merged.forEach((q, i) => { q.seq = i; });
  const saved = merged.filter(q => !q.issues.length), held = merged.filter(q => q.issues.length);
  const toRow = (q, importId) => {
    const c = chapters.get(q.chapter);
    const row = { ...emptyQuestion, subject, chapter_name_en: c?.name_en || fallbackName, chapter_name_hi: c?.name_hi || meta.chapterHi || fallbackName, created_at: now };
    TEXT_FIELDS.forEach(f => { row[f] = clean(q[f]); });
    row.exam_year = q.exam_year; row.correct_option = q.correct_option || "";
    return { ...fixRepeats(row), source_key: crypto.randomUUID(), import_id: importId, seq: q.seq, question_number: q.question_number || "", page: q.page + 1, printed_lang: q.printed_lang,
      diagram: q.diagram || "", option_diagram: q.option_diagram || "", diagram_spec: "", diagram_svg: "" };
  };
  const elapsedMs = (state.elapsedMs || 0) + (performance.now() - started);
  const api = limiterStats(); const apiCalls = (state.apiCalls || 0) + api.calls;
  const failedPages = state.pages.map((st, p) => st?.failed ? { page: p + 1, error: st.error } : null).filter(Boolean);
  const chapterReport = [...chapters.values()].filter(c => merged.some(q => q.chapter === c.key)).map(c => ({
    name_en: c.name_en, name_hi: c.name_hi,
    found: merged.filter(q => q.chapter === c.key).length,
    saved: saved.filter(q => q.chapter === c.key).length,
    review: held.filter(q => q.chapter === c.key).length,
    missing: c.missing, answerKey: c.keys.size
  }));
  let importId;
  await db.transaction("rw", [db.imports, db.questions, db.pending_questions, db.runs], async () => {
    importId = await db.imports.add({ file_name: file.name, file_blob: file, subject, chapter_name_en: chapterReport[0]?.name_en || fallbackName,
      chapter_name_hi: chapterReport[0]?.name_hi || fallbackName, chapters: chapterReport, count: saved.length, held: held.length, created_at: now });
    if (saved.length) await db.questions.bulkAdd(saved.map(q => toRow(q, importId)));
    if (held.length) await db.pending_questions.bulkAdd(held.map(q => ({
      import_id: importId, seq: q.seq, file_name: file.name, created_at: now, question_number: q.question_number || "",
      data: toRow(q, importId), locked: lockedFor(q.printed_lang),
      printed_answer: q.key || "",
      ai_answer: q.solution_short_en || q.solution_short_hi ? q.key : q.ai?.answer || "",
      ai_reason: q.solution_short_en || q.solution_short_hi ? [q.solution_short_en, q.solution_short_hi].filter(Boolean).join(" · ") : q.ai ? [q.ai.solution_en, q.ai.solution_hi].filter(Boolean).join(" · ") : "",
      reasons: q.issues, changes: [], translated: true
    })));
    await db.runs.delete(runId);
  });

  const seconds = Math.round(elapsedMs / 1000);
  log(`✔ ${saved.length} save · ${held.length} Review mein · ${seconds}s · ${apiCalls} API calls${api.rateLimited ? ` (${api.rateLimited}× rate-limit par ruke)` : ""}`);
  return {
    importId, seconds, subject, model, apiCalls, api, pageCount, failedPages, chapters: chapterReport,
    summary: { total: merged.length, saved: saved.length, held: held.length, figures: merged.filter(q => q.diagram || q.option_diagram).length, joined: merged.filter(q => q.joined).length, foundOnRetry: merged.filter(q => q.foundOnRetry).length },
    items: held.map(q => ({ key: q.seq, n: q.question_number || String(q.seq + 1), page: q.page + 1, chapter: chapters.get(q.chapter)?.name_en || "", reasons: q.issues }))
  };
}
const mostCommon = list => { const m = new Map(); list.forEach(x => m.set(x, (m.get(x) || 0) + 1)); return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]; };

// Unfinished runs (stopped, or the tab was closed while running), newest first.
export async function listRuns() {
  return (await db.runs.toArray()).map(({ file_blob, state, ...r }) => r).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}
export const discardRun = id => db.runs.delete(id);

/* ======================= ADMIN: approve a held question ======================= */
// answer = the answer the admin chose; edits = fields the admin changed (text, diagram…). No AI call:
// what the admin typed is saved as it is (only repeated option text is cleaned).
export async function approvePending({ item, answer, edits = {} }) {
  const d = item.data;
  const row = fixRepeats({ ...d, ...edits, correct_option: answer, created_at: new Date().toISOString() });
  delete row.id;
  if (!row.source_key) row.source_key = crypto.randomUUID();
  const id = await db.questions.add(row);
  await db.pending_questions.delete(item.id);
  const im = await db.imports.get(item.import_id);
  if (im) await db.imports.update(im.id, { count: (im.count || 0) + 1, held: Math.max(0, (im.held || 1) - 1) });
  return { id, warnings: TEXT_FIELDS.filter(f => !clean(row[f])).length ? ["Kuch text field abhi bhi khali hain"] : [] };
}

/* ================= ADMIN: "Gemini se theek karo" for a held question ================= */
// Gemini reads that question again from its PDF page (the next page too only when the question continues there), copying
// English and Hindi exactly as printed, then writes the explanation for the PDF answer. The answer is never
// changed: it stays the PDF's (only when the PDF answer was not found before, the re-read printed answer is used).
// Fields the re-read returns empty keep their old text; a figure is cropped only if there was none.
// Updates the held question in place (it stays in Review) and returns its new reasons.
// instruction (optional): what the admin typed under "Prompt dekar theek karo". Gemini then starts from the current
// question and changes what the admin asked for; a figure is cropped again if the instruction is about the figure.
// The answer still stays the PDF's.
const ABOUT_FIGURE = /diagram|daigram|digram|figure|image|photo|crop|circuit|चित्र|आरेख|डायग्राम|फोटो/i;
export async function fixPending({ itemId, key, model = DEFAULT_MODEL, instruction = "" }) {
  const ask = clean(instruction).slice(0, 1000);
  const item = await db.pending_questions.get(itemId);
  if (!item) throw new Error("Ye question ab Review mein nahi hai.");
  const d = item.data;
  const q = { ...d, page: Math.max(0, (Number(d.page) || 1) - 1), printed_lang: d.printed_lang || "both", diagram: d.diagram || "", option_diagram: d.option_diagram || "",
    has_figure: !!d.diagram, options_are_figures: !!d.option_diagram };
  const notes = [];
  let pdfKey = "";
  const recrop = !!ask && ABOUT_FIGURE.test(ask);
  const current = JSON.stringify(Object.fromEntries([...SRC_FIELDS, "exam_year"].map(f => [f, d[f] || ""])));
  const askText = ask ? `\n\nCURRENT QUESTION (JSON, as saved now):\n${current}\n\nADMIN INSTRUCTION (may be in Hindi, English or Hinglish): """${ask}"""\nStart from the CURRENT QUESTION and check it against the page. Do exactly what the admin asks; where it conflicts with the copying rules above, the admin's instruction wins. Return every field the instruction is not about unchanged from the CURRENT QUESTION. printed_answer is always the one printed in the PDF.` : "";
  const im = await db.imports.get(item.import_id);
  if (im?.file_blob && d.page) {
    const blob = im.file_blob instanceof Blob ? im.file_blob : new Blob([im.file_blob]);
    const pdf = await openPdf(new Uint8Array(await blob.arrayBuffer()));
    const p = q.page;
    // one page keeps the upload small (a page of a digital PDF can be 1–2 MB); two pages only when needed
    const reread = async span => {
      const out = await callGemini({ key, model, schema: PAGE_SCHEMA, thinking: "low", parts: [
        { text: span === 2 ? `PAGES ${p + 1}–${p + 2} of ${pdf.pageCount}:` : `PAGE ${p + 1} of ${pdf.pageCount}:` }, ...(await pageParts(pdf, p, p + span)),
        { text: `TASK: Read question ${d.question_number || ""}${d.chapter_name_en ? ` (chapter "${d.chapter_name_en}")` : ""} again, very carefully. It starts on the first page given${span === 2 ? " and continues on the second page" : ""}. Return ONLY that one question, complete: its text and all four options in English and in Hindi exactly as printed, printed answer, exam year and figure. Ignore every other question.\n${PAGE_RULES}${askText}` }] });
      return (out.questions || []).find(x => qNum(x) === qNum(d)) || (out.questions?.length === 1 ? out.questions[0] : null);
    };
    const canTwo = p + 1 < pdf.pageCount;
    let span = canTwo && (item.reasons || []).some(x => /agle page/i.test(x)) ? 2 : 1;
    let r = await reread(span);
    if (canTwo && span === 1 && (!r || r.continues_on_next_page)) { span = 2; r = (await reread(2)) || r; }
    if (r) {
      const n = normalize(r, p, span);
      SRC_FIELDS.forEach(f => { if (n[f]) q[f] = n[f]; });
      q.printed_lang = n.printed_lang;
      if ((ask || !q.exam_year) && n.exam_year) q.exam_year = n.exam_year;
      pdfKey = n.printed_answer;
      if (n.has_figure && (recrop || !q.diagram)) { try { q.diagram = (await pdf.crop(n.figure_page, n.figure_box)) || q.diagram; } catch { notes.push("Figure crop nahi hua"); } }
      if (n.options_are_figures && (recrop || !q.option_diagram)) { try { q.option_diagram = (await pdf.crop(n.figure_page, n.options_box)) || q.option_diagram; } catch { notes.push("Option figures crop nahi hue"); } }
      q.has_figure = !!(q.diagram || n.has_figure); q.options_are_figures = !!(q.option_diagram || n.options_are_figures);
    } else notes.push("PDF page par ye question dobara nahi mila (purana text rakha)");
  } else notes.push("Is question ki PDF ya page nahi mila (sirf explanation dobara likhi)");

  const answer = item.printed_answer || pdfKey; // the PDF's answer, never Gemini's
  let sol = null;
  if (answer) {
    const askExplain = ask ? `\n\nCURRENT EXPLANATION (JSON):\n${JSON.stringify({ solution_en: d.solution_short_en || "", solution_hi: d.solution_short_hi || "" })}\n\nADMIN INSTRUCTION (may be in Hindi, English or Hinglish): """${ask}"""\nFollow what it says about the explanation (length, style, what to add or correct). If it is not about the explanation, return the current explanation unchanged when it is complete in both languages and reaches correct_option. correct_option never changes.` : "";
    const payload = [{ index: 0, has_figure: !!(q.diagram || q.option_diagram), ...sourceView(q), correct_option: answer }];
    const figs = [...(q.diagram ? [{ text: "FIGURE for index 0:" }, imgPart(q.diagram)] : []), ...(q.option_diagram ? [{ text: "OPTION FIGURES (A)–(D) for index 0:" }, imgPart(q.option_diagram)] : [])];
    const r = await callGemini({ key, model, schema: EXPLAIN_SCHEMA, thinking: "low", parts: [{ text: `QUESTIONS (JSON):\n${JSON.stringify(payload)}` }, ...figs, { text: EXPLAIN_RULES + askExplain }] });
    const a = (r?.answers || [])[0];
    if (a) sol = { answer, solution_en: clean(a.solution_en), solution_hi: clean(a.solution_hi) };
  }
  const fixed = fixRepeats(q);
  const reasons = [...codeChecks(fixed), ...answerChecks(fixed, answer, sol), ...notes,
    ...(item.reasons || []).filter(r => /do alag answer/.test(r))]; // a conflict inside the PDF stays for you to decide
  const data = { ...d };
  [...TEXT_FIELDS, "exam_year", "correct_option", "printed_lang", "diagram", "option_diagram"].forEach(f => { data[f] = fixed[f] ?? data[f]; });
  if (data.diagram !== d.diagram) { data.diagram_svg = ""; data.diagram_spec = ""; }
  await db.pending_questions.update(itemId, {
    data, reasons, printed_answer: answer || "", locked: lockedFor(fixed.printed_lang),
    ai_answer: sol ? answer : item.ai_answer || "", ai_reason: sol ? [fixed.solution_short_en, fixed.solution_short_hi].filter(Boolean).join(" · ") : item.ai_reason || "",
    fixed_at: new Date().toISOString()
  });
  return { reasons, answer };
}
