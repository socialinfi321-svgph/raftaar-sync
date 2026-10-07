// Shared logic: talk to YouTube + Supabase and sync ONE channel.
// Only cheap YouTube calls are used (channels / playlists / playlistItems / videos = 1 unit each).
// search.list is never called, so the 100-searches-per-day limit is not touched.

export class SyncError extends Error {
  constructor(message, fatal = false) {
    super(message);
    this.fatal = fatal;
  }
}

// ---------- Limits ----------
// A big channel is synced in CHUNKS: every request handles up to PAGES_PER_REQUEST pages (50 videos each),
// saves them, remembers where it stopped (sync_cursor) and the page asks again until the channel is done.
const PAGES_PER_REQUEST = 20;         // 20 x 50 = up to 1000 videos per request
const MAX_PLAYLISTS = 100;            // playlists read per channel
const MAX_PAGES_PER_PLAYLIST = 20;    // 20 x 50 = 1000 videos per playlist
const COLLECT_TIME_MS = 25000;        // stop reading new pages after 25s (function limit is 60s)
const QUOTA_BUDGET = 150;             // units one request may spend
const CONCURRENCY = 5;
const STALE_DAYS = 30;                // YouTube policy: do not keep API data older than 30 days
const SHORT_MAX_SECONDS = 60;         // is_short = duration <= 60s (a guess, see note in README)

const QUOTA_REASONS = ['quotaExceeded', 'rateLimitExceeded', 'dailyLimitExceeded'];
const FATAL_REASONS = [...QUOTA_REASONS, 'keyInvalid', 'accessNotConfigured', 'forbidden'];

