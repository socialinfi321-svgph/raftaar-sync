// The Learnix app (raftaar-app) asks here when its library has no video for a search.
// Uses the YOUTUBE_API_KEY of this project. Unlike the sync it calls search.list (100 units): use_youtube_search() in Supabase allows 60 a day in all, 5 per student.
// Saves nothing.
const SUPABASE_URL = 'https://lmauqnfzcvhtxlznrwni.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxtYXVxbmZ6Y3ZodHhsem5yd25pIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjcwMzgzODIsImV4cCI6MjA4MjYxNDM4Mn0.r6LQUTq9UBj0zK0KoYC6VGkNXF87iTnzIvtSVpjuPhk'; // the public key that is also in the app
const KEEP_MS = 24 * 60 * 60 * 1000;
const SHORTEST_SECONDS = 181; // shorter ones are Shorts
const found = new Map(); // of this server while it is awake

const youtube = async (path, params) => {
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key: process.env.YOUTUBE_API_KEY.trim() })}`);
  if (!res.ok) throw new Error(`YouTube ${res.status}`); // never the address: the key is in it
  return res.json();
};

const toSeconds = text => {
  const [, d = 0, h = 0, m = 0, s = 0] = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(text || '') || [];
  return Number(d) * 86400 + Number(h) * 3600 + Number(m) * 60 + Number(s);
};

// The same names as a row of youtube_videos
const toRow = v => ({
  video_id: v.id,
  title: v.snippet.title,
  description_short: (v.snippet.description || '').slice(0, 500),
  channel_id: v.snippet.channelId,
  published_at: v.snippet.publishedAt,
  duration_seconds: toSeconds(v.contentDetails?.duration),
  view_count: Number(v.statistics?.viewCount) || 0,
  is_short: false,
  youtube_channels: { channel_title: v.snippet.channelTitle }
});

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  // The app is on another address. No cookies are used; every search needs the login token of a student.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!process.env.YOUTUBE_API_KEY) return res.status(503).json({ error: 'off' });
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
  const query = String(req.body?.query || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 100);
  if (!token) return res.status(401).json({ error: 'login' });
  if (query.length < 2) return res.status(200).json({ items: [] });

  try {
    // Signed in, and not over the limit of the day? Both are answered by the database.
    const ask = name => fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}'
    });
    const kept = found.get(query);
    if (kept && Date.now() - kept.at < KEEP_MS) {
      const user = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` } });
      return user.ok ? res.status(200).json({ items: kept.items }) : res.status(401).json({ error: 'login' });
    }
    const allowed = await ask('use_youtube_search');
    if (!allowed.ok) return res.status(allowed.status === 401 ? 401 : 503).json({ error: 'off' });
    if ((await allowed.json()) !== true) return res.status(429).json({ error: 'limit' });

    const search = await youtube('search', {
      part: 'id', type: 'video', q: query, maxResults: '20', regionCode: 'IN', safeSearch: 'strict',
      videoEmbeddable: 'true', videoCategoryId: '27' // Education
    });
    const ids = (search.items || []).map(item => item.id?.videoId).filter(Boolean);
    const details = ids.length ? await youtube('videos', { part: 'snippet,contentDetails,statistics', id: ids.join(',') }) : { items: [] };
    const order = new Map(ids.map((id, i) => [id, i]));
    const items = (details.items || []).map(toRow).filter(v => v.duration_seconds >= SHORTEST_SECONDS).sort((a, b) => order.get(a.video_id) - order.get(b.video_id));
    if (found.size > 300) found.clear();
    found.set(query, { at: Date.now(), items });
    return res.status(200).json({ items });
  } catch (e) {
    console.error(e.message);
    return res.status(502).json({ error: 'youtube' });
  }
}
