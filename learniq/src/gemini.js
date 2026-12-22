/*
 * Gemini calls. They go through the local proxy (/api/gemini/…, see server/api-proxy.js), so the API key stays in .env
 * on this computer. A key typed in the app is only a local-testing fallback.
 *
 * One shared limit for every call: requests per minute per model, at most `maxInFlight` at once, and a 429 pauses that
 * model for everyone (Gemini's retryDelay, else a growing backoff). Daily quota used up, no connection or a bad key
 * stop the whole run with a FatalError (the run is saved and can be resumed).
 */
import { parseModelJson } from "./math.js";

const GEMINI = "/api/gemini/v1beta";
// Online (Vercel, behind the login) the server function takes the model as ?model=… ; set once from /api/status.
let online = false;
export const setOnline = v => { online = !!v; };
export const isOnline = () => online;
const geminiUrl = model => (online ? `/api/gemini?model=${encodeURIComponent(model)}` : `${GEMINI}/models/${encodeURIComponent(model)}:generateContent`);

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export class FatalError extends Error {
  constructor(message, kind) { super(message); this.fatal = true; this.kind = kind; }
}

/* ------------------------------ shared limit ------------------------------ */
const L = { rpm: 10, maxInFlight: 4, windows: new Map(), pausedUntil: new Map(), inFlight: 0, stopped: null, stats: { calls: 0, rateLimited: 0, retries: 0 } };
export function configureLimiter({ rpm, maxInFlight } = {}) {
  if (rpm > 0) L.rpm = rpm;
  if (maxInFlight > 0) L.maxInFlight = maxInFlight;
}
export const limits = () => ({ rpm: L.rpm, maxInFlight: L.maxInFlight });
export function resetLimiter() { L.stopped = null; L.pausedUntil.clear(); L.stats = { calls: 0, rateLimited: 0, retries: 0 }; }
export function stopAll(err) { L.stopped ||= err; }
// A new admin action (Review fix, clean diagram) after an earlier failure: forget that failure. Not during a run.
export function clearStop() { L.stopped = null; }
export const limiterStats = () => ({ ...L.stats });

async function acquire(model) {
  for (;;) {
    if (L.stopped) throw L.stopped;
    const now = Date.now();
    const pause = L.pausedUntil.get(model) || 0;
    if (now < pause) { await sleep(Math.min(pause - now, 1000)); continue; }
    const w = (L.windows.get(model) || []).filter(t => now - t < 60000);
    L.windows.set(model, w);
    if (L.inFlight < L.maxInFlight && w.length < L.rpm) { w.push(now); L.inFlight++; L.stats.calls++; return; }
    await sleep(w.length >= L.rpm ? Math.max(50, Math.min(1000, 60000 - (now - w[0]) + 20)) : 200);
  }
}
const release = () => { L.inFlight = Math.max(0, L.inFlight - 1); };
const pauseModel = (model, ms) => L.pausedUntil.set(model, Math.max(L.pausedUntil.get(model) || 0, Date.now() + ms));

function parseError(raw) {
  let msg = raw, retryDelay = 0, daily = false;
  try {
    const j = JSON.parse(raw);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    msg = (typeof e === "string" ? e : e?.message) || raw;
    for (const d of e?.details || []) {
      if (d.retryDelay) retryDelay = parseFloat(d.retryDelay) * 1000;
      for (const v of d.violations || []) if (/PerDay/i.test(v.quotaId || "")) daily = true;
    }
  } catch {}
  if (/quota/i.test(msg) && /per ?day|daily/i.test(msg)) daily = true;
  if (/limit: 0\b/.test(msg)) daily = false; // this model has no free quota at all: not a "come back tomorrow"
  return { msg: String(msg), retryDelay, daily };
}

