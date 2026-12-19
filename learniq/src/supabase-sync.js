/*
 * "Supabase mein bhejo": copies the local question bank (fake Supabase, IndexedDB) to the real Supabase.
 *
 * Path: this app → local proxy /api/learniq → your Vercel site /api/learniq → Supabase.
 * The Supabase URL and key live only in Vercel. The app sends the Vercel ADMIN_PASSWORD with each request.
 *
 * Before sending, the admin chooses the class (10 / 12) and the kind (target), which together pick the table:
 *   class 12 + "questions" → public.class_12_questions      class 12 + "pyq" → public.class_12_pyq_questions
 *   class 10 + "questions" → public.class_10_questions      class 10 + "pyq" → public.class_10_pyq_questions
 *   (exam_year only as printed with the question in the PDF; none → left empty, never guessed)
 * and confirms subject / chapter per group (one group = one PDF + chapter), pre-filled from the PDF.
 *
 * Only questions never sent TO THAT TABLE go out (a hash per table is kept on the local row). One already sent goes
 * again only when the admin picks it under "Add again" (again = Set of ids), even if it was edited here since. Every question has a fixed source_key, so sending again updates the same Supabase row.
 * Rows deleted in Supabase itself are not noticed here: "Add again" is the way to send those too.
 * Questions still in Review are never sent. Deleting a question here does NOT delete it in Supabase.
 */
import { db, sortQuestions } from "./db.js";

export const TARGETS = { questions: "Questions", pyq: "PYQ" };
export const CLASSES = { "10": "10th", "12": "12th" };
export const tableOf = (target, cls) => `class_${cls}_${target === "pyq" ? "pyq_questions" : "questions"}`;
const MAX_BATCH_BYTES = 3_000_000; // Vercel accepts up to 4.5 MB per request
const MAX_BATCH_ROWS = 20;
const SENT_FIELDS = ["subject", "chapter_name_en", "chapter_name_hi", "question_text_en", "question_text_hi",
  "option_a_en", "option_a_hi", "option_b_en", "option_b_hi", "option_c_en", "option_c_hi", "option_d_en", "option_d_hi",
  "correct_option", "solution_short_en", "solution_short_hi", "exam_year", "question_number"];

