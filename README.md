# raftaar-sync

This repo holds two separate apps that share one Supabase project.

| Folder / file | App | Where it runs |
|---|---|---|
| `index.html`, `api/admin.js`, `api/cron.js`, `lib/core.js`, `vercel.json` | Raftaar channel sync (YouTube → Supabase) | Vercel |
| `api/learniq.js` | Learniq: saves reviewed questions to Supabase | Vercel |
| `learniq/` | Learniq PDF Extractor app (Vite + React) | Your computer: `cd learniq && npm run dev` |

- `learniq/` is not uploaded to Vercel (`.vercelignore`). The channel-sync files are unchanged.
- Vercel env vars used by both: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `ADMIN_PASSWORD`. Learniq adds nothing new on Vercel.
- Learniq setup and the Supabase table: [learniq/README.md](learniq/README.md), [learniq/supabase/schema.sql](learniq/supabase/schema.sql).

## Video sync schedule (IST)

| When | What |
|---|---|
| Every hour at :10 | Only new videos: on the channel but not in Supabase yet |
| 00:00 daily | Newest 100 + 100 longest-waiting videos, subscribers, views, likes |
| 00:30-05:25, every 5 min | Full sync of channels not fully synced for about a week |

The schedule lives in Supabase (`supabase/cron.sql`). Vercel's daily cron (4 PM) is a backup for the full sync.
