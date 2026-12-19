/*
 * Login for the online admin panel (Vercel project "learniq"). Files starting with "_" are not public endpoints.
 *
 *   LEARNIQ_PASSWORD  the password asked on the login page (12+ characters). Not set → nobody can log in.
 *   GEMINI_API_KEY    stays on the server.
 *
 * After login the browser holds a signed HttpOnly cookie for 7 days. Every /api call checks it. Changing
 * LEARNIQ_PASSWORD or GEMINI_API_KEY (and redeploying) logs everybody out.
 */
import crypto from 'node:crypto';

const COOKIE = 'learniq_session';
const DAYS = 7;
export const MIN_PASSWORD = 12;

export const password = () => (process.env.LEARNIQ_PASSWORD || '').trim();
export const passwordReady = () => password().length >= MIN_PASSWORD;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const sign = (text) => crypto.createHmac('sha256', sha(`${password()}\0${process.env.GEMINI_API_KEY || ''}`)).update(text).digest('hex');

export const passwordOk = (given) => passwordReady() && same(String(given || '').trim(), password());

export function sessionCookie() {
  const until = String(Date.now() + DAYS * 86400000);
  return `${COOKIE}=${until}.${sign(until)}; Path=/api; Max-Age=${DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`;
}
export const clearCookie = () => `${COOKIE}=; Path=/api; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

export function loggedIn(req) {
  if (!passwordReady()) return false;
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{1,16})\\.([0-9a-f]{64})(?:;|$)`));
  return !!m && Number(m[1]) > Date.now() && same(sign(m[1]), m[2]);
}

export const fail = (res, status, message) => res.status(status).json({ error: { message } });
// true = go on; otherwise the answer has been sent
export function guard(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { fail(res, 405, 'Method not allowed'); return false; }
  if (!loggedIn(req)) { fail(res, 401, 'Login khatam ho gaya. Page refresh karke dobara login karo.'); return false; }
  return true;
}

// Send the body on and pass the answer back as it is.
export async function forward(req, res, url, headers) {
  try {
    const up = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}), signal: AbortSignal.timeout(280000) });
    const text = await up.text();
    res.setHeader('Content-Type', up.headers.get('content-type') || 'application/json');
    return res.status(up.status).send(text);
  } catch (e) {
    return fail(res, 502, `Proxy error: ${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`);
  }
}
