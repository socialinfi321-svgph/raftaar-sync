-- Learniq → real Supabase. Run once in Supabase → SQL Editor.
-- Only ADDS columns, indexes and a Storage bucket. Nothing is deleted or changed in existing rows,
-- and existing columns/constraints stay as they are. Safe to run again.
--
-- Diagrams: the cropped figure is an IMAGE FILE in Storage (bucket "question-diagrams"); the row keeps its URL.
-- diagram_svg = approved "clean version" (SVG text, show with <img>), diagram_spec = JSON behind a clean graph.

-- 1) public.questions ("Questions" in the app)
alter table public.questions add column if not exists source_key uuid;          -- fixed id from the app: sending again updates, never duplicates
alter table public.questions add column if not exists question_number text;     -- number printed in the PDF
alter table public.questions add column if not exists source_file text;         -- PDF file name
alter table public.questions add column if not exists source_page integer;      -- page in that PDF
alter table public.questions add column if not exists diagram_url text;         -- figure image (Storage URL)
alter table public.questions add column if not exists option_diagram_url text;  -- picture of all four options, when the options are figures
alter table public.questions add column if not exists diagram_svg text;         -- approved clean version (SVG text)
alter table public.questions add column if not exists diagram_spec jsonb;       -- approved clean graph (JSON)
create unique index if not exists questions_source_key_key on public.questions (source_key);

-- 2) public.pyq_questions ("PYQ" in the app)
--    The app fills: exam_year (number), question_type = 'objective', solution → answer_text_en / answer_text_hi.
--    marks is left to its default (1).
alter table public.pyq_questions add column if not exists source_key uuid;
alter table public.pyq_questions add column if not exists chapter_name_en text;     -- chapter you confirm before saving
alter table public.pyq_questions add column if not exists chapter_name_hi text;
alter table public.pyq_questions add column if not exists question_number text;
alter table public.pyq_questions add column if not exists source_file text;
alter table public.pyq_questions add column if not exists source_page integer;
alter table public.pyq_questions add column if not exists diagram_url text;
alter table public.pyq_questions add column if not exists option_diagram_url text;
alter table public.pyq_questions add column if not exists diagram_svg text;
alter table public.pyq_questions add column if not exists diagram_spec jsonb;
create unique index if not exists pyq_questions_source_key_key on public.pyq_questions (source_key);

-- 3) Storage bucket for diagram images (public, so your app can show an image by its URL)
insert into storage.buckets (id, name, public)
values ('question-diagrams', 'question-diagrams', true)
on conflict (id) do nothing;
