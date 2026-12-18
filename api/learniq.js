// Learniq → real Supabase. The Learniq app (learniq/ folder, runs on your computer) sends approved questions here,
// and this function saves them. It uses env vars this Vercel project already has:
//   SUPABASE_URL, SUPABASE_SERVICE_KEY, ADMIN_PASSWORD
// Optional: LEARNIQ_BUCKET (default "question-diagrams").
//
// The table comes from class_level (10 / 12) and target:
//   target "questions" → class_<10|12>_questions      (exam_year as printed with the question, '' when none, solution in solution_short_en/hi)
//   target "pyq"       → class_<10|12>_pyq_questions  (exam_year text: the year printed with the question, '' when none, question_type 'objective', solution in answer_text_en/hi)
//
// Diagrams are stored as image FILES in Supabase Storage; the table row keeps only their public URL.
// A row is matched by source_key (a fixed id the app gives each question), so pressing the button again
// updates the same row instead of making a copy.
//
// This file does not import lib/core.js and changes nothing in the channel-sync code.
import crypto from 'node:crypto';

const tableOf = (target, cls) => `class_${cls}_${target === 'pyq' ? 'pyq_questions' : 'questions'}`;
const BUCKET = process.env.LEARNIQ_BUCKET || 'question-diagrams';
const MAX_ROWS = 25;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_SVG_CHARS = 300000;

const TEXT_COLS = [
  'subject', 'chapter_name_en', 'chapter_name_hi',
  'question_text_en', 'question_text_hi',
  'option_a_en', 'option_a_hi', 'option_b_en', 'option_b_hi',
  'option_c_en', 'option_c_hi', 'option_d_en', 'option_d_hi',
  'question_number', 'source_file',
];
const CHECK_COLS = {
  questions: 'source_key,diagram_url,option_diagram_url,diagram_svg,diagram_spec,source_page,source_file,question_number,solution_short_en',
  pyq: 'source_key,diagram_url,option_diagram_url,diagram_svg,diagram_spec,source_page,source_file,question_number,chapter_name_en,chapter_name_hi,answer_text_en,question_type',
};
const yearOf = (s) => { const m = String(s || '').match(/(?<!\d)(19[5-9]\d|20\d\d)(?!\d)/); return m ? Number(m[1]) : null; };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

class UserError extends Error {}

const sha = (s) => crypto.createHash('sha256').update(String(s ?? '')).digest();
const passwordOk = (given) => crypto.timingSafeEqual(sha(given), sha(process.env.ADMIN_PASSWORD));
const clean = (s, max = 20000) => String(s ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').slice(0, max);

function env() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const key = (process.env.SUPABASE_SERVICE_KEY || '').trim();
  const missing = [!url && 'SUPABASE_URL', !key && 'SUPABASE_SERVICE_KEY'].filter(Boolean);
  if (missing.length) throw new UserError(`Vercel me ye variables set nahi hain: ${missing.join(', ')} (Settings -> Environment Variables, phir Redeploy).`);
  return { url, key };
}

function headers(sb, extra = {}) {
  const h = { apikey: sb.key, ...extra };
  if (sb.key.startsWith('eyJ')) h.Authorization = `Bearer ${sb.key}`; // old JWT-style keys also need this header
  return h;
}

async function sbFail(what, res) {
  const text = (await res.text()).slice(0, 300);
  let hint = '';
  if (/does not exist|PGRST20[45]|Could not find/i.test(text)) hint = ' — Supabase SQL Editor me learniq/supabase/schema.sql chalao.';
  if (/Bucket not found/i.test(text)) hint = ` — Storage bucket "${BUCKET}" nahi hai: learniq/supabase/schema.sql chalao.`;
  return new UserError(`${what} fail: HTTP ${res.status} ${text}${hint}`);
}

