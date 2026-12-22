# Learniq PDF Extractor

Turns MCQ question-bank PDFs that already print **English and Hindi** into a question bank with Gemini.
Everything is first saved in a local "fake Supabase" (IndexedDB in your browser). You review it, then one button
sends it to the real Supabase.

## How it works
Pages are processed in parallel, under one shared limit:
1. **Extract.** One call per page, sent with that page only. English and Hindi are copied exactly as printed.
   **Nothing is translated by AI.** If a language is missing in the PDF, its fields stay empty and the question goes to Review.
   A question cut off at the bottom of a page is read again from just those two pages.
2. **Figures** are cropped from the same page at high resolution. If the options are graphs, all four are cropped
   together with their (A)–(D) labels.
3. **Blind solve.** One call per page, sent with the question, the options and the figure only.
   The PDF page and the answer key are never sent.

After all pages are done, the app goes through the questions in reading order (page → column → position):
- The chapter heading is carried forward to every question. Numbering restarts in each chapter, so duplicates,
  missing numbers and answer keys are handled **per chapter**.
- **Repeated option text is cleaned by code, not AI.** "Fe / Fe" becomes "Fe". An English field holding
  "Iron / लोहा" becomes "Iron", and "लोहा" goes to the Hindi field if that is empty. A Hindi field "Iron / लोहा"
  next to English "Iron" becomes "लोहा". Only " / " with spaces around it is split, so 1/2 and km/h stay as they are.
  The same cleaning runs again when you approve or edit a question.
- The **answer printed in the PDF is always the answer**; Gemini only writes the explanation (English + Hindi).
  If Gemini's blind answer differs from the PDF, the question is solved again with the PDF answer given, and that
  explanation is saved. The answer is never changed.
- **Every question with a diagram goes to Review**, as does any question failing a check (no answer in the PDF,
  no explanation, missing text…).

**Hindi.** Gemini gets a picture of each page, never the PDF: many PDFs look right but carry damaged hidden Hindi text
("धा रा", "सुग्रासुग्राहि ता"), which Gemini copied. Hindi that still looks broken (`src/hindi.js`) goes to Review.
For questions saved earlier, Question Bank shows **Tooti Hindi theek karo**: the Hindi is read again from the page
pictures; English, answer and diagram stay. Questions already in Supabase then need "Add again".

**Chapter names** are saved as the name only (`src/chapters.js`, no AI): "PHYSICS · 2. CURRENT ELECTRICITY" becomes
"Current Electricity / विद्युत धारा". Number, subject, class and board are removed, and small spelling mistakes are fixed
from a list of class 10 and 12 chapters. To change a name or add one, edit the list at the top of that file.

## Review page

- **Gemini se theek karo** (one question) / **Sab Gemini se theek karo** (all): Gemini reads that question again
  from its PDF page (and the next page), copying English and Hindi as printed, then writes the explanation
  (English + Hindi) for the PDF answer. Two Gemini calls per question. The answer is never changed; text the
  re-read returns empty keeps its old value. The question stays in Review with its new reasons.
- **Prompt dekar theek karo** (optional, one question): type what to fix in your own words. Gemini starts from the
  current question (including unsaved "Text edit" changes), does what you ask and leaves the rest. A prompt about the
  diagram crops it again. The answer still stays the PDF's.
- **Sab approve karo**: every held question that has an answer goes to the Question Bank (local). From there
  **Supabase mein bhejo** sends them to the real database. Questions without an answer stay in Review.

## Formulas (book-like display)

- Every mathematical expression is saved as **LaTeX inside single dollar signs**, in questions, options and
  explanations: `Answer is $\frac{3\pi}{2}$ m`. Text outside `$…$` is ordinary text. Chemistry stays Unicode
  (`H₂O`, `2H₂ + O₂ → 2H₂O`).
- Code (`src/math.js`, no AI) adds missing `$` signs (`\frac{3\pi}{2}` → `$\frac{3\pi}{2}$`) and turns `$$…$$`,
  `\(…\)`, `\[…\]` into `$…$`. A formula KaTeX cannot read, or an odd number of `$`, sends the question to Review.
- This admin panel draws formulas with KaTeX (Review, Test screen, Print).
- **Student app:** show these fields with KaTeX too, splitting the text on `$`. Odd pieces are formulas.
  - Web: `katex.renderToString(piece, { throwOnError: false })` and `import "katex/dist/katex.min.css"`.
  - React Native: `react-native-katex`, or KaTeX inside a WebView.

## Sending to the real Supabase
Question Bank → **Supabase mein bhejo**. The app first asks two things:
**"Ye questions kis class ke hain?"** (10th / 12th) and **"Ye questions kahan save karne hain: Questions ya PYQ?"**
Together they pick the table:

| | Questions | PYQ |
|---|---|---|
| 12th | `class_12_questions` | `class_12_pyq_questions` |
| 10th | `class_10_questions` | `class_10_pyq_questions` |

- Questions tables: exam_year as printed (e.g. `NEET 2019`), left empty when the PDF has no year with that question;
  solution in `solution_short_en/hi`.
- PYQ tables: exam_year is text (schema.sql changes the column from number to text; old rows keep their year):
  the year (e.g. `2019`), left empty when none is printed with the question. `question_type = 'objective'`, solution in `answer_text_en/hi`.
  The year is never guessed (not from the file name, not typed for a whole group): only the PDF's own.

Then it shows, per PDF and chapter, the **subject and chapter read from the PDF**. You can change them, and nothing is
saved until you press **"Haan, sahi hai — … save karo"**. What was sent is tracked per table.