// ---------- Context ----------
export function makeCtx(env = process.env) {
  const ytKey = env.YOUTUBE_API_KEY;
  // URL Fix: yahan humne /rest/v1 ko automatically hatane ka code lagaya hai
  const sbUrl = (env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const sbKey = (env.SUPABASE_SERVICE_KEY || '').trim();
  const missing = [];
  if (!ytKey) missing.push('YOUTUBE_API_KEY');
  if (!sbUrl) missing.push('SUPABASE_URL');
  if (!sbKey) missing.push('SUPABASE_SERVICE_KEY');
  if (missing.length) {
    throw new SyncError(`Vercel me ye variables set nahi hain: ${missing.join(', ')} (Settings -> Environment Variables, phir Redeploy).`, true);
  }
  const pages = Number(env.SYNC_PAGES_PER_REQUEST) || PAGES_PER_REQUEST;
  return { ytKey: ytKey.trim(), sbUrl, sbKey, units: 0, budget: QUOTA_BUDGET, pagesPerRequest: Math.max(1, Math.min(pages, 40)) };
}

// ---------- YouTube ----------
async function yt(ctx, endpoint, params) {
  if (ctx.units + 1 > ctx.budget) throw new SyncError(`Is request ka quota budget (${ctx.budget} units) khatam, rok diya.`, true);
  const url = new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set('key', ctx.ytKey);
  ctx.units += 1;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new SyncError(`YouTube ${endpoint}: network/timeout error`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = data?.error?.errors?.[0]?.reason || data?.error?.status || 'unknown';
    const err = new SyncError(`YouTube ${endpoint} fail: HTTP ${res.status} ${reason}`, FATAL_REASONS.includes(reason));
    err.status = res.status;
    err.reason = reason;
    throw err;
  }
  return data;
}

async function listAll(ctx, endpoint, params, maxPages) {
  const items = [];
  let pageToken;
  for (let i = 0; i < maxPages; i++) {
    const d = await yt(ctx, endpoint, { ...params, maxResults: 50, ...(pageToken ? { pageToken } : {}) });
    items.push(...(d.items || []));
    pageToken = d.nextPageToken;
    if (!pageToken) break;
  }
  return items;
}

// ---------- Supabase (plain REST) ----------
function sbHeaders(ctx, extra = {}) {
  const h = { apikey: ctx.sbKey, 'Content-Type': 'application/json', ...extra };
  if (ctx.sbKey.startsWith('eyJ')) h.Authorization = `Bearer ${ctx.sbKey}`; // legacy JWT key
  return h;
}

export async function sbGet(ctx, path) {
  const res = await fetch(`${ctx.sbUrl}/rest/v1/${path}`, { headers: sbHeaders(ctx), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new SyncError(`Supabase GET ${path.split('?')[0]} fail: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

export async function sbWrite(ctx, method, path, body, prefer = 'return=minimal') {
  const res = await fetch(`${ctx.sbUrl}/rest/v1/${path}`, {
    method,
    headers: sbHeaders(ctx, { Prefer: prefer }),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new SyncError(`Supabase ${method} ${path.split('?')[0]} fail: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

async function upsert(ctx, table, rows, conflictCol) {
  for (let i = 0; i < rows.length; i += 200) {
    await sbWrite(ctx, 'POST', `${table}?on_conflict=${conflictCol}`, rows.slice(i, i + 200), 'resolution=merge-duplicates,return=minimal');
  }
}

export async function listChannelRows(ctx) {
  return sbGet(ctx, 'sync_channels?select=handle,subjects,class_levels,active,last_status,last_synced_at,sync_cursor,created_at&order=created_at.asc');
}

export async function setChannelStatus(ctx, handle, text) {
  try {
    await sbWrite(ctx, 'PATCH', `sync_channels?handle=eq.${encodeURIComponent(handle)}`, { last_status: String(text).slice(0, 200) });
  } catch { /* status is optional */ }
}

// After a chunk: remember the cursor; mark the channel as fully synced only when done.
export async function saveChunkState(ctx, handle, r) {
  const patch = { last_status: String(r.note).slice(0, 200), sync_cursor: r.done ? null : r.cursor };
  if (r.done && r.ok) patch.last_synced_at = new Date().toISOString();
  try {
    await sbWrite(ctx, 'PATCH', `sync_channels?handle=eq.${encodeURIComponent(handle)}`, patch);
  } catch { /* state is optional */ }
}

export async function deleteStaleVideos(ctx) {
  const cutoff = new Date(Date.now() - STALE_DAYS * 86400 * 1000).toISOString();
  await sbWrite(ctx, 'DELETE', `youtube_videos?fetched_at=lt.${encodeURIComponent(cutoff)}`);
  return cutoff;
}

// ---------- Helpers ----------
export const csv = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
export const normHandle = (h) => { const t = String(h || '').trim(); return t.startsWith('@') ? t : '@' + t; };
export const validHandle = (h) => /^@[\p{L}\p{N}_.\-]{3,60}$/u.test(h);

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) break;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

function parseDuration(iso = '') {
  const m = iso.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const [, d, h, mi, s] = m.map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + mi * 60 + s;
}

const SUBJECT_RULES = [
  ['physics', /physics|भौतिक|electrostatic|magnetism|capacitor|semiconductor|kinematics|\bohm|\boptics/i],
  ['chemistry', /chemistry|रसायन|organic|inorganic|mole concept|periodic table|stoichiometry|electrochemistry/i],
  ['maths', /math|गणित|algebra|calculus|trigonometry|geometry|integration|differentiation|matrices|matrix|determinant|probability/i],
  ['biology', /biology|जीव\s?विज्ञान|botany|zoology|genetics|photosynthesis|ecology|\bevolution/i],
  ['hindi', /hindi|हिंदी|हिन्दी|व्याकरण|दिगंत|गोधूलि/i],
  ['english', /english|grammar/i],
  ['sanskrit', /sanskrit|संस्कृत/i],
  ['social science', /history|geography|civics|political|economics|सामाजिक|इतिहास|भूगोल|राजनीति|अर्थशास्त्र/i],
  ['gk', /\bgk\b|general knowledge|current affairs|सामान्य ज्ञान/i],
  ['science', /science|विज्ञान/i],
];
const guessSubject = (text) => { for (const [n, re] of SUBJECT_RULES) if (re.test(text)) return n; return null; };

function guessClass(text) {
  let m = text.match(/class\s*[-:]?\s*(9|10|11|12)(?!\d)/i);
  if (!m) m = text.match(/(?<![0-9])(9|10|11|12)\s*(?:th|वीं|वी)/i);
  if (!m) m = text.match(/कक्षा\s*(9|10|11|12)(?!\d)/);
  return m ? m[1] : null;
}

// JSON Fix: Ye line hidden characters ko hatayegi jisse PGRST102 error nahi aayega
const cleanStr = (s = '') => String(s || '').replace(/\0/g, '');
const stripLinks = (s = '') => cleanStr(s).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
const hashtagsOf = (t = '') => [...new Set((cleanStr(t).match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.toLowerCase()))].slice(0, 10);
const thumbBest = (t = {}) => (t.high || t.medium || t.default || {}).url || '';

// ---------- Sync ONE channel, one chunk at a time ----------
// cfg = { handle, subjects: [...], class_levels: [...] }
// cursorStr = value saved in sync_channels.sync_cursor (null = start from the beginning)
// Phase 1 "uploads"  : every public video of the channel (playlist or not, Shorts too).
// Phase 2 "playlists": adds playlist_id + playlist_position (chapter order) to videos inside playlists.
export async function syncChannelChunk(ctx, cfg, cursorStr, opts = {}) {
  const started = Date.now();
  const collectDeadline = (opts.startedAt || started) + COLLECT_TIME_MS;
  const runIso = new Date().toISOString();
  const log = [];
  const say = (m) => log.push(m);
  const handle = normHandle(cfg.handle);
  const timeUp = () => Date.now() > collectDeadline;
  const budgetLeft = (need) => ctx.units + need <= ctx.budget;

  let state = { p: 'uploads', t: null, i: 0, k: 0, n: 0 };
  if (cursorStr) { try { state = { ...state, ...JSON.parse(cursorStr) }; } catch { /* start fresh */ } }
  const resumed = !!cursorStr;

  try {
    const ch = (await yt(ctx, 'channels', { part: 'snippet,statistics,contentDetails,brandingSettings', forHandle: handle })).items?.[0];
    if (!ch) return { ok: false, done: true, cursor: null, saved: 0, total: 0, note: 'channel nahi mila - @handle ki spelling check karo', log };

    const channelId = ch.id;
    const uploadsId = ch.contentDetails?.relatedPlaylists?.uploads || '';
    const subjects = cfg.subjects || [];
    const classes = cfg.class_levels || [];
    const defaultSubject = subjects.length === 1 ? subjects[0] : null;
    const defaultClass = classes.length === 1 ? classes[0] : null;

    const channelRow = {
      channel_id: channelId,
      channel_title: cleanStr(ch.snippet?.title) || handle,
      channel_handle: ch.snippet?.customUrl || handle,
      channel_avatar: thumbBest(ch.snippet?.thumbnails),
      channel_banner_url: ch.brandingSettings?.image?.bannerExternalUrl || '',
      description: stripLinks(ch.snippet?.description || '').slice(0, 500),
      subscriber_count: ch.statistics?.hiddenSubscriberCount ? null : Number(ch.statistics?.subscriberCount || 0),
      video_count: Number(ch.statistics?.videoCount || 0),
      uploads_playlist_id: uploadsId,
      subjects,
      class_levels: classes,
      is_featured: true,
      last_synced_at: runIso,
      fetched_at: runIso,
    };
    await upsert(ctx, 'youtube_channels', [channelRow], 'channel_id');
    say(`${resumed ? 'Aage badh rahe hain' : 'Shuru'}: ${channelRow.channel_title} (${channelRow.subscriber_count ?? 'hidden'} subscribers, ${channelRow.video_count} videos)`);

    // Fetch details for a list of video ids and turn them into table rows.
    // withPlaylist=true -> rows carry playlist_id/position (playlist phase). In the uploads phase these keys are
    // left out on purpose, so a video that is already linked to a playlist keeps its link.
    const toRows = async (ids, metaById, withPlaylist, playlistsById) => {
      const rows = new Map(); // last one wins, also avoids "same row twice" errors
      const batches = await mapLimit(chunk([...new Set(ids)], 50), CONCURRENCY, (part) =>
        yt(ctx, 'videos', { part: 'snippet,contentDetails,statistics,status', id: part.join(',') }));
      let skipped = 0;
      for (const d of batches) {
        for (const v of d.items || []) {
          if (v.status?.privacyStatus !== 'public' || v.snippet?.liveBroadcastContent !== 'none') { skipped++; continue; }
          const secs = parseDuration(v.contentDetails?.duration);
          const title = cleanStr(v.snippet?.title);
          const desc = cleanStr(v.snippet?.description);
          const meta = metaById?.get(v.id) || {};
          const pl = playlistsById?.get(meta.playlist_id);
          const row = {
            video_id: v.id,
            channel_id: channelId,
            title,
            description_short: stripLinks(desc).slice(0, 250),
            duration_seconds: secs,
            is_short: secs <= SHORT_MAX_SECONDS,
            published_at: v.snippet?.publishedAt || null,
            view_count: Number(v.statistics?.viewCount || 0),
            like_count: Number(v.statistics?.likeCount || 0),
            embeddable: v.status?.embeddable !== false,
            subject: guessSubject(title) || pl?.subject || defaultSubject,
            class_level: guessClass(title) || pl?.class_level || defaultClass,
            tags: (v.snippet?.tags || []).map((t) => cleanStr(t).toLowerCase()).slice(0, 15),
            hashtags: hashtagsOf(`${title} ${desc}`),
            fetched_at: runIso,
          };
          if (withPlaylist) { row.playlist_id = meta.playlist_id || null; row.playlist_position = meta.position ?? null; }
          rows.set(v.id, row);
        }
      }
      return { rows: [...rows.values()], skipped };
    };

    let saved = 0, pages = 0;

    // ----- Phase 1: all uploads -----
    if (state.p === 'uploads') {
      const ids = [];
      let finished = !uploadsId;
      while (!finished) {
        if (pages >= ctx.pagesPerRequest || timeUp() || !budgetLeft(4)) break;
        const d = await yt(ctx, 'playlistItems', { part: 'contentDetails', playlistId: uploadsId, maxResults: 50, ...(state.t ? { pageToken: state.t } : {}) });
        pages++;
        for (const it of d.items || []) { const id = it.contentDetails?.videoId; if (id) ids.push(id); }
        state.t = d.nextPageToken || null;
        if (!state.t) finished = true;
      }
      if (ids.length) {
        const { rows, skipped } = await toRows(ids, null, false, null);
        await upsert(ctx, 'youtube_videos', rows, 'video_id');
        saved += rows.length; state.n += rows.length;
        say(`Uploads: ${rows.length} videos save hue (${skipped} private/live hataye, Shorts bhi save hain)`);
      }
      if (finished) state = { p: 'playlists', t: null, i: 0, k: 0, n: state.n };
    }

    // ----- Phase 2: playlists (chapter order) -----
    if (state.p === 'playlists' && !timeUp() && budgetLeft(6)) {
      const raw = await listAll(ctx, 'playlists', { part: 'snippet,contentDetails', channelId }, 2);
      const playlists = raw
        .map((p) => {
          const title = cleanStr(p.snippet?.title);
          return { playlist_id: p.id, channel_id: channelId, title, item_count: Number(p.contentDetails?.itemCount || 0),
                   subject: guessSubject(title) || defaultSubject, class_level: guessClass(title) || defaultClass, fetched_at: runIso };
        })
        .filter((p) => p.item_count > 0)
        // untagged playlists first, tagged last: if a video is in several playlists the tagged one wins
        .sort((a, b) => (Number(!!a.subject) + Number(!!a.class_level)) - (Number(!!b.subject) + Number(!!b.class_level)) || a.playlist_id.localeCompare(b.playlist_id))
        .slice(0, MAX_PLAYLISTS);
      await upsert(ctx, 'youtube_playlists', playlists, 'playlist_id');
      const byId = new Map(playlists.map((p) => [p.playlist_id, p]));

      const ids = [];
      const meta = new Map();
      while (state.i < playlists.length) {
        if (pages >= ctx.pagesPerRequest || timeUp() || !budgetLeft(4)) break;
        const pl = playlists[state.i];
        let d;
        try {
          d = await yt(ctx, 'playlistItems', { part: 'snippet,contentDetails', playlistId: pl.playlist_id, maxResults: 50, ...(state.t ? { pageToken: state.t } : {}) });
        } catch (e) {
          if (e.fatal) throw e;
          d = { items: [], nextPageToken: null }; // private/empty playlist: skip it
        }
        pages++;
        for (const it of d.items || []) {
          const id = it.contentDetails?.videoId;
          if (!id) continue;
          ids.push(id);
          meta.set(id, { playlist_id: pl.playlist_id, position: it.snippet?.position ?? null });
        }
        state.t = d.nextPageToken || null;
        state.k++;
        if (!state.t || state.k >= MAX_PAGES_PER_PLAYLIST) { state.i++; state.t = null; state.k = 0; }
      }
      if (ids.length) {
        const { rows } = await toRows(ids, meta, true, byId);
        await upsert(ctx, 'youtube_videos', rows, 'video_id');
        saved += rows.length;
        say(`Playlists: ${rows.length} videos ko playlist ka naam/number mila (${Math.min(state.i, playlists.length)}/${playlists.length} playlists)`);
      }
      if (state.i >= playlists.length) {
        say(`Poora hua: is channel ke ${state.n} videos save hain, ${playlists.length} playlists. YouTube quota (is request me): ~${ctx.units} units`);
        return { ok: true, done: true, cursor: null, saved, total: state.n, note: `ok: ${state.n} videos, ${playlists.length} playlists`, log };
      }
    }

    const where = state.p === 'uploads' ? 'uploads' : `playlists ${state.i}`;
    say(`Abhi ${state.n} videos ho chuke (${where}). Aage ka kaam agle step me.`);
    return { ok: true, done: false, cursor: JSON.stringify(state), saved, total: state.n, note: `adhura: ${state.n} videos ho chuke, Sync dabao to aage badhega`, log };
  } catch (e) {
    // an old/invalid page token: forget the cursor so the next Sync starts clean
    if (cursorStr && e.status === 400) {
      return { ok: false, done: true, cursor: null, saved: 0, total: 0, note: 'purana cursor kharab tha, reset ho gaya - dobara Sync dabao', log };
    }
    throw e;
  }
}
