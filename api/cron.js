// Daily cron (set in vercel.json). Continues unfinished channels, refreshes channels not fully synced for
// 7+ days, and deletes videos not refreshed for 30 days (YouTube 30-day rule).
import { makeCtx, syncChannelChunk, listChannelRows, saveChunkState, setChannelStatus, csv, deleteStaleVideos } from '../lib/core.js';

const REFRESH_AFTER_DAYS = 7;
const TIME_LIMIT_MS = 15000; // start another chunk only if less than this has passed (one chunk can take ~40s, limit is 60s)

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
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
          const r = await syncChannelChunk(ctx, { handle: row.handle, subjects: csv(row.subjects), class_levels: csv(row.class_levels) }, cursor, { startedAt: Date.now() });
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
