// Admin API used by the page (index.html). Every request needs the ADMIN_PASSWORD.
import crypto from 'node:crypto';
import { makeCtx, syncChannelChunk, listChannelRows, setChannelStatus, saveChunkState, sbWrite, csv, normHandle, validHandle, SyncError, quickRefreshAll, listChannelHealth } from '../lib/core.js';

const sha = (s) => crypto.createHash('sha256').update(String(s ?? '')).digest();

function passwordOk(given) {
  return crypto.timingSafeEqual(sha(given), sha(process.env.ADMIN_PASSWORD));
}

const findRow = (rows, handle) => rows.find((r) => r.handle.toLowerCase() === handle.toLowerCase());

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Sirf POST allowed hai.' });

  const adminPw = process.env.ADMIN_PASSWORD || '';
  if (adminPw.length < 8) {
    return res.status(500).json({ error: 'Vercel me ADMIN_PASSWORD set nahi hai (kam se kam 8 akshar). Settings -> Environment Variables me daalo aur Redeploy karo.' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};

  if (!passwordOk(body.password)) {
    await new Promise((r) => setTimeout(r, 800));
    return res.status(401).json({ error: 'Password galat hai.' });
  }

  try {
    const ctx = makeCtx();

    if (body.action === 'list') {
      const [rows, health] = await Promise.all([listChannelRows(ctx), listChannelHealth(ctx).catch(() => ({}))]);
      return res.status(200).json({ ok: true, channels: rows.map((r) => ({ ...r, ...health[r.handle.toLowerCase()] })) });
    }

    if (body.action === 'refresh_new') {
      const r = await quickRefreshAll({ latest: 50, oldest: 0 });
      return res.status(200).json({ ok: true, ...r });
    }

    if (body.action === 'add') {
      const handle = normHandle(body.handle);
      if (!validHandle(handle)) throw new SyncError('Handle sahi nahi hai. Aise likho: @ChannelName');
      const subjects = csv(body.subjects).join(', ');
      const classes = csv(body.class_levels).join(', ');
      const rows = await listChannelRows(ctx);
      const existing = findRow(rows, handle);
      if (existing) {
        await sbWrite(ctx, 'PATCH', `sync_channels?handle=eq.${encodeURIComponent(existing.handle)}`, { subjects, class_levels: classes, active: true });
        return res.status(200).json({ ok: true, handle: existing.handle, updated: true });
      }
      await sbWrite(ctx, 'POST', 'sync_channels', { handle, subjects, class_levels: classes, active: true });
      return res.status(200).json({ ok: true, handle, updated: false });
    }

    if (body.action === 'toggle') {
      const rows = await listChannelRows(ctx);
      const row = findRow(rows, normHandle(body.handle));
      if (!row) throw new SyncError('Ye channel list me nahi hai.');
      await sbWrite(ctx, 'PATCH', `sync_channels?handle=eq.${encodeURIComponent(row.handle)}`, { active: !!body.active });
      return res.status(200).json({ ok: true });
    }

    if (body.action === 'sync') {
      const rows = await listChannelRows(ctx);
      const row = findRow(rows, normHandle(body.handle));
      if (!row) throw new SyncError('Pehle channel ko list me add karo.');
      const cursor = body.restart ? null : row.sync_cursor || null;
      let r;
      try {
        r = await syncChannelChunk(ctx, { handle: row.handle, subjects: csv(row.subjects), class_levels: csv(row.class_levels), min_published_at: row.min_published_at }, cursor, { startedAt: Date.now() });
      } catch (e) {
        await setChannelStatus(ctx, row.handle, 'FAILED: ' + e.message);
        throw e;
      }
      await saveChunkState(ctx, row.handle, r);
      return res.status(200).json({ ok: r.ok, done: r.done, saved: r.saved, total: r.total, note: r.note, log: r.log });
    }

    if (body.action === 'reset') {
      const rows = await listChannelRows(ctx);
      const row = findRow(rows, normHandle(body.handle));
      if (!row) throw new SyncError('Ye channel list me nahi hai.');
      await sbWrite(ctx, 'PATCH', `sync_channels?handle=eq.${encodeURIComponent(row.handle)}`, { sync_cursor: null, last_status: 'reset: agla Sync shuru se hoga' });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    const known = e instanceof SyncError;
    return res.status(known ? (e.fatal ? 500 : 400) : 500).json({ error: known ? e.message : 'Server error: ' + (e?.message || 'unknown') });
  }
}
