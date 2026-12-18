-- Learniq → real Supabase. Run in Supabase → SQL Editor (the whole file at once).
-- Nothing is deleted. Safe to run again: every step checks first.
--
-- Tables after this file:
--   class_12_questions      ← your current "questions" (renamed, all rows kept)
--   class_12_pyq_questions  ← your current "pyq_questions" (renamed, all rows kept)
--   class_10_questions      ← new, empty, same columns/rules as class_12_questions
--   class_10_pyq_questions  ← new, empty, same columns/rules as class_12_pyq_questions
--
-- IMPORTANT: after this, any app that reads "questions" / "pyq_questions" must use the new names.
--
-- Diagrams: the cropped figure is an IMAGE FILE in Storage (bucket "question-diagrams"); the row keeps its URL.

-- 1) Rename the current tables to class 12 (rows, ids, constraints and indexes stay as they are)
do $$
begin
  if to_regclass('public.questions') is not null and to_regclass('public.class_12_questions') is null then
    alter table public.questions rename to class_12_questions;
  end if;
  if to_regclass('public.pyq_questions') is not null and to_regclass('public.class_12_pyq_questions') is null then
    alter table public.pyq_questions rename to class_12_pyq_questions;
  end if;
end $$;

-- 2) Columns the Learniq app sends (only added if missing)
alter table public.class_12_questions add column if not exists source_key uuid;          -- fixed id from the app: sending again updates, never duplicates
alter table public.class_12_questions add column if not exists question_number text;     -- number printed in the PDF
alter table public.class_12_questions add column if not exists source_file text;         -- PDF file name
alter table public.class_12_questions add column if not exists source_page integer;      -- page in that PDF
alter table public.class_12_questions add column if not exists diagram_url text;         -- figure image (Storage URL)
alter table public.class_12_questions add column if not exists option_diagram_url text;  -- picture of all four options, when the options are figures
alter table public.class_12_questions add column if not exists diagram_svg text;         -- approved clean version (SVG text)
alter table public.class_12_questions add column if not exists diagram_spec jsonb;       -- approved clean graph (JSON)
create unique index if not exists questions_source_key_key on public.class_12_questions (source_key);

-- PYQ: the app fills exam_year (the year printed with the question, or empty when there is none — see step 3b), question_type = 'objective', solution → answer_text_en / answer_text_hi; marks keeps its default (1)
alter table public.class_12_pyq_questions add column if not exists source_key uuid;
alter table public.class_12_pyq_questions add column if not exists chapter_name_en text;     -- chapter you confirm before saving
alter table public.class_12_pyq_questions add column if not exists chapter_name_hi text;
alter table public.class_12_pyq_questions add column if not exists question_number text;
alter table public.class_12_pyq_questions add column if not exists source_file text;
alter table public.class_12_pyq_questions add column if not exists source_page integer;
alter table public.class_12_pyq_questions add column if not exists diagram_url text;
alter table public.class_12_pyq_questions add column if not exists option_diagram_url text;
alter table public.class_12_pyq_questions add column if not exists diagram_svg text;
alter table public.class_12_pyq_questions add column if not exists diagram_spec jsonb;
create unique index if not exists pyq_questions_source_key_key on public.class_12_pyq_questions (source_key);

-- 3) Class 10 tables: same columns, defaults, checks, indexes and id counter style as class 12 (empty)
create table if not exists public.class_10_questions (like public.class_12_questions including all);
create table if not exists public.class_10_pyq_questions (like public.class_12_pyq_questions including all);

-- 3b) PYQ exam_year: number → text, so a question without a year can be saved with it left empty.
--     Old rows keep their year (2019 → '2019'). Indexes on exam_year are rebuilt automatically.
--     Your student app must now treat exam_year as text (sort/filter it as text; empty = no year).
do $$
declare t text;
begin
  foreach t in array array['class_12_pyq_questions', 'class_10_pyq_questions'] loop
    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t
               and column_name = 'exam_year' and data_type <> 'text') then
      execute format('alter table public.%I alter column exam_year type text using exam_year::text', t);
    end if;
  end loop;
end $$;

-- New tables are locked like this: anyone may READ, only the server (service key, used by Learniq) may write.
-- (If your class 12 tables have other rules, copy those rules to the class 10 tables instead.)
alter table public.class_10_questions enable row level security;
alter table public.class_10_pyq_questions enable row level security;
drop policy if exists "read class 10 questions" on public.class_10_questions;
create policy "read class 10 questions" on public.class_10_questions for select using (true);
drop policy if exists "read class 10 pyq" on public.class_10_pyq_questions;
create policy "read class 10 pyq" on public.class_10_pyq_questions for select using (true);

-- 4) Storage bucket for diagram images (public, so your app can show an image by its URL)
insert into storage.buckets (id, name, public)
values ('question-diagrams', 'question-diagrams', true)
on conflict (id) do nothing;