const newKey = () => (crypto.randomUUID ? crypto.randomUUID()
  : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

async function hashOf(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const parseSpec = s => { if (!s) return null; if (typeof s === "object") return s; try { return JSON.parse(s); } catch { return null; } };
// "NEET 2019", "AIPMT-2014", "2019.pdf" → 2019; nothing found → null
export const yearOf = s => { const m = String(s || "").match(/(?<!\d)(19[5-9]\d|20\d\d)(?!\d)/); return m ? Number(m[1]) : null; };
// what was last sent to this table. Older sends were recorded as "questions" / "pyq": those tables are now class 12.
const sentHash = (q, table) => q.synced?.[table]
  ?? (table === "class_12_questions" ? q.synced?.questions ?? q.synced_hash : table === "class_12_pyq_questions" ? q.synced?.pyq : undefined);

// What one local row looks like in Supabase (images still as data URLs; the server uploads them).
export function toRemote(q, fileName) {
  const out = Object.fromEntries(SENT_FIELDS.map(f => [f, String(q[f] ?? "")]));
  out.source_key = q.source_key;
  out.source_file = fileName || "";
  out.source_page = Number.isInteger(q.page) ? q.page : null;
  out.diagram = q.diagram || "";
  out.option_diagram = q.option_diagram || "";
  out.diagram_svg = q.diagram_svg || "";
  out.diagram_spec = q.diagram_svg ? parseSpec(q.diagram_spec) : null; // only an approved clean version
  return out;
}

async function call(body) {
  const res = await fetch("/api/learniq", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = typeof json.error === "string" ? json.error : json.error?.message;
    throw new Error(msg || `Server error ${res.status}`);
  }
  return json;
}

export const checkSupabase = (password, target, cls) => call({ action: "check", password, target, class_level: cls });

// Every local row with what would be sent. sent = this table already got it; changed = edited here since then.
async function rowsFor(table) {
  const [rows, imports] = await Promise.all([db.questions.toArray(), db.imports.toArray()]);
  const files = new Map(imports.map(im => [im.id, im.file_name]));
  const out = [];
  for (const q of sortQuestions(rows)) {
    if (!q.source_key) { q.source_key = newKey(); await db.questions.update(q.id, { source_key: q.source_key }); }
    const remote = toRemote(q, files.get(q.import_id));
    const json = JSON.stringify(remote);
    const hash = await hashOf(json);
    out.push({ id: q.id, q, remote, json, hash, file: files.get(q.import_id) || "", sent: !!sentHash(q, table), changed: hash !== sentHash(q, table) });
  }
  return out;
}
// Rows never sent to this table (table = tableOf(target, cls)), plus those in `again`.
export const unsentQuestions = async (table, again = new Set()) => (await rowsFor(table)).filter(it => !it.sent || again.has(it.id));

const groupKey = it => [it.q.import_id ?? "", it.q.subject, it.q.chapter_name_en, it.q.chapter_name_hi].join("\u0001");
// Already sent to this table, per PDF + chapter, for "Add again".
export async function sentGroups(target, cls) {
  const groups = new Map();
  for (const it of (await rowsFor(tableOf(target, cls))).filter(x => x.sent)) {
    const k = groupKey(it);
    if (!groups.has(k)) groups.set(k, { key: k, file: it.file, chapter: it.q.chapter_name_en || "", items: [] });
    groups.get(k).items.push({ id: it.id, n: it.q.question_number || String(it.id), changed: it.changed });
  }
  return [...groups.values()];
}

// Groups to confirm before sending: one per PDF + subject + chapter, pre-filled with what was read from the PDF.
// noYearIds = questions with no year printed with them (their exam_year stays empty).
export async function groupsToConfirm(target, cls, again) {
  const groups = new Map();
  for (const it of await unsentQuestions(tableOf(target, cls), again)) {
    const k = groupKey(it);
    if (!groups.has(k)) groups.set(k, { key: k, ids: [], noYearIds: [], file: it.file, subject: it.q.subject || "",
      chapter_name_en: it.q.chapter_name_en || "", chapter_name_hi: it.q.chapter_name_hi || "", noAnswer: 0 });
    const g = groups.get(k);
    g.ids.push(it.id);
    if (!yearOf(it.q.exam_year)) g.noYearIds.push(it.id);
    if (!/^[ABCD]$/.test(it.q.correct_option || "")) g.noAnswer++;
  }
  return [...groups.values()];
}

// Problems that stop the send (shown to the admin before anything is saved).
export function confirmProblems(groups, target) {
  const out = [];
  groups.forEach((g, i) => {
    const name = `${g.file || "PDF"} · ${g.chapter_name_en || "chapter?"}`;
    if (!g.subject.trim()) out.push(`${name}: subject likho`);
    if (target === "questions" && (!g.chapter_name_en.trim() || !g.chapter_name_hi.trim())) out.push(`${name}: chapter ka naam English aur Hindi dono mein likho`);
    if (g.noAnswer) out.push(`${name}: ${g.noAnswer} questions ka correct option (A/B/C/D) khali hai — Question Bank mein Edit karke bharo`);
  });
  return out;
}

// Write the confirmed subject / chapter to the local rows. The year is never filled in: only the PDF's own.
export async function applyConfirmed(groups, target) {
  await db.transaction("rw", db.questions, async () => {
    for (const g of groups) {
      const patch = { subject: g.subject.trim(), chapter_name_en: g.chapter_name_en.trim(), chapter_name_hi: g.chapter_name_hi.trim() };
      for (const id of g.ids) await db.questions.update(id, patch);
    }
  });
}

// onProgress({ done, total }) after each batch. Stops at the first failed batch; what was sent stays sent.
export async function sendToSupabase({ password, target, cls, again, onProgress = () => {} }) {
  if (!TARGETS[target]) throw new Error("Pehle chuno: Questions ya PYQ");
  if (!CLASSES[cls]) throw new Error("Pehle chuno: 10th ya 12th");
  const table = tableOf(target, cls);
  const todo = await unsentQuestions(table, again);
  const total = todo.length;
  if (!total) return { sent: 0, total: 0 };

  const batches = []; let cur = [], size = 0;
  for (const it of todo) {
    if (it.json.length > MAX_BATCH_BYTES) throw new Error(`Question ${it.remote.question_number || it.id} ki images bahut badi hain (3 MB se zyada) — figure chhota re-crop karo.`);
    if (cur.length && (cur.length >= MAX_BATCH_ROWS || size + it.json.length > MAX_BATCH_BYTES)) { batches.push(cur); cur = []; size = 0; }
    cur.push(it); size += it.json.length;
  }
  if (cur.length) batches.push(cur);

  let sent = 0;
  onProgress({ done: 0, total });
  for (const batch of batches) {
    const r = await call({ action: "save", password, target, class_level: cls, rows: batch.map(b => b.remote) });
    const urls = new Map((r.saved || []).map(s => [s.source_key, s]));
    const at = new Date().toISOString();
    await db.transaction("rw", db.questions, async () => {
      for (const b of batch) {
        const u = urls.get(b.remote.source_key) || {};
        const cur = (await db.questions.get(b.id)) || {};
        await db.questions.update(b.id, { synced: { ...(cur.synced || {}), [table]: b.hash }, synced_at: at,
          diagram_url: u.diagram_url || "", option_diagram_url: u.option_diagram_url || "" });
      }
    });
    sent += batch.length;
    onProgress({ done: sent, total });
  }
  return { sent, total };
}
