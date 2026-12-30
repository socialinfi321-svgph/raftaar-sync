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
    const ask = (name, body) => fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: key, ...(key.startsWith('eyJ') && { Authorization: `Bearer ${key}` }), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    });
    const isTyping = typing === '1';
    // While typing only words. Until search-suggest.sql is applied they come from search_app().
    let answer = isTyping ? await ask('search_suggest', { p_query: query }) : null;
    if (!answer || answer.status === 404) {
      answer = await ask('search_app', { p_query: query, p_sort: SORTS.includes(s) ? s : 'best', p_limit: isTyping ? 1 : 24, p_offset: offset, p_typing: isTyping, p_exact: exact === '1' });
    }
    if (!answer.ok) throw new Error(`database ${answer.status}`);
    const found = await answer.json();
    if (isTyping) found.items = [];
    // 5 minutes, and at most 5 more while a new answer is fetched
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=300');
    return res.status(200).json(found);
  } catch (e) {
    console.error(e.message);
    return res.status(502).json({ error: 'database' });
  }
}
