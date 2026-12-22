/*
 * "Import JSON": questions from a .json file → the local database (IndexedDB). From there they go to Supabase with the
 * same "Supabase mein bhejo" button as PDF questions. Nothing here talks to Supabase.
 *   readJson(text)            — parse and check the file; throws a Hinglish error, saves nothing
 *   prepareJson(parsed)       — { items, … } with the reasons each question must go to Review (code only, no Gemini)
 *   saveJson(prepared, …)     — optional blind answer check, then one import row + questions / pending_questions
 * The answer in the file is never changed: a different answer from Gemini only sends the question to Review.
 */
import { db, emptyQuestion } from "./db.js";
import { parseModelJson, mathProblem } from "./math.js";
import { cleanYear } from "./hindi.js";
import { fixRepeats, codeChecks, blindSolve, nameOptionFigures, clean, lockedFor, SRC_FIELDS, DIAGRAM_REASON, NEEDS_DIAGRAM, BAD_IMAGE } from "./pipeline.js";

const MAX_IMAGE_BYTES = 1024 * 1024;
const IMAGES = ["diagram", "option_diagram"];
const str = v => (v === null || v === undefined ? "" : String(v));

export function readJson(text) {
  const raw = String(text ?? "").replace(/^\uFEFF/, "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!raw) throw new Error("File khali hai.");
  let j;
  try { j = parseModelJson(raw); }
  catch (e) { throw new Error(`Ye JSON file sahi nahi hai, padhi nahi gayi. Comma, quote (") ya bracket check karo. (${String(e.message).slice(0, 120)})`); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error('File ka format galat hai: sabse bahar { "subject": …, "questions": [ … ] } hona chahiye.');
  if (!Array.isArray(j.questions)) throw new Error('File mein "questions" ki list nahi mili.');
  if (!j.questions.length) throw new Error('"questions" ki list khali hai.');
  const bad = j.questions.findIndex(q => !q || typeof q !== "object" || Array.isArray(q));
  if (bad >= 0) throw new Error(`"questions" mein ${bad + 1} number wali entry question nahi hai.`);
  const odd = j.questions.findIndex(q => Object.values(q).some(v => v && typeof v === "object"));
  if (odd >= 0) throw new Error(`Question ${str(j.questions[odd].question_number) || odd + 1}: har field mein sirf text hona chahiye, list ya object nahi.`);
  if (!j.questions.some(q => clean(q.question_text_en) || clean(q.question_text_hi))) throw new Error('Kisi bhi question mein "question_text_en" ya "question_text_hi" nahi mila. Field ke naam check karo.');
  return { subject: clean(j.subject), chapter_name_en: clean(j.chapter_name_en), chapter_name_hi: clean(j.chapter_name_hi), questions: j.questions };
}

// A webp / png / jpeg data URL under 1 MB that the browser can really open → the URL; else "" (null = nothing was given)
export async function checkImage(value) {
  const v = str(value).trim();
  if (!v) return null;
  const m = v.replace(/\s+/g, "").match(/^data:image\/(webp|png|jpe?g);base64,([A-Za-z0-9+/]+={0,2})$/i);
  if (!m) return "";
  const url = `data:image/${m[1].toLowerCase().replace("jpg", "jpeg")};base64,${m[2]}`;
  try {
    const bytes = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
    if (bytes.length >= MAX_IMAGE_BYTES) return "";
    if (typeof createImageBitmap === "function") (await createImageBitmap(new Blob([bytes], { type: url.slice(5, url.indexOf(";")) }))).close?.();
    return url;
  } catch { return ""; }
}

// two texts are the same question if the text and the four options match, in English or in Hindi
const flat = s => clean(s).toLowerCase().replace(/[\s.,;:()'"`?।]/g, "");
const keysOf = q => ["en", "hi"].filter(l => flat(q[`question_text_${l}`])).map(l => l + "\u0001" + [`question_text_${l}`, ...["a", "b", "c", "d"].map(k => `option_${k}_${l}`)].map(f => flat(q[f])).join("\u0001"));
async function findRepeats(items) {
  const [saved, held] = await Promise.all([db.questions.toArray(), db.pending_questions.toArray()]);
  const known = new Set([...saved, ...held.map(p => p.data || {})].flatMap(keysOf)), inFile = new Set();
  for (const it of items) {
    const keys = keysOf(it.q);
    it.repeat = keys.some(k => known.has(k)) ? "Ye question pehle se local database mein hai" : keys.some(k => inFile.has(k)) ? "Ye question isi JSON file mein do baar hai" : "";
    keys.forEach(k => inFile.add(k));
  }
}
const reasonsOf = it => [...it.reasons, ...(it.repeat ? [it.repeat] : [])];

export async function prepareJson(parsed) {
  const items = [];
  for (const r of parsed.questions) {
    const q = { question_number: clean(r.question_number), page: 0 }, reasons = [];
    [...SRC_FIELDS, "solution_short_en", "solution_short_hi"].forEach(f => { q[f] = clean(r[f]); });
    q.exam_year = cleanYear(clean(r.exam_year));
    let broken = false;
    for (const f of IMAGES) { const url = await checkImage(r[f]); q[f] = url || ""; if (url === "") broken = true; }
    q.printed_lang = q.question_text_en && q.question_text_hi ? "both" : q.question_text_hi ? "hi" : "en";
    nameOptionFigures(q);
    Object.assign(q, fixRepeats(q)); // also puts formulas in order (fixMath)
    const ans = str(r.correct_option).trim().toUpperCase().match(/^\(?([ABCD])\)?\.?$/)?.[1] || "";
    const wantsFigure = r.needs_diagram === true || /^(true|yes|1)$/i.test(str(r.needs_diagram).trim());
    if (!ans) reasons.push(`Answer A/B/C/D nahi hai${str(r.correct_option).trim() ? ` (file mein "${str(r.correct_option).trim().slice(0, 30)}")` : " (khali hai)"}`);
    reasons.push(...codeChecks(q));
    if (!q.solution_short_en && !q.solution_short_hi) reasons.push("Explanation nahi hai");
    else if (!q.solution_short_en || !q.solution_short_hi) reasons.push(`Explanation ${q.solution_short_en ? "Hindi" : "English"} mein nahi hai`);
    const math = [q.solution_short_en, q.solution_short_hi].map(mathProblem).filter(Boolean);
    if (math.length) reasons.push(`Explanation mein formula theek nahi (${math.join("; ")})`);
    if (broken) reasons.push(BAD_IMAGE);
    const hasFigure = !!(q.diagram || q.option_diagram);
    if (hasFigure) reasons.push(DIAGRAM_REASON);
    if (wantsFigure && !hasFigure) reasons.push(NEEDS_DIAGRAM);
    items.push({ q, ans, reasons, noFigure: !hasFigure && (wantsFigure || broken) });
  }
  await findRepeats(items);
  const review = items.filter(it => reasonsOf(it).length).length;
  return { ...parsed, questions: undefined, items, total: items.length, review, clean: items.length - review };
}

export async function saveJson({ prepared, fileName, check, key, model, log = () => {}, progress = () => {} }) {
  const { items } = prepared;
  if (check) {
    // without its figure a question cannot be solved fairly, so it is not asked
    const ask = items.filter(it => !it.noFigure && (it.q.question_text_en || it.q.question_text_hi)).map(it => it.q);
    items.forEach(it => { delete it.q.ai; });
    progress({ done: 0, total: ask.length });
    await blindSolve(ask, { key, model, log, label: "JSON", onBatch: done => progress({ done, total: ask.length }) })
      .catch(err => log(`Answer check ruk gaya: ${String(err.message).slice(0, 160)}`)); // what was not answered goes to Review
  }
  await findRepeats(items); // the database may have changed since the preview
  const now = new Date().toISOString();
  const rows = items.map((it, seq) => {
    const { ai, ...q } = it.q, reasons = reasonsOf(it);
    if (check && !ai) reasons.push("Answer check nahi hua");
    else if (check && it.ans && ai.answer !== it.ans) reasons.push(`JSON ka answer ${it.ans}, Gemini ka ${ai.answer} - check karo`);
    else if (check && !it.ans) reasons.push(`Gemini ka answer ${ai.answer} hai - khud check karke chuno`);
    const row = { ...emptyQuestion, subject: prepared.subject, chapter_name_en: prepared.chapter_name_en, chapter_name_hi: prepared.chapter_name_hi,
      ...Object.fromEntries([...SRC_FIELDS, "solution_short_en", "solution_short_hi", "exam_year", "question_number", "printed_lang", ...IMAGES].map(f => [f, q[f] || ""])),
      correct_option: it.ans, diagram_spec: "", diagram_svg: "", source_key: crypto.randomUUID(), seq, created_at: now };
    return { row, reasons, ai, ans: it.ans };
  });
  const saved = rows.filter(r => !r.reasons.length), held = rows.filter(r => r.reasons.length);
  await db.transaction("rw", [db.imports, db.questions, db.pending_questions], async () => {
    const import_id = await db.imports.add({ file_name: fileName, subject: prepared.subject, chapter_name_en: prepared.chapter_name_en, chapter_name_hi: prepared.chapter_name_hi,
      chapters: [], count: saved.length, held: held.length, created_at: now });
    if (saved.length) await db.questions.bulkAdd(saved.map(({ row }) => ({ ...row, import_id })));
    if (held.length) await db.pending_questions.bulkAdd(held.map(({ row, reasons, ai, ans }) => {
      const other = ai && ans && ai.answer !== ans; // show why Gemini chose another option
      return { import_id, seq: row.seq, file_name: fileName, created_at: now, question_number: row.question_number, data: { ...row, import_id }, locked: lockedFor(row.printed_lang), printed_answer: ans, solver_answer: ai?.answer || "",
        ai_answer: ans ? ai?.answer || "" : "", // no answer in the file: Gemini's is only named in the reasons, never chosen for you
        ai_reason: (other ? [ai.solution_en, ai.solution_hi] : [row.solution_short_en, row.solution_short_hi]).filter(Boolean).join(" · "), reasons, changes: [], translated: true };
    }));
  });
  return { saved: saved.length, held: held.length, total: rows.length };
}
