# Learniq PDF Extractor MVP

A local prototype that turns scanned MCQ question-bank PDFs into a bilingual (English + Hindi) question bank with Gemini.

## How it works
Pages are processed in parallel, under one shared limit:
1. **Extract + translate.** One call per page, sent with that page only. Text in the printed language is copied exactly. The other language is translated in the same call, using the glossary in `src/pipeline.js`. A question cut off at the bottom of a page is read again from just those two pages.
2. **Figures** are cropped from the same page at high resolution. If the options are graphs, all four are cropped together with their (A)–(D) labels.
3. **Blind solve.** One call per page, sent with the question, the options and the figure only. The PDF page and the answer key are never sent.

After all pages are done, the app goes through the questions in reading order (page → column → position):
- The chapter heading is carried forward to every question. Numbering restarts in each chapter, so duplicates, missing numbers and answer keys are handled **per chapter**. Each missing number gets one more look on the pages where it should be.
- A question is **saved only if the solver's answer equals the printed answer** and every check passes. Everything else goes to **Review** with the reason. The checks catch: empty or identical options, a figure that is mentioned but missing, a missing equation, untranslated text, and numbers that differ between Hindi and English.
- **The answer is never changed automatically.** On the Review page you choose the answer, fix the text or figure, and approve.

The report shows each chapter's found / saved / Review count and missing numbers, any failed pages, the total time, and the number of API calls.

## Figures (Review page and Edit dialog)
- **Re-crop.** The PDF page is shown, and you drag a box around the figure. PDFs are stored with each new import. Imports from before this change can't be re-cropped.
- **Make clean version.** Gemini redraws a simple line graph as JSON, which the app draws as SVG, or a simple shape or circuit as SVG. The redraw appears next to the original and is saved to `diagram_spec` / `diagram_svg` only after you approve it. The original crop is always kept. The SVG is shown through `<img>`, never inserted as HTML.

## Run locally
1. Install Node.js 20+.
2. `npm install`, then copy `.env.example` to `.env` and set `GEMINI_API_KEY=...`
3. `npm run dev`, then open http://localhost:5173

The browser never sees the key. It calls `/api/...` on the Vite server (`server/api-proxy.js`), which adds the key from `.env`.

## Settings (Upload page)
- **Model.** The thinking setting follows the model family and is kept low: Gemini 2.5 uses a budget, Gemini 3 uses `thinkingLevel: low`, older models use none.
- **Requests / minute and calls at once.** One shared limit covers every call. A 429 pauses that model for all calls.
- **Resume.** If the daily limit runs out, the connection drops, or the tab closes, finished pages are kept. Use **Adhoore imports → Resume**.

## Limits of this prototype
- The database is IndexedDB in this browser. It does not write to your real Supabase, and clearing site data erases it. Use Export CSV to keep a copy.
- `npm run build` produces static files without the API proxy. A public deployment needs the same forwarding in a backend, with the key kept on the server.