async function post(model, body, key) {
  const dead = (message, kind) => { const e = new FatalError(message, kind); stopAll(e); throw e; };
  let net = 0, rl = 0, srv = 0;
  for (;;) {
    await acquire(model);
    let res, raw;
    try {
      res = await fetch(geminiUrl(model), {
        method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "x-user-key": key } : {}) }, body
      });
      raw = await res.text();
    } catch (e) {
      release();
      if (L.stopped) throw L.stopped;
      if (++net <= 4) { L.stats.retries++; await sleep(2000 * net); continue; }
      dead(`Internet / server se connection nahi ho raha (${e.message}). Connection theek karke Resume karo.`, "network");
    }
    release();
    if (res.ok) return raw;
    const { msg, retryDelay, daily } = parseError(raw);
    if (res.status === 429) {
      if (daily) dead(`Free tier ki aaj ki limit khatam (${model}). Kal Resume karo, ya doosra model / key lagao. [${msg.slice(0, 140)}]`, "daily_quota");
      if (!/limit: 0\b/.test(msg) && ++rl <= 8) {
        L.stats.rateLimited++;
        pauseModel(model, retryDelay || Math.min(60000, 5000 * 2 ** (rl - 1)) + Math.random() * 1000);
        continue;
      }
    }
    if (res.status === 502 && /Proxy error/i.test(msg)) {
      if (++net <= 4) { L.stats.retries++; await sleep(2000 * net); continue; }
      dead(`Gemini tak pahunch nahi pa rahe: ${msg.slice(0, 160)}. Connection theek karke Resume karo.`, "network");
    }
    if ([500, 502, 503, 504].includes(res.status) && ++srv <= 5) { L.stats.retries++; await sleep(4000 * srv); continue; }
    if (res.status === 401 && /login/i.test(msg)) dead(msg, "auth");
    if (res.status === 413) { const err = new Error("Ye request Vercel ki 4.5 MB limit se badi hai. Is PDF ko computer wale app (localhost) se chalao, ya chhota karo."); err.status = 413; throw err; }
    if (res.status === 401 || /api key not valid|invalid api key|unauthorized/i.test(msg)) dead(`Gemini API key galat ya missing: ${msg.slice(0, 160)}`, "auth");
    const err = new Error(`Gemini error (${res.status}): ${msg}`); err.status = res.status; err.body = msg; throw err;
  }
}

/* --------------------------------- pools --------------------------------- */
// fn over items, at most `limit` at once, results in input order. After the first error no new item starts.
export async function runPool(items, limit, fn) {
  const out = new Array(items.length); let next = 0, failed = null;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { failed ||= e; }
    }
  }));
  if (failed) throw failed;
  return out;
}

/* --------------------------- thinking per model --------------------------- */
// "off" = as little as the model allows, "low" = a small budget, "high" = for the second check, which must compare word by word
export function thinkingFor(model, level = "low") {
  const m = String(model).toLowerCase();
  if (/gemini-3/.test(m)) return { thinkingLevel: level === "high" ? "high" : "low" };                                   // Gemini 3: levels, not budgets
  if (/2\.5/.test(m)) return { thinkingBudget: level === "off" ? (/pro/.test(m) ? 128 : 0) : level === "high" ? 4096 : 1024 }; // 2.5 Pro cannot go to 0
  return null;                                                                              // 2.0 / older: no thinking
}

/**
 * One Gemini call that must return JSON matching `schema`.
 * key: only when the server has no GEMINI_API_KEY. thinking: "off" | "low" | "high".
 */
export async function callGemini({ key, model, parts, schema, thinking = "low", temperature = 0.1 }) {
  let useThinking = true;
  const gemini3 = /gemini-3/i.test(model);
  for (let attempt = 0; attempt < 3; attempt++) {
    const generationConfig = { responseMimeType: "application/json", responseSchema: schema, maxOutputTokens: 65536 };
    if (!gemini3) generationConfig.temperature = temperature; // Gemini 3 is meant to run at its default temperature
    const tc = useThinking && thinkingFor(model, thinking);
    if (tc) generationConfig.thinkingConfig = tc;
    let raw;
    try { raw = await post(model, JSON.stringify({ contents: [{ role: "user", parts }], generationConfig }), key); }
    catch (err) {
      if (err.status === 400 && useThinking && /thinking/i.test(err.body || "")) { useThinking = false; attempt--; continue; }
      throw err;
    }
    const data = JSON.parse(raw);
    const cand = data.candidates?.[0];
    const text = cand?.content?.parts?.filter(p => !p.thought).map(p => p.text || "").join("") || "";
    try { return parseModelJson(text); } // keeps the backslashes of \frac, \tau … (see math.js)
    catch {
      if (attempt < 2 && cand?.finishReason !== "MAX_TOKENS") { await sleep(1500); continue; }
      const err = new Error(`JSON parse failed (finishReason: ${cand?.finishReason || data.promptFeedback?.blockReason || "unknown"})`);
      err.truncated = cand?.finishReason === "MAX_TOKENS"; throw err;
    }
  }
  throw new Error("Gemini: too many retries");
}
