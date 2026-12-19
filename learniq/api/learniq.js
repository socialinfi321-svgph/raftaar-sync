import { guard, forward } from './_auth.js';

// Saving to Supabase stays in the raftaar-sync project (its /api/learniq has the Supabase key and asks ADMIN_PASSWORD).
export default async function handler(req, res) {
  if (!guard(req, res)) return;
  const site = (process.env.LEARNIQ_SERVER_URL || 'https://raftaar-sync.vercel.app').trim().replace(/\/+$/, '');
  return forward(req, res, `${site}/api/learniq`, {});
}