`this app → /api/learniq on your computer → your Vercel site /api/learniq (../api/learniq.js) → Supabase`

- The Supabase URL and service key stay in Vercel (`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, already set for this repo).
  The app only knows your site address, and you type the Vercel `ADMIN_PASSWORD`.
- Only questions never sent to the chosen table are sent. One already sent goes again only through **Add again**,
  even if it was edited here since. Every question has a fixed `source_key`, so sending again **updates** the same row and never makes a copy. Questions still in Review are not sent.
- **Diagrams are image files** in the Storage bucket `question-diagrams`. The row keeps only their URL
  (`diagram_url`, `option_diagram_url`). There is no base64 in the table. An approved clean version is stored as
  `diagram_svg` (SVG text) and `diagram_spec` (JSON). A re-cropped figure gets a new file name, so no old cached image is shown.
- Deleting here does **not** delete in Supabase. After "Delete all" and a re-import, the same questions are sent as new rows.

### One-time setup
1. Supabase → SQL Editor → run [`supabase/schema.sql`](supabase/schema.sql). It renames `questions` → `class_12_questions`
   and `pyq_questions` → `class_12_pyq_questions` (all rows kept), creates the empty class 10 tables, adds the Learniq
   columns, and creates the Storage bucket. Nothing is deleted. It is safe to run twice.
   **Any app that reads the old table names must be changed to the new names.**
2. Push this repo, so Vercel deploys `api/learniq.js`. The env vars it needs are already there.
3. In `learniq/.env`, set `LEARNIQ_SERVER_URL=https://<your-site>.vercel.app`, then restart `npm run dev`.
4. Press **Connection check** in the dialog. It shows a clear error if a column or the bucket is missing.

**Add again:** the app cannot see that a row was deleted in Supabase. In the confirm step, "Pehle bheje hue" lists what
was already sent to the chosen table; **Add again** (a whole chapter, or single question numbers) sends it once more.
A row that still exists is overwritten with the local data, never duplicated.

## Run locally
1. Install Node.js 20+.
2. `cd learniq`, then `npm install`. Copy `.env.example` to `.env` and set `GEMINI_API_KEY=...` and `LEARNIQ_SERVER_URL=...`
3. `npm run dev`, then open http://localhost:5173

The browser never sees the Gemini key. It calls `/api/...` on the Vite server (`server/api-proxy.js`), which adds the key from `.env`.

## Online (Vercel project `learniq`)

The same repo feeds two Vercel projects: `raftaar-sync` (root folder) and `learniq` (this folder).

1. Vercel → learniq → Settings → Build and Deployment → **Root Directory** = `learniq`. `vercel.json` here sets the rest.
2. Settings → Environment Variables: `LEARNIQ_PASSWORD` (login page, 12+ characters) and `GEMINI_API_KEY`. Then redeploy.
   No Supabase keys here: saving goes on to `https://raftaar-sync.vercel.app/api/learniq` (change with `LEARNIQ_SERVER_URL`).

- `api/` holds the server functions. Each one except login/status needs the session cookie (HttpOnly, 7 days).
- Questions live in the browser (IndexedDB) **per site**: those on `localhost:5173` are not visible online, nor on another device.
- Vercel refuses requests over 4.5 MB; pages go as pictures (about 0.5 MB each), so this is not a problem.

## Import JSON

PDF Import page → Import JSON (`src/json-import.js`). Format: `subject`, `chapter_name_en`, `chapter_name_hi` and `questions[]` with
`question_number`, `question_text_en/_hi`, `option_a_en/_hi` … `option_d_en/_hi`, `correct_option` (A–D), `solution_short_en/_hi`,
`exam_year`, `needs_diagram`, and optionally `diagram` / `option_diagram` (webp, png or jpeg data URL under 1 MB). Clean questions
go to the Question Bank, the rest to Review with a reason. "Gemini se answer check karo" solves each question without seeing the
file's answer; a different answer only sends it to Review. A figure can be added there with "Image upload karo" (file or Ctrl+V).

## Question Bank: Shabd theek karo

Code only, no Gemini (`src/words.js`). Write a wrong word and the right word; every saved question with that word is listed with Pehle / Ab, and "theek karo" corrects the ticked ones. The window also lists words that look wrong to the code; these are only suggestions. Formulas, numbers and the answer are not changed. The word list is kept in this browser (`word_fixes`).

## Question Bank: Gemini se check karo

A chat (up to 30,000 characters per message). Write what is wrong, or paste a long list with rules for a whole chapter, then go on
with follow-ups ("Q12 ki Hindi abhi bhi galat hai"). One Gemini call finds the questions; questions of the same page (up to 6)
are then corrected in one call, compared with the picture of the PDF page. More than 10 questions: it asks first. Tick
questions / press Gemini on one row to talk about only those; an empty message = a full check. Pehle / Ab is shown,
"Purana wapas lao" undoes the last fix of a question, "Report" downloads all corrections as CSV. The chat is forgotten when the
page is reloaded. The answer never changes; use Edit for that. Questions already in Supabase then need "Add again".

## Print / Download PDF
The print page uses zero page margin, so Chrome prints no "localhost:5173" or date. If you still see them, turn off
**More settings → Headers and footers** in the print dialog once. Chrome remembers that setting.

## Figures (Review page and Edit dialog)
- **Re-crop.** The PDF page is shown, and you drag a box around the figure.
- **Make clean version.** Gemini redraws a simple graph or shape, which is shown next to the original and saved only after you approve it.
