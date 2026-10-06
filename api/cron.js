// Daily cron (set in vercel.json). Refreshes the channels that were not synced for 7+ days,
// and deletes videos not refreshed for 30 days (YouTube 30-day rule).
import { makeCtx, syncChannel, listChannelRows, setChannelStatus, csv, deleteStaleVideos } from '../lib/core.js';

const REFRESH_AFTER_DAYS = 7;
const MAX_CHANNELS_PER_RUN = 3;

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const started = Date.now();
  const report = [];
  try {
    const ctx = makeCtx();
    const rows = (await listChannelRows(ctx)).filter((r) => r.active);
    const cutoff = Date.now() - REFRESH_AFTER_DAYS * 86400 * 1000;
    const due = rows
      .filter((r) => !r.last_synced_at || new Date(r.last_synced_at).getTime() < cutoff)
      .sort((a, b) => (new Date(a.last_synced_at || 0)) - (new Date(b.last_synced_at || 0)));

    let fatal = false;
    for (const row of due.slice(0, MAX_CHANNELS_PER_RUN)) {
      if (Date.now() - started > 20000) break; // not enough time left for another channel
      try {
        const r = await syncChannel(ctx, { handle: row.handle, subjects: csv(row.subjects), class_levels: csv(row.class_levels) }, { deadline: started + 40000 });
        await setChannelStatus(ctx, row.handle, r.note);
        report.push(`${row.handle}: ${r.note}`);
      } catch (e) {
        await setChannelStatus(ctx, row.handle, 'FAILED: ' + e.message);
        report.push(`${row.handle}: FAILED ${e.message}`);
        if (e.fatal) { fatal = true; break; }
      }
    }

    if (!fatal) {
      const c = await deleteStaleVideos(ctx);
      report.push(`cleanup: removed videos not refreshed since ${c.slice(0, 10)}`);
    }
    return res.status(200).json({ ok: true, due: due.length, report });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message, report });
  }
}
