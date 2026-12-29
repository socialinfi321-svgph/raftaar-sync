// Search of the Learnix app (raftaar-app). The answer of search_app() is the same for every student, so Vercel keeps it for 5 minutes
// and many students who write the same letters cost the database only one question.
// Gives only what YouTube shows to everybody about a video. Nothing about a student comes in or goes out.
const SUPABASE_URL = 'https://lmauqnfzcvhtxlznrwni.supabase.co';
const SORTS = ['best', 'latest', 'oldest', 'views'];

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store'); // a failure is never kept
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method' });
  const { q, s, o, typing, exact } = req.query || {};
  const query = String(q || '').slice(0, 120);
  const offset = Math.min(Math.max(parseInt(o, 10) || 0, 0), 50000);
  if (!query.trim()) return res.status(400).json({ error: 'empty' });

  try {
    const key = process.env.SUPABASE_SERVICE_KEY.trim();
    const answer = await fetch(`${SUPABASE_URL}/rest/v1/rpc/search_app`, {
      method: 'POST',
      headers: { apikey: key, ...(key.startsWith('eyJ') && { Authorization: `Bearer ${key}` }), 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_query: query, p_sort: SORTS.includes(s) ? s : 'best', p_limit: typing === '1' ? 10 : 24, p_offset: offset, p_typing: typing === '1', p_exact: exact === '1' }),
      signal: AbortSignal.timeout(5000)
    });
    if (!answer.ok) throw new Error(`database ${answer.status}`);
    const found = await answer.json();
    // 5 minutes, and at most 5 more while a new answer is fetched
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=300');
    return res.status(200).json(found);
  } catch (e) {
    console.error(e.message);
    return res.status(502).json({ error: 'database' });
  }
}
