/*
 * "Supabase mein bhejo": copies the local question bank (fake Supabase, IndexedDB) to the real Supabase.
 *
 * Path: this app → local proxy /api/learniq → your Vercel site /api/learniq → Supabase.
 * The Supabase URL and key live only in Vercel. The app sends the Vercel ADMIN_PASSWORD with each request.
 *
 * Only questions that are new or changed since the last send go out (a hash of what was sent is kept on the
 * local row). Every question gets a fixed source_key, so sending again updates the same Supabase row.
 * Questions still in Review are never sent. Deleting a question here does NOT delete it in Supabase.
 */
import { db, sortQuestions } from "./db.js";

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

export const checkSupabase = password => call({ action: "check", password });

// Rows that are new or changed since the last send.
export async function unsentQuestions() {
  const [rows, imports] = await Promise.all([db.questions.toArray(), db.imports.toArray()]);
  const files = new Map(imports.map(im => [im.id, im.file_name]));
  const out = [];
  for (const q of sortQuestions(rows)) {
    if (!q.source_key) { q.source_key = newKey(); await db.questions.update(q.id, { source_key: q.source_key }); }
    const remote = toRemote(q, files.get(q.import_id));
    const json = JSON.stringify(remote);
    const hash = await hashOf(json);
    if (hash !== q.synced_hash) out.push({ id: q.id, remote, json, hash });
  }
  return out;
}

// onProgress({ done, total }) after each batch. Stops at the first failed batch; what was sent stays sent.
export async function sendToSupabase({ password, onProgress = () => {} }) {
  const todo = await unsentQuestions();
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
    const r = await call({ action: "save", password, rows: batch.map(b => b.remote) });
    const urls = new Map((r.saved || []).map(s => [s.source_key, s]));
    const at = new Date().toISOString();
    await db.transaction("rw", db.questions, async () => {
      for (const b of batch) {
        const u = urls.get(b.remote.source_key) || {};
        await db.questions.update(b.id, { synced_hash: b.hash, synced_at: at, diagram_url: u.diagram_url || "", option_diagram_url: u.option_diagram_url || "" });
      }
    });
    sent += batch.length;
    onProgress({ done: sent, total });
  }
  return { sent, total };
}
