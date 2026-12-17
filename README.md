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
