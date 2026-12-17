-- Learniq questions in the real Supabase.
-- Run once in Supabase → SQL Editor. Safe to run again: it only adds what is missing and never deletes data.
--
-- How diagrams are stored:
--   * The cropped figure is an IMAGE FILE in Storage (bucket "question-diagrams"). The row keeps only its URL.
--     (Not base64 inside the table: that makes every SELECT slow and the database big.)
--   * diagram_svg  = the approved "clean version" as SVG text (optional). Show it with <img>, never as HTML.
--   * diagram_spec = the JSON behind a clean line graph (optional), so it can be redrawn later.
--   * The original crop (diagram_url) is always kept, even when a clean version exists.

-- 1) The table. If you already have public.questions, this line does nothing and step 2 adds the new columns.
create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  subject text,
  chapter_name_en text,
  chapter_name_hi text,
  question_text_en text,
  question_text_hi text,
  option_a_en text, option_a_hi text,
  option_b_en text, option_b_hi text,
  option_c_en text, option_c_hi text,
  option_d_en text, option_d_hi text,
  correct_option text check (correct_option in ('A','B','C','D','')),
  solution_short_en text,
  solution_short_hi text,
  exam_year text,
  created_at timestamptz not null default now()
);

-- 2) Columns the Learniq app sends.
alter table public.questions add column if not exists source_key uuid;          -- fixed id from the app: pressing the button again updates, never duplicates
alter table public.questions add column if not exists question_number text;     -- number printed in the PDF
alter table public.questions add column if not exists source_file text;         -- PDF file name
alter table public.questions add column if not exists source_page int;          -- page in that PDF
alter table public.questions add column if not exists diagram_url text;         -- figure image (Storage URL)
alter table public.questions add column if not exists option_diagram_url text;  -- picture of all four options, when the options are figures
alter table public.questions add column if not exists diagram_svg text;         -- approved clean version (SVG text)
alter table public.questions add column if not exists diagram_spec jsonb;       -- approved clean graph (JSON)
alter table public.questions add column if not exists updated_at timestamptz default now();

create unique index if not exists questions_source_key_key on public.questions (source_key);

-- 3) Who can read (ONLY if step 1 just created the table, i.e. you had no questions table before).
--    If the table already existed, leave its rules as they are: turning RLS on can stop your app from writing.
--    The Learniq button writes with the service key on Vercel, which skips these rules.
--    Remove the "--" from the next 3 lines to let your student app (anon key) only READ questions:
-- alter table public.questions enable row level security;
-- drop policy if exists "questions are readable" on public.questions;
-- create policy "questions are readable" on public.questions for select using (true);

-- 4) Storage bucket for diagram images. Public = students' app can show the image by URL.
insert into storage.buckets (id, name, public)
values ('question-diagrams', 'question-diagrams', true)
on conflict (id) do nothing;
