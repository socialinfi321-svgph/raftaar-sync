import { loggedIn, passwordReady, MIN_PASSWORD } from './_auth.js';

// What the page needs to know at start. Nothing about the keys is told before login.
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!passwordReady()) return res.status(200).json({ online: true, login: true, setup: `Vercel mein LEARNIQ_PASSWORD (kam se kam ${MIN_PASSWORD} akshar) set karo, phir Redeploy karo.` });
  if (!loggedIn(req)) return res.status(200).json({ online: true, login: true });
  return res.status(200).json({ online: true, gemini: !!(process.env.GEMINI_API_KEY || '').trim(), supabase: true });
}
