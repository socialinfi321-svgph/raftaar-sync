import { guard, forward, fail } from './_auth.js';

// POST /api/gemini?model=gemini-2.5-flash → Google Gemini, with the key from GEMINI_API_KEY.
export default async function handler(req, res) {
  if (!guard(req, res)) return;
  const model = String(req.query?.model || '');
  if (!/^[\w.-]+$/.test(model)) return fail(res, 400, 'Model ka naam galat hai');
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key) return fail(res, 401, 'Vercel (learniq project) mein GEMINI_API_KEY daalo, phir Redeploy karo.');
  return forward(req, res, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': key });
}