// data:image/jpeg;base64,... → file in Storage → public URL. An http(s) URL is kept as it is. "" stays "".
async function storeImage(sb, value, sourceKey, name) {
  const v = String(value || '');
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v.slice(0, 2000);
  const m = v.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new UserError(`${name}: image ka format samajh nahi aaya`);
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) throw new UserError(`${name}: image 3 MB se badi hai`);
  // the file name carries a short hash, so a re-cropped figure gets a new URL (no stale cached image)
  const path = `${sourceKey}/${name}-${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12)}.${MIME_EXT[m[1]]}`;
  const res = await fetch(`${sb.url}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: headers(sb, { 'Content-Type': m[1], 'x-upsert': 'true', 'cache-control': 'max-age=31536000' }),
    body: bytes,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw await sbFail(`Image upload (${name})`, res);
  return `${sb.url}/storage/v1/object/public/${BUCKET}/${path}`;
}

// Checked for every row BEFORE any image is uploaded, so a bad row leaves nothing half-saved.
function checkRow(r, target) {
  const label = `Q${clean(r?.question_number, 20) || '?'}`;
  if (!UUID.test(String(r?.source_key || ''))) throw new UserError(`${label}: source_key galat hai`);
  if (!/^[ABCD]$/.test(r.correct_option)) throw new UserError(`${label}: correct option A/B/C/D nahi hai`);
  if (!clean(r.subject).trim()) throw new UserError(`${label}: subject khali hai`);
}

async function toDbRow(sb, r, target) {
  const key = String(r.source_key);
  const row = { source_key: key };
  for (const c of TEXT_COLS) row[c] = clean(r[c]);
  row.correct_option = r.correct_option;
  if (target === 'pyq') {
    row.exam_year = yearOf(r.exam_year) ? String(yearOf(r.exam_year)) : ''; // no year with the question → left empty
    row.question_type = 'objective';
    row.answer_text_en = clean(r.solution_short_en);
    row.answer_text_hi = clean(r.solution_short_hi);
  } else {
    row.exam_year = clean(r.exam_year, 100); // no year with the question → left empty
    row.solution_short_en = clean(r.solution_short_en);
    row.solution_short_hi = clean(r.solution_short_hi);
  }
  row.source_page = Number.isInteger(r.source_page) ? r.source_page : null;
  row.diagram_url = await storeImage(sb, r.diagram, key, 'diagram');
  row.option_diagram_url = await storeImage(sb, r.option_diagram, key, 'options');
  row.diagram_svg = clean(r.diagram_svg, MAX_SVG_CHARS);
  row.diagram_spec = r.diagram_spec && typeof r.diagram_spec === 'object' ? r.diagram_spec : null;
  return row;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Sirf POST allowed hai.' });

  if ((process.env.ADMIN_PASSWORD || '').length < 8) {
    return res.status(500).json({ error: 'Vercel me ADMIN_PASSWORD set nahi hai (kam se kam 8 akshar).' });
  }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  if (!passwordOk(body.password)) {
    await new Promise((r) => setTimeout(r, 800));
    return res.status(401).json({ error: 'Password galat hai (Vercel wala ADMIN_PASSWORD).' });
  }

  try {
    const sb = env();
    const target = body.target === 'pyq' ? 'pyq' : body.target === 'questions' ? 'questions' : null;
    if (!target) throw new UserError('Table chuno: Questions ya PYQ.');
    const cls = ['10', '12'].includes(String(body.class_level)) ? String(body.class_level) : null;
    if (!cls) throw new UserError('Class chuno: 10th ya 12th.');
    const TABLE = tableOf(target, cls);

    // Is the table there with the columns we need?
    if (body.action === 'check') {
      const r = await fetch(`${sb.url}/rest/v1/${TABLE}?select=${CHECK_COLS[target]}&limit=1`,
        { headers: headers(sb), signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw await sbFail(`Table "${TABLE}" check`, r);
      return res.status(200).json({ ok: true, table: TABLE, bucket: BUCKET, target });
    }

    if (body.action === 'save') {
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) return res.status(400).json({ error: 'Koi question nahi bheja.' });
      if (rows.length > MAX_ROWS) return res.status(400).json({ error: `Ek baar me ${MAX_ROWS} se zyada questions nahi.` });

      rows.forEach((r) => checkRow(r, target));
      const dbRows = await Promise.all(rows.map((r) => toDbRow(sb, r, target))); // images upload in parallel (60 s limit)
      const up = await fetch(`${sb.url}/rest/v1/${TABLE}?on_conflict=source_key`, {
        method: 'POST',
        headers: headers(sb, { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify(dbRows),
        signal: AbortSignal.timeout(20000),
      });
      if (!up.ok) throw await sbFail(`Table "${TABLE}" save`, up);
      return res.status(200).json({
        ok: true,
        saved: dbRows.map((r) => ({ source_key: r.source_key, diagram_url: r.diagram_url, option_diagram_url: r.option_diagram_url })),
      });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    const known = e instanceof UserError;
    return res.status(known ? 400 : 500).json({ error: known ? e.message : 'Server error: ' + (e?.message || 'unknown') });
  }
}
