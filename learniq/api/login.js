import { passwordOk, passwordReady, sessionCookie, clearCookie, fail } from './_auth.js';

// POST { password } → session cookie. POST { logout: true } → cookie removed.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');
  if (req.body?.logout) { res.setHeader('Set-Cookie', clearCookie()); return res.status(200).json({ ok: true }); }
  if (!passwordReady()) return fail(res, 503, 'Vercel mein LEARNIQ_PASSWORD set nahi hai.');
  if (!passwordOk(req.body?.password)) {
    await new Promise((r) => setTimeout(r, 1500)); // slows down guessing
    return fail(res, 401, 'Password galat hai.');
  }
  res.setHeader('Set-Cookie', sessionCookie());
  return res.status(200).json({ ok: true });
}
