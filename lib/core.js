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
const UPLOAD_PAGES = 2;               // newest 2 x 50 = 100 uploads
const MAX_PLAYLISTS = 20;             // playlists read per channel
const MAX_PAGES_PER_PLAYLIST = 3;     // 3 x 50 = 150 videos per playlist
const MAX_VIDEOS_PER_CHANNEL = 400;
const MIN_DURATION_SECONDS = 61;      // drops Shorts
const QUOTA_BUDGET = 400;             // units one request may spend
const CONCURRENCY = 5;
const STALE_DAYS = 30;                // YouTube policy: do not keep API data older than 30 days

const QUOTA_REASONS = ['quotaExceeded', 'rateLimitExceeded', 'dailyLimitExceeded'];
const FATAL_REASONS = [...QUOTA_REASONS, 'keyInvalid', 'accessNotConfigured', 'forbidden'];

// ---------- Context ----------
export function makeCtx(env = process.env) {
  const ytKey = env.YOUTUBE_API_KEY;
  const sbUrl = (env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const sbKey = (env.SUPABASE_SERVICE_KEY || '').trim();
  const missing = [];
  if (!ytKey) missing.push('YOUTUBE_API_KEY');
  if (!sbUrl) missing.push('SUPABASE_URL');
  if (!sbKey) missing.push('SUPABASE_SERVICE_KEY');
  if (missing.length) {
    throw new SyncError(`Vercel me ye variables set nahi hain: ${missing.join(', ')} (Settings -> Environment Variables, phir Redeploy).`, true);
  }
  return { ytKey: ytKey.trim(), sbUrl, sbKey, units: 0, budget: QUOTA_BUDGET };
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
    throw new SyncError(`YouTube ${endpoint} fail: HTTP ${res.status} ${reason}`, FATAL_REASONS.includes(reason));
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
  return sbGet(ctx, 'sync_channels?select=handle,subjects,class_levels,active,last_status,last_synced_at,created_at&order=created_at.asc');
}

export async function setChannelStatus(ctx, handle, text) {
  try {
    await sbWrite(ctx, 'PATCH', `sync_channels?handle=eq.${encodeURIComponent(handle)}`, {
      last_status: String(text).slice(0, 200),
      last_synced_at: new Date().toISOString(),
    });
  } catch { /* status is optional */ }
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

const stripLinks = (s = '') => s.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
const hashtagsOf = (t = '') => [...new Set((t.match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.toLowerCase()))].slice(0, 10);
const thumbBest = (t = {}) => (t.high || t.medium || t.default || {}).url || '';

// ---------- Sync ONE channel ----------
// cfg = { handle, subjects: [...], class_levels: [...] }
// opts = { deadline: ms timestamp after which we stop reading more playlists }
export async function syncChannel(ctx, cfg, opts = {}) {
  const deadline = opts.deadline || Date.now() + 40000;
  const runIso = new Date().toISOString();
  const log = [];
  const say = (m) => log.push(m);
  const handle = normHandle(cfg.handle);

  const ch = (await yt(ctx, 'channels', { part: 'snippet,statistics,contentDetails,brandingSettings', forHandle: handle })).items?.[0];
  if (!ch) return { videos: 0, note: 'channel nahi mila - @handle ki spelling check karo', log, ok: false };

  const channelId = ch.id;
  const uploadsId = ch.contentDetails?.relatedPlaylists?.uploads || '';
  const subjects = cfg.subjects || [];
  const classes = cfg.class_levels || [];
  const defaultSubject = subjects.length === 1 ? subjects[0] : null;
  const defaultClass = classes.length === 1 ? classes[0] : null;

  const channelRow = {
    channel_id: channelId,
    channel_title: ch.snippet?.title || handle,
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
  say(`Channel: ${channelRow.channel_title} (${channelRow.subscriber_count ?? 'hidden'} subscribers, ${channelRow.video_count} videos)`);

  // Playlists
  const rawPlaylists = await listAll(ctx, 'playlists', { part: 'snippet,contentDetails', channelId }, 2);
  const playlists = rawPlaylists
    .map((p) => {
      const title = p.snippet?.title || '';
      return {
        playlist_id: p.id,
        channel_id: channelId,
        title,
        item_count: Number(p.contentDetails?.itemCount || 0),
        subject: guessSubject(title) || defaultSubject,
        class_level: guessClass(title) || defaultClass,
        fetched_at: runIso,
      };
    })
    .filter((p) => p.item_count > 0);
  playlists.sort((a, b) => Number(!!b.subject) + Number(!!b.class_level) - (Number(!!a.subject) + Number(!!a.class_level)));
  const usedPlaylists = playlists.slice(0, MAX_PLAYLISTS);
  say(`Playlists: ${playlists.length} mili, ${usedPlaylists.length} padhi gayi`);

  // Video ids: newest uploads, then playlist videos (parallel, merged in playlist order)
  const videoMeta = new Map();
  if (uploadsId) {
    const uploads = await listAll(ctx, 'playlistItems', { part: 'contentDetails', playlistId: uploadsId }, UPLOAD_PAGES);
    for (const it of uploads) {
      const id = it.contentDetails?.videoId;
      if (id && !videoMeta.has(id)) videoMeta.set(id, { playlist_id: null, position: null });
    }
  }
  let partial = false;
  const perPlaylist = await mapLimit(usedPlaylists, CONCURRENCY, async (pl) => {
    if (Date.now() > deadline) { partial = true; return []; }
    try {
      return await listAll(ctx, 'playlistItems', { part: 'snippet,contentDetails', playlistId: pl.playlist_id }, MAX_PAGES_PER_PLAYLIST);
    } catch (e) {
      if (e.fatal) throw e;
      return [];
    }
  });
  perPlaylist.forEach((items, idx) => {
    const pid = usedPlaylists[idx].playlist_id;
    for (const it of items) {
      const id = it.contentDetails?.videoId;
      if (!id) continue;
      const cur = videoMeta.get(id);
      if (!cur || !cur.playlist_id) videoMeta.set(id, { playlist_id: pid, position: it.snippet?.position ?? null });
    }
  });
  const ids = [...videoMeta.keys()].slice(0, MAX_VIDEOS_PER_CHANNEL);

  // Video details
  const videoRows = [];
  let shorts = 0, other = 0;
  const batches = await mapLimit(chunk(ids, 50), CONCURRENCY, (part) => yt(ctx, 'videos', { part: 'snippet,contentDetails,statistics,status', id: part.join(',') }));
  for (const d of batches) {
    for (const v of d.items || []) {
      const secs = parseDuration(v.contentDetails?.duration);
      if (v.status?.privacyStatus !== 'public' || v.snippet?.liveBroadcastContent !== 'none') { other++; continue; }
      if (secs < MIN_DURATION_SECONDS) { shorts++; continue; }
      const title = v.snippet?.title || '';
      const desc = v.snippet?.description || '';
      const meta = videoMeta.get(v.id) || {};
      const pl = playlists.find((p) => p.playlist_id === meta.playlist_id);
      videoRows.push({
        video_id: v.id,
        channel_id: channelId,
        title,
        description_short: stripLinks(desc).slice(0, 250),
        duration_seconds: secs,
        published_at: v.snippet?.publishedAt || null,
        view_count: Number(v.statistics?.viewCount || 0),
        like_count: Number(v.statistics?.likeCount || 0),
        embeddable: v.status?.embeddable !== false,
        playlist_id: meta.playlist_id || null,
        playlist_position: meta.position ?? null,
        subject: guessSubject(title) || pl?.subject || defaultSubject,
        class_level: guessClass(title) || pl?.class_level || defaultClass,
        tags: (v.snippet?.tags || []).map((t) => t.toLowerCase()).slice(0, 15),
        hashtags: hashtagsOf(`${title} ${desc}`),
        fetched_at: runIso,
      });
    }
  }
  const withSubject = videoRows.filter((r) => r.subject).length;
  const withClass = videoRows.filter((r) => r.class_level).length;
  say(`Videos: ${videoRows.length} save honge (${shorts} Shorts aur ${other} private/live hataye)`);
  say(`Subject tag: ${withSubject}/${videoRows.length}, class tag: ${withClass}/${videoRows.length}`);
  if (partial) say('Time kam pada, kuch playlists chhoot gayi. Dobara sync karoge to baaki bhi aa jayengi.');

  // Write (parents first)
  await upsert(ctx, 'youtube_channels', [channelRow], 'channel_id');
  await upsert(ctx, 'youtube_playlists', usedPlaylists, 'playlist_id');
  await upsert(ctx, 'youtube_videos', videoRows, 'video_id');
  say(`Supabase me save ho gaya. YouTube quota use: ~${ctx.units} units`);

  return { videos: videoRows.length, note: `ok: ${videoRows.length} videos${partial ? ' (partial)' : ''}`, log, ok: true };
}
