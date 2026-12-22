import Dexie from "dexie";

/* ------------------------------------------------------------------ */
/*  Local "Supabase" — IndexedDB (not localStorage, so no 5 MB limit)  */
/* ------------------------------------------------------------------ */
export const db = new Dexie("LearniqLocalSupabase");
db.version(1).stores({ questions: "++id, subject, chapter_name_en, chapter_name_hi, exam_year, correct_option" });
db.version(2).stores({ questions: "++id, subject, chapter_name_en, chapter_name_hi, exam_year, correct_option, created_at" });
db.version(3).stores({
  questions: "++id, subject, chapter_name_en, chapter_name_hi, exam_year, correct_option, created_at",
  verification_logs: "++id, question_id, created_at"
});
db.version(4).stores({
  questions: "++id, subject, chapter_name_en, chapter_name_hi, exam_year, correct_option, created_at, import_id",
  verification_logs: "++id, question_id, created_at",
  imports: "++id, created_at"
});
// pending_questions = questions held back for the admin (answer did not match the PDF key, or a check failed)
db.version(5).stores({
  questions: "++id, subject, chapter_name_en, chapter_name_hi, exam_year, correct_option, created_at, import_id",
  verification_logs: "++id, question_id, created_at",
  imports: "++id, created_at",
  pending_questions: "++id, import_id, created_at"
});
// runs = unfinished PDF imports: the PDF file + every finished step, so a stopped run resumes where it stopped
db.version(6).stores({
  questions: "++id, subject, chapter_name_en, chapter_name_hi, exam_year, correct_option, created_at, import_id",
  verification_logs: "++id, question_id, created_at",
  imports: "++id, created_at",
  pending_questions: "++id, import_id, created_at",
  runs: "++id, status, updated_at"
});

// word_fixes = the admin's word list: wrong → right ("" = the word is fine). Kept when questions are deleted.
db.version(7).stores({ word_fixes: "&wrong" });

// Exactly the columns of public.questions. Rows also carry local-only fields:
// import_id (which PDF), seq (position in that PDF), question_number (printed number), diagram (image data URL).
export const COLUMNS = ["id","subject","chapter_name_en","chapter_name_hi","question_text_en","question_text_hi","option_a_en","option_a_hi","option_b_en","option_b_hi","option_c_en","option_c_hi","option_d_en","option_d_hi","correct_option","solution_short_en","solution_short_hi","exam_year","created_at"];
export const TEXT_FIELDS = COLUMNS.filter(c => !["id","subject","chapter_name_en","chapter_name_hi","correct_option","created_at"].includes(c));
export const emptyQuestion = Object.fromEntries(COLUMNS.filter(c => c !== "id").map(c => [c, ""]));

// PDF order: by import, then by position inside the PDF. Older rows without seq fall back to id.
export const sortQuestions = list => [...list].sort((a, b) =>
  (a.import_id ?? 0) - (b.import_id ?? 0) || (a.seq ?? a.id) - (b.seq ?? b.id) || a.id - b.id);
