// Scheduled jobs. Supabase pg_cron calls them (supabase/cron.sql), all times IST:
//   ?mode=new    every hour           only videos that are on the channel but not in Supabase yet
//   ?mode=night  00:00 every night    newest 100 + 100 longest-waiting videos, subscribers, views, likes
//   (no mode)    00:30-05:25, 5 min   full sync of channels not fully synced for a week, then cleanup
// Vercel's own daily cron (vercel.json) also runs the full sync once a day as a backup.
import { makeCtx, syncChannelChunk, listChannelRows, saveChunkState, setChannelStatus, csv, deleteStaleVideos, quickRefreshAll, cronTokenOk } from '../lib/core.js';

const REFRESH_AFTER_DAYS = 6.5; // a bit under 7, so a channel is due again on the same night next week
const TIME_LIMIT_MS = 15000; // start another chunk only if less than this has passed (one chunk can take ~40s, limit is 60s)

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  const given = String(req.headers.authorization || '').replace(/^Bearer /, '');
  let allowed = !!secret && given === secret;
  if (!allowed) { try { allowed = await cronTokenOk(makeCtx(), given); } catch { /* stays refused */ } }
  if (!allowed) return res.status(401).json({ error: 'Unauthorized' });

  const mode = req.query?.mode;
  if (mode === 'new' || mode === 'night') {
    try {
      const r = await quickRefreshAll(mode === 'new' ? { latest: 50, oldest: 0, onlyNew: true } : { latest: 100, oldest: 100 });
      return res.status(200).json({ ok: r.failed === 0, mode, ...r });
    } catch (e) {
      return res.status(500).json({ ok: false, mode, error: e.message });
    }
  }

  const started = Date.now();
  const report = [];
  try {
    const rows = (await listChannelRows(makeCtx())).filter((r) => r.active);
    const cutoff = Date.now() - REFRESH_AFTER_DAYS * 86400 * 1000;
    const due = rows
      .filter((r) => r.sync_cursor || !r.last_synced_at || new Date(r.last_synced_at).getTime() < cutoff)
      // unfinished channels first, then the ones synced longest ago
      .sort((a, b) => Number(!!b.sync_cursor) - Number(!!a.sync_cursor) || new Date(a.last_synced_at || 0) - new Date(b.last_synced_at || 0));

    let fatal = false;
    outer: for (const row of due) {
      let cursor = row.sync_cursor || null;
      for (let guard = 0; guard < 10; guard++) {
        if (Date.now() - started > TIME_LIMIT_MS) break outer;
        const ctx = makeCtx(); // fresh quota counter per chunk
        try {
          const r = await syncChannelChunk(ctx, { handle: row.handle, subjects: csv(row.subjects), class_levels: csv(row.class_levels), min_published_at: row.min_published_at }, cursor, { startedAt: Date.now() });
          await saveChunkState(ctx, row.handle, r);
          report.push(`${row.handle}: ${r.note}`);
          if (r.done) break;
          cursor = r.cursor;
        } catch (e) {
          await setChannelStatus(ctx, row.handle, 'FAILED: ' + e.message);
          report.push(`${row.handle}: FAILED ${e.message}`);
          if (e.fatal) { fatal = true; break outer; }
          break;
        }
      }
    }

    if (!fatal) {
      const c = await deleteStaleVideos(makeCtx());
      report.push(`cleanup: removed videos not refreshed since ${c.slice(0, 10)}`);
    }
    return res.status(200).json({ ok: true, due: due.length, report });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message, report });
  }
}
