import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Database, ClipboardList, CloudUpload, UploadCloud, FileText, Search, Clock3, CheckCircle2, AlertCircle, Trash2, ArrowLeft, BookOpen, Zap, KeyRound, X, Menu, Download, Trophy, XCircle, Circle, ShieldCheck, Pencil, Crop, Sparkles, SpellCheck, FileJson, ImagePlus } from "lucide-react";
import { db, COLUMNS, sortQuestions } from "./db.js";
import { sleep, configureLimiter, runPool, clearStop, setOnline } from "./gemini.js";
import { openPdf } from "./pdf.js";
import { runPipeline, approvePending, fixPending, fixSavedMany, countCalls, MAX_ASK, findQuestions, undoSaved, fixHindi, repairSaved, listRuns, discardRun, fixRepeats, SRC_FIELDS, nameOptionFigures, noFigureYet, bulkStop, DEFAULT_MODEL, RETIRED_MODELS } from "./pipeline.js";
import { sendToSupabase, checkSupabase, groupsToConfirm, sentGroups, confirmProblems, applyConfirmed, TARGETS, CLASSES, tableOf } from "./supabase-sync.js";
import { readJson, prepareJson, saveJson } from "./json-import.js";
import { makeCleanDiagram, svgUrl, shownDiagram, imageToDataUrl } from "./diagram.js";
import { brokenHindiRow } from "./hindi.js";
import { allWords, listWords, addWord, markFine, removeWord, compile, wordPatch, applyWords, undoWords, suspects } from "./words.js";
import { splitMath, renderTex, mathHtml } from "./math.js";
import "katex/dist/katex.min.css";
import katexCss from "katex/dist/katex.min.css?inline"; // the same, for the print page
import "./style.css";

// Text with formulas in $…$: text stays text, each formula is drawn by KaTeX (like the book).
function MathText({ text }) {
  const parts = splitMath(text);
  if (parts.length === 1 && !parts[0].math) return <>{parts[0].text}</>;
  return <>{parts.map((p, i) => p.math ? <span key={i} dangerouslySetInnerHTML={{ __html: renderTex(p.text) }} /> : <React.Fragment key={i}>{p.text}</React.Fragment>)}</>;
}

const fmtTime = s => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, "0")).join(":");
const optText = (q, k, lang) => q[`option_${k.toLowerCase()}_${lang}`] || q[`option_${k.toLowerCase()}_${lang === "en" ? "hi" : "en"}`] || "";
const qText = (q, lang) => lang === "hi" ? (q.question_text_hi || q.question_text_en) : (q.question_text_en || q.question_text_hi);
const solText = (q, lang) => lang === "hi" ? (q.solution_short_hi || q.solution_short_en) : (q.solution_short_en || q.solution_short_hi);
const savedModel = () => { const v = localStorage.getItem("learniq_model"); return v && !RETIRED_MODELS.includes(v) ? v : DEFAULT_MODEL; };

// The uploaded PDF of an import, opened once (for the manual re-crop tool).
const pdfCache = new Map();
function pdfFor(importId) {
  if (!pdfCache.has(importId)) pdfCache.set(importId, (async () => {
    const im = await db.imports.get(importId);
    if (!im?.file_blob) throw new Error("Is import ki PDF save nahi hai (purana import). Re-crop ke liye PDF dobara import karo.");
    return openPdf(new Uint8Array(await im.file_blob.arrayBuffer()));
  })().catch(e => { pdfCache.delete(importId); throw e; }));
  return pdfCache.get(importId);
}

/* =============================== APP ================================ */
function App() {
  const [page, setPage] = useState("upload");
  const [apiKey, setApiKey] = useState(localStorage.getItem("learniq_gemini_key") || "");
  const [model, setModel] = useState(savedModel);
  const [rpm, setRpm] = useState(() => Number(localStorage.getItem("learniq_rpm")) || 10);
  const [parallel, setParallel] = useState(() => Number(localStorage.getItem("learniq_parallel")) || 4);
  const [proof, setProof] = useState(() => localStorage.getItem("learniq_proof") !== "0"); // second check against the PDF
  const [showKey, setShowKey] = useState(false);
  const [subject, setSubject] = useState("");
  const [chapterEn, setChapterEn] = useState("");
  const [chapterHi, setChapterHi] = useState("");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [jsonBusy, setJsonBusy] = useState(false); // a JSON import is being checked / saved
  const [progress, setProgress] = useState({ done: 0, total: 0, label: "" });
  const [logs, setLogs] = useState([]);
  const [report, setReport] = useState(null);
  const [allQuestions, setAllQuestions] = useState([]);
  const [pending, setPending] = useState([]);
  const [imports, setImports] = useState([]);
  const [runs, setRuns] = useState([]);
  const [words, setWords] = useState([]); // the admin's word list (words.js)
  const [wordsOpen, setWordsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [chapterFilter, setChapterFilter] = useState("");
  const [notice, setNotice] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [pdfOpts, setPdfOpts] = useState(null);
  const [test, setTest] = useState(null);
  const [server, setServer] = useState(null); // { gemini: bool } from the local API proxy, or { offline: true }

  const addLog = s => setLogs(v => [{ id: Date.now() + Math.random(), text: s, time: new Date().toLocaleTimeString() }, ...v].slice(0, 80));
  const flash = m => { setNotice(m); setTimeout(() => setNotice(""), 6000); };
  const refresh = async () => {
    setAllQuestions(sortQuestions(await db.questions.toArray()));
    setPending((await db.pending_questions.toArray()).sort((a, b) => a.import_id - b.import_id || a.seq - b.seq));
    setImports((await db.imports.toArray()).map(({ file_blob, ...im }) => ({ ...im, has_pdf: !!file_blob })));
    setRuns(await listRuns());
    setWords(await listWords());
  };
  useEffect(() => { repairSaved({ chapters: !localStorage.getItem("learniq_chapters_clean") }).then(n => { localStorage.setItem("learniq_chapters_clean", "1"); if (n) flash(`${n} questions mein chapter ka naam / formula / saal theek kiya. Jo Supabase mein ja chuke hain unhe "Add again" se bhejo.`); }).catch(e => console.warn("repair", e)).finally(refresh); }, []);
  useEffect(() => { fetch("/api/status").then(r => r.ok ? r.json() : Promise.reject()).then(setServer).catch(() => setServer({ offline: true })); }, []);
  useEffect(() => { localStorage.setItem("learniq_gemini_key", apiKey); }, [apiKey]);
  useEffect(() => { localStorage.setItem("learniq_model", model); }, [model]);
  useEffect(() => { localStorage.setItem("learniq_rpm", String(rpm)); localStorage.setItem("learniq_parallel", String(parallel)); localStorage.setItem("learniq_proof", proof ? "1" : "0"); }, [rpm, parallel, proof]);
  useEffect(() => {
    if (!busy && !jsonBusy) return;
    const h = e => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [busy, jsonBusy]);
  const geminiKey = server?.gemini ? "" : apiKey.trim(); // a key typed here is used only when .env has none
  const modelName = model.trim() || DEFAULT_MODEL;

  const chapters = useMemo(() => [...new Set(allQuestions.map(q => q.chapter_name_en).filter(Boolean))], [allQuestions]);
  const filtered = useMemo(() => allQuestions.filter(q =>
    (!chapterFilter || q.chapter_name_en === chapterFilter) &&
    COLUMNS.map(c => q[c]).join(" ").toLowerCase().includes(query.toLowerCase())
  ), [allQuestions, query, chapterFilter]);
  const pdfSources = useMemo(() => {
    const list = imports.map(im => ({ value: `import:${im.id}`, label: `${im.file_name} · ${im.subject || ""}`, created_at: im.created_at, qs: allQuestions.filter(q => q.import_id === im.id) }));
    const legacy = new Map();
    allQuestions.filter(q => !q.import_id).forEach(q => { const k = q.created_at || "old"; if (!legacy.has(k)) legacy.set(k, []); legacy.get(k).push(q); });
    legacy.forEach((qs, k) => list.push({ value: `legacy:${k}`, label: `Purana import · ${qs[0].chapter_name_en}`, created_at: k === "old" ? "" : k, qs }));
    return list.filter(s => s.qs.length).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }, [imports, allQuestions]);

  /* ---------------------------- extraction ---------------------------- */
  async function runExtraction(resumeId) {
    if (!resumeId && !file) return flash("Pehle PDF select karo.");
    if (server?.offline) return flash("API server nahi mila. App ko `npm run dev` se chalao.");
    if (!server?.gemini && (server?.online || !apiKey.trim())) return flash(server?.online ? "Vercel mein GEMINI_API_KEY nahi hai: daal kar Redeploy karo." : "Gemini key nahi hai: .env mein GEMINI_API_KEY daalo (behtar), ya yahan paste karo.");
    configureLimiter({ rpm, maxInFlight: parallel });
    setBusy(true); setLogs([]); setReport(null); setProgress({ done: 0, total: 0, label: resumeId ? "Ruka hua run wapas shuru ho raha hai…" : "PDF khul raha hai…" });
    try {
      const r = await runPipeline({
        file: resumeId ? null : file, runId: resumeId, key: geminiKey, model: modelName,
        meta: { subject, chapterEn: chapterEn.trim(), chapterHi: chapterHi.trim(), proof }, log: addLog, progress: setProgress
      });
      setReport(r);
      setProgress({ done: 1, total: 1, label: `Done · ${r.summary.saved} save · ${r.summary.held} Review mein · ${fmtTime(r.seconds)} · ${r.apiCalls} API calls` });
      flash(`${r.summary.saved} questions save ho gaye${r.summary.held ? ` · ${r.summary.held} Review page par` : ""}.`);
    } catch (e) {
      console.error(e); addLog("Error: " + e.message);
      setProgress(p => ({ ...p, label: e.resumable ? "Run ruka — neeche “Adhoore imports” se Resume karo" : `Error: ${e.message.slice(0, 120)}` }));
      flash(e.resumable ? `Run ruka: ${e.message.slice(0, 160)} · Kaam save hai, Resume se wahi se chalega.` : e.message.slice(0, 180));
    }
    finally { setBusy(false); await refresh(); }
  }
  async function dropRun(r) {
    if (!confirm(`"${r.file_name}" ka adhoora import hata dein? Ab tak ka kaam delete ho jayega.`)) return;
    await discardRun(r.id); await refresh();
  }

  /* ------------------------------ review ------------------------------ */
  async function approve(item, answer, edits) {
    try {
      const r = await approvePending({ item, answer, edits });
      flash(`Q${item.question_number || ""} add ho gaya (PDF order mein)${r.warnings.length ? ` · ${r.warnings.join("; ")}` : ""}.`);
      await refresh();
    } catch (e) { flash(`Approve fail: ${e.message.slice(0, 160)}`); throw e; }
  }
  // "Gemini se theek karo": read the question again from its PDF page + explanation for the PDF answer
  const [fixing, setFixing] = useState(() => new Set());
  const [reviewBusy, setReviewBusy] = useState("");
  async function fixOne(id, instruction = "") {
    setFixing(f => new Set(f).add(id));
    try { return await fixPending({ itemId: id, key: geminiKey, model: modelName, instruction }); }
    finally { setFixing(f => { const n = new Set(f); n.delete(id); return n; }); }
  }
  async function fixReview(item, instruction = "") {
    if (!busy) clearStop(); // an earlier failure must not block a new try
    configureLimiter({ rpm, maxInFlight: parallel });
    try {
      const r = await fixOne(item.id, instruction);
      flash(`Q${item.question_number || ""}: ${instruction && r.explanationChanged ? "explanation nayi likh di · " : ""}${r.reasons.length ? `theek kiya · abhi bhi dekhna: ${r.reasons[0]}` : "theek ho gaya, koi dikkat nahi bachi"}`);
    } catch (e) { flash(`Gemini se theek nahi hua: ${String(e.message).slice(0, 160)}`); }
    await refresh();
  }
  async function fixAllReview() {
    const ids = pending.map(p => p.id);
    if (!ids.length || !confirm(`${ids.length} questions Gemini se dobara padhwa kar theek karein?\nHar question = 2 Gemini calls. Answer PDF wala hi rahega.`)) return;
    if (!busy) clearStop();
    configureLimiter({ rpm, maxInFlight: parallel });
    let done = 0, failed = 0;
    setReviewBusy(`Theek ho rahe hain 0/${ids.length}`);
    try {
      await runPool(ids, 2, async id => { // 2 at a time: each sends a PDF page (1–2 MB), a slow upload must not break
        try { await fixOne(id); } catch (e) { if (e.fatal) throw e; failed++; }
        done++; setReviewBusy(`Theek ho rahe hain ${done}/${ids.length}`);
      });
      flash(`${done - failed} questions theek kiye${failed ? ` · ${failed} fail (dobara try karo)` : ""}. Ab check karke "Sab approve karo" dabao.`);
    } catch (e) { flash(`Ruk gaya: ${String(e.message).slice(0, 160)}`); }
    setReviewBusy(""); await refresh();
  }
  // all held questions with an answer → Question Bank (then "Supabase mein bhejo" sends them to the real database)
  async function approveAllReview() {
    const held = await db.pending_questions.bulkGet(pending.map(p => p.id)); // as saved now, with figures added since
    const ready = [], skipped = new Map(); // why → how many
    held.filter(Boolean).forEach(p => { const why = bulkStop(p); if (why) skipped.set(why, (skipped.get(why) || 0) + 1); else ready.push(p); });
    const left = [...skipped.values()].reduce((a, b) => a + b, 0), list = [...skipped].map(([why, n]) => `• ${n}: ${why}`).join("\n");
    if (!ready.length) return alert(`Koi question ek saath approve nahi ho sakta. ${left} questions ko ek-ek karke dekho:\n${list}`);
    if (!confirm(`${ready.length} questions Question Bank mein daal dein?${left ? `\n\n${left} Review mein hi rahenge, inhe ek-ek karke approve karo:\n${list}` : ""}\n\nDiagram wale bhi jayenge — unke diagram dekh liye hain na?`)) return;
    setReviewBusy("Approve ho rahe hain…");
    let n = 0;
    try { for (const it of ready) { await approvePending({ item: it, answer: it.printed_answer }); n++; } }
    catch (e) { flash(`Approve beech mein ruka: ${String(e.message).slice(0, 160)}`); }
    setReviewBusy(""); await refresh();
    if (n) flash(`${n} questions Question Bank mein aa gaye. Asli database ke liye "Supabase mein bhejo" dabao.`);
  }
  // Question Bank: questions that contain a word from the admin's wrong-word list
  const wordHits = useMemo(() => { const rules = compile(allWords(words)); return rules.length ? allQuestions.filter(q => Object.keys(wordPatch(q, rules)).length).length : 0; }, [allQuestions, words]);
  // Question Bank: broken Hindi ("धा रा") is read again from pictures of the PDF pages
  const brokenCount = useMemo(() => allQuestions.filter(brokenHindiRow).length, [allQuestions]);
  const [hindiBusy, setHindiBusy] = useState("");
  async function repairHindi() {
    if (!confirm(`${brokenCount} questions ki Hindi tooti hui lag rahi hai. PDF ke page ki photo se Gemini dobara padhe?\nSirf Hindi badlegi; English, answer aur diagram wahi rahenge.`)) return;
    if (!busy) clearStop();
    configureLimiter({ rpm, maxInFlight: parallel });
    setHindiBusy("Hindi theek ho rahi hai…");
    try {
      const r = await fixHindi({ key: geminiKey, model: modelName, onProgress: (d, n) => setHindiBusy(`Hindi theek ho rahi hai ${d}/${n}`) });
      flash(`${r.fixed} questions ki Hindi theek ho gayi${r.noPdf ? ` · ${r.noPdf} ki PDF save nahi hai (PDF dobara import karo)` : ""}${r.left - r.noPdf > 0 ? ` · ${r.left - r.noPdf} baaki (button dobara dabao ya Edit karo)` : ""}. Jo Supabase mein ja chuke hain unhe "Add again" se bhejo.`);
    } catch (e) { flash(`Hindi theek karna ruka: ${String(e.message).slice(0, 160)}`); }
    setHindiBusy(""); await refresh();
  }
  // Question Bank: "Gemini se check karo" for one question or the ticked ones
  const [ticked, setTicked] = useState(() => new Set());
  const [checking, setChecking] = useState(null); // ids in the open window; [] = Gemini finds the questions from the message
  const tick = (ids, on) => setTicked(s => { const n = new Set(s); ids.forEach(id => (on ? n.add(id) : n.delete(id))); return n; });
  const tickedIds = allQuestions.filter(q => ticked.has(q.id)).map(q => q.id);
  const [chat, setChat] = useState([]); // [{ role: "admin" | "gemini", text, items, results, bad, busy }], kept while the page is open
  function readyGemini() { if (!busy) clearStop(); configureLimiter({ rpm, maxInFlight: parallel }); }
  async function findByText(q) { readyGemini(); return findQuestions({ ...q, key: geminiKey, model: modelName }); }
  async function runCheck(q) { // { items: [{ id, instruction }], text, history, onOne }
    readyGemini();
    try { await fixSavedMany({ ...q, key: geminiKey, model: modelName }); } finally { await refresh(); }
  }
  async function reject(item) {
    if (!confirm(`Q${item.question_number} ko hata dein? Yeh question bank mein nahi jayega.`)) return;
    await db.pending_questions.delete(item.id); await refresh();
  }

  /* ----------------------------- table ops ----------------------------- */
  async function deleteQuestion(id) { await db.questions.delete(id); await refresh(); }
  async function deleteAll() {
    if (!confirm(`Saare ${allQuestions.length} questions aur ${pending.length} review wale questions delete karne hain? (Asli Supabase mein bheje gaye questions wahan rahenge.)`)) return;
    await Promise.all([db.questions.clear(), db.verification_logs.clear(), db.imports.clear(), db.pending_questions.clear()]);
    pdfCache.clear(); setReport(null); await refresh();
  }
  async function saveEdit() {
    // keep the Supabase link (source_key) and send state from the stored row; clean repeated option text
    const cur = (await db.questions.get(editing.id)) || {};
    const keep = Object.fromEntries(["source_key", "synced", "synced_hash", "synced_at", "diagram_url", "option_diagram_url"].filter(f => cur[f] !== undefined).map(f => [f, cur[f]]));
    await db.questions.put(fixRepeats({ ...editing, ...keep, gemini_before: null }));
    setEditing(null); await refresh(); flash("Question updated.");
  }

  function downloadPdf({ lang, answers, title, source }) {
    const src = pdfSources.find(s => s.value === source);
    const list = src ? sortQuestions(src.qs) : filtered; // only that PDF's questions, in PDF order, numbered 1, 2, 3…
    if (!list.length) return flash("Koi question nahi hai.");
    const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const langs = lang === "both" ? ["en", "hi"] : [lang];
    const t = (q, f, l) => q[`${f}_${l}`] || q[`${f}_${l === "en" ? "hi" : "en"}`] || "";
    const items = list.map((q, i) => {
      const qHtml = langs.map(l => `<div class="qt ${l}">${mathHtml(t(q, "question_text", l))}</div>`).join("");
      const fig = shownDiagram(q);
      const img = (fig ? `<img class="dg" src="${fig}" alt="figure">` : "") + (q.option_diagram ? `<img class="dg" src="${q.option_diagram}" alt="options">` : "");
      const opts = ["a", "b", "c", "d"].map(k => {
        const uniq = [...new Set(langs.map(l => mathHtml(t(q, `option_${k}`, l))).filter(Boolean))].join(" <span class='sep'>/</span> ");
        if (!uniq) return "";
        const ok = answers === "inline" && q.correct_option === k.toUpperCase();
        return `<div class="opt ${ok ? "ok" : ""}"><b>(${k.toUpperCase()})</b> ${uniq}${ok ? " ✔" : ""}</div>`;
      }).join("");
      const sol = [...new Set(langs.map(l => mathHtml(t(q, "solution_short", l))).filter(Boolean))];
      const solHtml = answers === "inline" ? `<div class="sol"><b>${lang === "hi" ? "उत्तर" : "Answer"}: ${q.correct_option}</b>${sol.length ? " — " + sol.join("<br>") : ""}</div>` : "";
      return `<div class="q"><div class="qh"><span class="n">Q${i + 1}.</span>${q.exam_year ? `<span class="yr">${esc(q.exam_year)}</span>` : ""}</div>${qHtml}${img}<div class="opts">${opts}</div>${solHtml}</div>`;
    }).join("");
    const key = answers === "end" ? `<div class="key"><h2>${lang === "hi" ? "उत्तर कुंजी" : "Answer Key"}</h2><div class="kg">${list.map((q, i) => `<span><b>${i + 1}.</b> ${q.correct_option}</span>`).join("")}</div></div>` : "";
    const first = list[0];
    const names = [...new Set(list.map(q => q.chapter_name_en))];
    const heading = esc(title || (names.length === 1 ? `${first.chapter_name_en}${lang !== "en" && first.chapter_name_hi ? " / " + first.chapter_name_hi : ""}` : src ? src.label.split(" · ")[0].replace(/\.pdf$/i, "") : "Question Bank"));
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${heading}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans:wght@400;600;700&family=Noto+Sans+Devanagari:wght@400;600;700&display=swap" rel="stylesheet">
<style>${katexCss}</style>
<style>
@page{size:A4;margin:0}
body{font-family:'Noto Sans','Noto Sans Devanagari',sans-serif;color:#111;font-size:11.5pt;margin:0;padding:0 12mm}
.sheet{width:100%;border-collapse:collapse}.sheet td{padding:0}.sheet .gap{height:14mm}
h1{font-size:17pt;margin:0 0 2px;text-align:center}.sub{text-align:center;color:#555;font-size:9.5pt;margin-bottom:14px;padding-bottom:10px;border-bottom:2px solid #111}
.q{break-inside:avoid;padding:9px 0 10px;border-bottom:1px solid #ddd}
.qh{display:flex;gap:8px;align-items:center;margin-bottom:3px}.n{font-weight:700}.yr{font-size:8.5pt;color:#8a5d06;background:#fff6dc;border:1px solid #f0dfa6;border-radius:3px;padding:0 5px}
.katex{font-size:1.08em}.qt{line-height:1.55;font-weight:600}.qt.hi{font-family:'Noto Sans Devanagari',sans-serif;font-weight:600;margin-top:2px}
.qt.en+.qt.hi{font-weight:500;color:#333}
.dg{display:block;max-width:60%;max-height:220px;margin:8px 0 4px;border:1px solid #eee}
.opts{display:grid;grid-template-columns:1fr 1fr;gap:3px 18px;margin-top:6px}.opt{line-height:1.45}.opt b{font-weight:600}.opt.ok{color:#11733d;font-weight:600}.sep{color:#999}
.sol{margin-top:6px;font-size:10pt;color:#11733d;background:#f2faf5;padding:5px 8px;border-radius:4px}
.key{break-before:page}.key h2{text-align:center;font-size:15pt}.kg{display:grid;grid-template-columns:repeat(8,1fr);gap:6px 10px;font-size:10.5pt}.kg span{border-bottom:1px dotted #bbb;padding:3px 0}
</style></head><body><table class="sheet"><thead><tr><td class="gap"></td></tr></thead><tfoot><tr><td class="gap"></td></tr></tfoot><tbody><tr><td><h1>${heading}</h1><div class="sub">${esc(first?.subject || "")} · ${list.length} Questions</div>${items}${key}</td></tr></tbody></table></body></html>`;
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    document.body.appendChild(frame);
    const doc = frame.contentDocument; doc.open(); doc.write(html); doc.close();
    (async () => {
      const link = doc.querySelector("link[rel=stylesheet]");
      if (link && !link.sheet) await Promise.race([new Promise(r => { link.onload = link.onerror = r; }), sleep(4000)]);
      // formula fonts first: with a fallback font the lines and signs would sit wrong
      try { await Promise.race([Promise.all([...doc.fonts].filter(f => /KaTeX/.test(f.family)).map(f => f.load().catch(() => {}))), sleep(6000)]); } catch {}
      try { await Promise.race([doc.fonts.ready, sleep(4000)]); } catch {}
      await Promise.all([...doc.images].map(im => im.decode?.().catch(() => {})));
      await sleep(200);
      frame.contentWindow.focus(); frame.contentWindow.print();
      setTimeout(() => frame.remove(), 60000);
    })();
    setPdfOpts(null);
    flash("Print window mein 'Save as PDF' choose karo. URL/date nahi chhapega; phir bhi dikhe to 'More settings' mein 'Headers and footers' ka tick hatao.");
  }

  function exportCsv() {
    const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = "﻿" + [COLUMNS.join(","), ...filtered.map(q => COLUMNS.map(c => esc(q[c])).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); a.download = "questions.csv"; a.click();
  }

  /* ------------------------ real Supabase (via Vercel) ------------------------ */
  const [sbOpen, setSbOpen] = useState(false);
  const [sbPw, setSbPw] = useState(() => sessionStorage.getItem("learniq_admin_pw") || "");
  const [sbBusy, setSbBusy] = useState(false);
  const [sbProg, setSbProg] = useState(null);
  const [sbMsg, setSbMsg] = useState(null); // { ok: bool, text }
  const [sbTarget, setSbTarget] = useState(null); // "questions" | "pyq" — asked every time before saving
  const [sbClass, setSbClass] = useState(null);   // "10" | "12" — asked every time before saving
  const [sbStep, setSbStep] = useState("choose"); // "choose" (class + table) → "confirm"
  const [sbGroups, setSbGroups] = useState(null); // one per PDF + chapter: subject / chapter to confirm
  const sbTable = sbTarget && sbClass ? tableOf(sbTarget, sbClass) : "";
  const openSupabase = () => { setSbMsg(null); setSbProg(null); setSbTarget(null); setSbClass(null); setSbStep("choose"); setSbGroups(null); setSbOpen(true); };
  async function goConfirm() {
    setSbStep("confirm"); setSbGroups(null); setSbMsg(null); setSbProg(null);
    try { await loadGroups(new Set()); } catch (e) { setSbMsg({ ok: false, text: e.message }); }
  }
  // "Add again": questions already sent to this table (e.g. deleted in Supabase since) that should go once more
  const [sbAgain, setSbAgain] = useState(() => new Set()); // local question ids
  const [sbSent, setSbSent] = useState([]);                // already sent, per PDF + chapter
  async function loadGroups(again) {
    const [groups, sent] = [await groupsToConfirm(sbTarget, sbClass, again), await sentGroups(sbTarget, sbClass)];
    setSbAgain(again); setSbSent(sent);
    // keep the subject / chapter already typed in this dialog
    setSbGroups(old => groups.map(g => { const o = old?.find(x => x.key === g.key); return o ? { ...g, subject: o.subject, chapter_name_en: o.chapter_name_en, chapter_name_hi: o.chapter_name_hi } : g; }));
  }
  async function toggleAgain(ids, on) {
    const next = new Set(sbAgain); ids.forEach(id => (on ? next.add(id) : next.delete(id)));
    setSbMsg(null); setSbProg(null);
    try { await loadGroups(next); } catch (e) { setSbMsg({ ok: false, text: e.message }); }
  }
  const patchGroup = (i, patch) => setSbGroups(gs => gs.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const sbCount = (sbGroups || []).reduce((n, g) => n + g.ids.length, 0);
  const sbProblems = sbGroups ? confirmProblems(sbGroups, sbTarget) : [];
  async function sbRun(kind) {
    if (!sbPw) return setSbMsg({ ok: false, text: "Vercel wala ADMIN_PASSWORD daalo." });
    sessionStorage.setItem("learniq_admin_pw", sbPw);
    setSbBusy(true); setSbMsg(null); setSbProg(null);
    let sent = 0;
    try {
      if (kind === "check") {
        const r = await checkSupabase(sbPw, sbTarget, sbClass);
        setSbMsg({ ok: true, text: `Connection theek hai: table "${r.table}", images bucket "${r.bucket}".` });
      } else {
        if (sbProblems.length) throw new Error(sbProblems[0]);
        await applyConfirmed(sbGroups, sbTarget); // the subject / chapter you confirmed
        const r = await sendToSupabase({ password: sbPw, target: sbTarget, cls: sbClass, again: sbAgain, onProgress: p => { sent = p.done; setSbProg(p); } });
        setSbMsg({ ok: true, text: r.total ? `${r.sent} questions ${CLASSES[sbClass]} ${TARGETS[sbTarget]} (${sbTable}) mein save ho gaye.` : "Sab pehle se bheje hue hain. Dobara bhejna ho to \"Add again\" dabao." });
        await refresh();
        setSbGroups(null); await loadGroups(new Set());
      }
    } catch (e) {
      setSbMsg({ ok: false, text: e.message.slice(0, 400) + (sent ? ` · ${sent} bhej diye the, wo save hain; dobara dabao to baaki jayenge.` : "") });
      await refresh();
    } finally { setSbBusy(false); }
  }

  /* -------------------------------- test -------------------------------- */
  const [testChapter, setTestChapter] = useState("");
  const [testShuffle, setTestShuffle] = useState(false);
  function startTest() {
    let qs = allQuestions.filter(q => !testChapter || q.chapter_name_en === testChapter);
    if (!qs.length) return flash("Is chapter mein koi question nahi hai.");
    if (testShuffle) qs = qs.map(q => [Math.random(), q]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    setTest({ qs, idx: 0, answers: {}, lang: "en", seconds: 0, submitted: false, showResult: false });
  }

  const nav = [
    { id: "upload", label: "PDF Import", icon: UploadCloud },
    { id: "review", label: "Review (Admin)", icon: ShieldCheck, count: pending.length },
    { id: "database", label: "Question Bank", icon: Database, count: allQuestions.length },
    { id: "test", label: "Test", icon: ClipboardList }
  ];
  const titles = { upload: "PDF extraction", review: "Admin review", database: "Question bank", test: "Practice test" };
  const diagramProps = { geminiKey, model: modelName, flash, withPdf: new Set(imports.filter(im => im.has_pdf).map(im => im.id)) };
  if (test) return <TestScreen test={test} setTest={setTest} />;

  return <div className="app-shell">
    <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
      <div className="brand"><div className="brand-mark">L</div><div><b>Learniq</b><small>QUESTION STUDIO</small></div><button className="mobile-close" onClick={() => setMenuOpen(false)}><X size={18} /></button></div>
      <div className="side-label">WORKSPACE</div>
      {nav.map(n => <button key={n.id} className={`nav-item ${page === n.id ? "active" : ""}`} onClick={() => { setPage(n.id); setMenuOpen(false); }}><n.icon size={18} /><span>{n.label}</span>{n.count > 0 && <em className={n.id === "review" ? "warn" : ""}>{n.count}</em>}</button>)}
      <div className="sidebar-bottom"><div className="local-pill"><span></span> Local database active</div><p>IndexedDB · Data stays in this browser</p>{server?.online && <button className="link-btn" onClick={async () => { await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ logout: true }) }); location.reload(); }}>Logout</button>}</div>
    </aside>
    <main className="main">
      <header className="topbar"><button className="hamburger" onClick={() => setMenuOpen(true)}><Menu /></button><div><div className="crumb">LEARNIQ <span>/</span> {nav.find(n => n.id === page)?.label.toUpperCase()}</div><h1>{titles[page]}</h1></div><div className="top-right"><span className="model-chip"><Zap size={14} /> {modelName}</span><div className="avatar">L</div></div></header>

      {page === "upload" && <section className="content">
        <div className="intro"><div><div className="eyebrow">EXTRACTION WORKSPACE</div><h2>Turn a question PDF into your question bank.</h2><p>Har page: 1 call extract (English + Hindi PDF se jaisi chhapi hai, koi AI translation nahi), 1 call solve (sirf explanation ke liye), phir doosri jaanch mein sab kuch PDF ki photo se dobara milaya jata hai. Answer hamesha PDF wala rehta hai; Gemini ka answer alag aaye to explanation PDF answer ke hisaab se banti hai aur question Review mein jata hai. Explanation English + Hindi dono mein. Diagram wale questions Review mein.</p></div><div className="intro-art"><FileText size={34} /><span>PDF</span></div></div>
        <div className="stats"><div className="stat-card"><span>Questions saved</span><b>{allQuestions.length}</b><small>In this browser</small></div><div className="stat-card"><span>Review mein</span><b>{pending.length}</b><small>Admin ka faisla chahiye</small></div><div className="stat-card"><span>Chapters</span><b>{chapters.length}</b><small>In question bank</small></div></div>
        <div className="panel upload-panel">
          <div className="panel-head"><div><h3>New PDF import</h3><p>Chapter PDF ki headings se khud aata hai. Neeche wala chapter sirf tab lagega jab PDF mein heading na ho.</p></div><span className="step">01 / IMPORT</span></div>
          <div className="form-grid">
            <label>Subject<select value={subject} onChange={e => setSubject(e.target.value)}><option value="">Auto-detect (PDF se)</option><option>Physics</option><option>Chemistry</option><option>Mathematics</option><option>Biology</option></select></label>
            <label>Model<input value={model} onChange={e => setModel(e.target.value)} placeholder={DEFAULT_MODEL} /><small>Jaise gemini-2.5-flash, gemini-2.5-flash-lite. Thinking model ke hisaab se kam rakhi jaati hai.</small></label>
            <label>Chapter (agar PDF mein heading na ho) · English<input value={chapterEn} onChange={e => setChapterEn(e.target.value)} placeholder="Khali = file ka naam" /></label>
            <label>Chapter · Hindi<input value={chapterHi} onChange={e => setChapterHi(e.target.value)} placeholder="Khali = English wala" /></label>
            <label>Requests / minute<input type="number" min="1" max="1000" value={rpm} onChange={e => setRpm(Math.max(1, Number(e.target.value) || 1))} /><small>AI Studio mein apne model ki RPM limit dekh kar daalo.</small></label>
            <label>Ek saath calls<input type="number" min="1" max="16" value={parallel} onChange={e => setParallel(Math.min(16, Math.max(1, Number(e.target.value) || 1)))} /><small>Saare pages is ek limit mein chalte hain. 429 par apne aap rukte hain.</small></label>
            <label>Doosri jaanch<select value={proof ? "1" : "0"} onChange={e => setProof(e.target.value === "1")}><option value="1">Haan, PDF se dobara milao (behtar)</option><option value="0">Nahi (kam calls, zyada galtiyan)</option></select><small>Har 10 questions par 1 extra Gemini call. Galti chhoti-chhoti theek hoti hai, shak wala question Review mein jata hai.</small></label>
          </div>
          <label className={`dropzone ${file ? "has-file" : ""}`} htmlFor="pdf-file"><input id="pdf-file" type="file" accept="application/pdf,.pdf" onChange={e => setFile(e.target.files?.[0] || null)} /><div className="upload-icon"><UploadCloud size={24} /></div><b>{file ? file.name : "Drop your PDF here, or browse"}</b><span>{file ? `${(file.size / 1024 / 1024).toFixed(2)} MB · Ready to extract` : "PDF files only"}</span><small>PDF</small></label>
          {server?.offline ? <div className="server-note bad"><AlertCircle size={16} /> API server nahi mila. App ko <code>npm run dev</code> se chalao.</div>
            : server?.gemini ? <div className="server-note ok"><CheckCircle2 size={16} /> Gemini key server par hai — browser mein koi key nahi jaati.</div>
            : server?.online ? <div className="server-note bad"><AlertCircle size={16} /> Vercel (learniq project) mein <code>GEMINI_API_KEY</code> daalo, phir Redeploy karo.</div>
            : <div className="key-row"><div className="key-title"><KeyRound size={17} /><div><b>Gemini API key</b><small>Sirf local testing ke liye. Behtar: <code>.env</code> mein GEMINI_API_KEY.</small></div></div><div className="key-input"><input type={showKey ? "text" : "password"} value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="Paste your Google AI Studio API key" /><button onClick={() => setShowKey(!showKey)}>{showKey ? "Hide" : "Show"}</button></div></div>}
          <div className="run-row"><div className="run-note"><Zap size={16} /><span>Har page ke baad progress save · ruk jaye to Resume</span></div><button className="primary-btn" disabled={busy || jsonBusy || !file} onClick={() => runExtraction()}>{busy ? <><span className="spinner" /> Processing…</> : <><Zap size={17} /> Extract questions</>}</button></div>
          {(busy || progress.label) && <div className="progress-wrap"><div className="progress-label"><b>{progress.label}</b><span>{progress.total ? `${progress.done}/${progress.total}` : ""}</span></div><div className="progress-track"><div className={!progress.total && busy ? "indeterminate" : ""} style={{ width: `${progress.total ? progress.done / progress.total * 100 : busy ? 30 : 100}%` }} /></div></div>}
        </div>

        <JsonImport disabled={busy} busy={jsonBusy} setBusy={setJsonBusy} addLog={addLog} goReview={() => setPage("review")} onSaved={refresh}
          noGemini={server?.offline ? "API server nahi mila. App ko npm run dev se chalao." : !server?.gemini && (server?.online || !apiKey.trim()) ? "Gemini key nahi hai." : ""}
          onSave={q => { clearStop(); configureLimiter({ rpm, maxInFlight: parallel }); return saveJson({ ...q, key: geminiKey, model: modelName, log: addLog }); }} />

        {runs.length > 0 && <div className="panel runs">
          <div className="panel-head"><div><h3>Adhoore imports</h3><p>Ye run beech mein ruk gaye (daily limit, internet, ya tab band). Jitne pages ho chuke woh save hain; Resume abhi wale model / key se aage chalega.</p></div><span className="step">RESUME</span></div>
          {runs.map(r => <div key={r.id} className="run-item">
            <div><b>{r.file_name}</b><small>{r.progress_text || "shuru hi hua tha"} · {r.updated_at ? new Date(r.updated_at).toLocaleString() : ""}{r.status === "running" && !busy ? " · beech mein band hua" : ""}</small>{r.error && <small className="run-error"><AlertCircle size={13} /> {r.error.slice(0, 200)}</small>}</div>
            <div className="run-actions"><button className="primary-btn" disabled={busy || jsonBusy} onClick={() => runExtraction(r.id)}><Zap size={15} /> Resume</button><button className="icon-btn danger" disabled={busy} onClick={() => dropRun(r)}><Trash2 size={14} /></button></div>
          </div>)}
        </div>}

        {report && <Report report={report} goReview={() => setPage("review")} />}
        <div className="panel activity"><div className="panel-head"><div><h3>Recent activity</h3><p>Live extraction events</p></div><span className="live-dot">LIVE</span></div>{logs.length ? logs.map(l => <div className="log" key={l.id}><span className="log-dot" /><span>{l.text}</span><time>{l.time}</time></div>) : <div className="empty-activity"><Clock3 size={18} /> Extraction activity will appear here.</div>}</div>
      </section>}

      {page === "review" && <section className="content">
        <div className="page-heading"><div><div className="eyebrow">ADMIN PANEL · REVIEW</div><h2>Questions jinpe aapka faisla chahiye</h2><p>Yahan wo questions hain jinme diagram hai, PDF mein answer nahi tha, explanation nahi bani, ya koi check fail hua (khali/same option, figure nahi mila, English/Hindi text PDF mein nahi mila). Answer PDF wala hi hai. "Gemini se theek karo" se Gemini PDF se question dobara padh kar text, Hindi, formula aur explanation theek karta hai (answer nahi badalta). Phir check karke Approve karo, ya "Sab approve karo".</p></div>
          {pending.length > 0 && <div className="review-bulk">
            <button className="soft-btn" disabled={!!reviewBusy || busy} onClick={fixAllReview}><Sparkles size={15} /> {reviewBusy.startsWith("Theek") ? reviewBusy : "Sab Gemini se theek karo"}</button>
            <button className="primary-btn" disabled={!!reviewBusy || fixing.size > 0} onClick={approveAllReview}><CheckCircle2 size={16} /> {reviewBusy.startsWith("Approve") ? reviewBusy : `Sab approve karo (${pending.length})`}</button>
          </div>}</div>
        {pending.length ? <div className="review-list">{pending.map(it => <ReviewCard key={`${it.id}:${it.fixed_at || ""}`} item={it} onApprove={approve} onReject={reject} onFix={fixReview} fixing={fixing.has(it.id)} diagramProps={diagramProps} />)}</div>
          : <div className="empty-test"><CheckCircle2 size={34} /><h3>Review ke liye kuch nahi hai</h3><p>Saare questions save ho chuke hain.</p></div>}
      </section>}

      {page === "database" && <section className="content wide-content">
        <div className="page-heading"><div><div className="eyebrow">LOCAL SUPABASE · TABLE EDITOR</div><h2>Questions</h2><p>Is computer ka local database (asli Supabase mein "Supabase mein bhejo" se jata hai) · {allQuestions.length} records · PDF order</p></div><div className="head-actions">{(brokenCount > 0 || hindiBusy) && <button className="soft-btn" onClick={repairHindi} disabled={!!hindiBusy || busy}><Sparkles size={16} /> {hindiBusy || `Tooti Hindi theek karo (${brokenCount})`}</button>}<button className="soft-btn" onClick={() => setWordsOpen(true)} disabled={!allQuestions.length}><SpellCheck size={16} /> Shabd theek karo{wordHits ? ` (${wordHits})` : ""}</button><button className="soft-btn" onClick={() => setChecking(tickedIds)} disabled={!allQuestions.length || busy}><Sparkles size={16} /> Gemini se check karo{tickedIds.length ? ` (${tickedIds.length})` : ""}</button><button className="soft-btn primary-soft" onClick={openSupabase} disabled={!allQuestions.length}><CloudUpload size={16} /> Supabase mein bhejo</button><button className="soft-btn primary-soft" onClick={() => setPdfOpts({ lang: "both", answers: "end", title: "", source: pdfSources[0]?.value || "table" })} disabled={!allQuestions.length}><FileText size={16} /> Download PDF</button><button className="soft-btn" onClick={exportCsv}><Download size={16} /> Export CSV</button><button className="soft-btn danger" onClick={deleteAll} disabled={!allQuestions.length && !pending.length}><Trash2 size={16} /> Delete all</button></div></div>
        <div className="table-toolbar"><div className="toolbar-left"><div className="searchbox"><Search size={17} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search any column…" /></div><select className="chapter-select" value={chapterFilter} onChange={e => setChapterFilter(e.target.value)}><option value="">All chapters</option>{chapters.map(c => <option key={c}>{c}</option>)}</select></div><span>{filtered.length} rows</span></div>
        <div className="table-wrap full-table"><table><thead><tr><th><input type="checkbox" aria-label="Sab chuno" checked={!!filtered.length && filtered.every(q => ticked.has(q.id))} onChange={e => tick(filtered.map(q => q.id), e.target.checked)} /></th><th>PDF Q.</th>{COLUMNS.map(c => <th key={c}>{c}</th>)}<th>diagram</th><th></th></tr></thead><tbody>
          {filtered.map(q => <tr key={q.id}><td><input type="checkbox" aria-label={`Question ${q.question_number || q.id} chuno`} checked={ticked.has(q.id)} onChange={e => tick([q.id], e.target.checked)} /></td><td>{q.question_number || "—"}</td>{COLUMNS.map(c => <td key={c} className={`${c === "id" ? "id-cell" : ""} ${c.endsWith("_hi") ? "hindi-cell" : ""}`}>{c === "correct_option" ? <span className="answer-tag">{q[c]}</span> : c === "created_at" ? (q[c] ? new Date(q[c]).toLocaleString() : "—") : <div className="cell-clamp" title={q[c]}>{q[c] || <span className="null">NULL</span>}</div>}</td>)}<td>{shownDiagram(q) || q.option_diagram ? <img className="thumb" src={shownDiagram(q) || q.option_diagram} alt="diagram" /> : <span className="null">—</span>}</td><td className="actions-cell"><button className="icon-btn" disabled={busy} onClick={() => setChecking([q.id])}>✨ Gemini</button><button className="icon-btn" onClick={() => setEditing({ ...q })}>Edit</button><button className="icon-btn danger" onClick={() => deleteQuestion(q.id)}><Trash2 size={15} /></button></td></tr>)}
          {!filtered.length && <tr><td colSpan={COLUMNS.length + 4}><div className="empty-table"><Database size={25} /><b>No questions yet</b><span>Upload a PDF to populate this table.</span></div></td></tr>}
        </tbody></table></div>
      </section>}

      {page === "test" && <section className="content">
        <div className="panel test-setup">
          <div className="panel-head"><div><h3>Start a practice test</h3><p>Questions are fetched from your local database.</p></div><span className="step">{allQuestions.length} QUESTIONS</span></div>
          {allQuestions.length ? <>
            <div className="form-grid">
              <label>Chapter<select value={testChapter} onChange={e => setTestChapter(e.target.value)}><option value="">All chapters ({allQuestions.length})</option>{chapters.map(c => <option key={c} value={c}>{c} ({allQuestions.filter(q => q.chapter_name_en === c).length})</option>)}</select></label>
              <label>Order<select value={testShuffle ? "1" : "0"} onChange={e => setTestShuffle(e.target.value === "1")}><option value="0">Same as PDF</option><option value="1">Shuffle</option></select></label>
            </div>
            <button className="primary-btn" onClick={startTest}><ClipboardList size={17} /> Start test</button>
          </> : <div className="empty-test"><BookOpen size={34} /><h3>No questions yet</h3><p>First upload a question PDF.</p><button className="primary-btn" onClick={() => setPage("upload")}>Go to PDF Import</button></div>}
        </div>
      </section>}
    </main>
    {notice && <div className="toast">{notice}</div>}

    {pdfOpts && <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && setPdfOpts(null)}><div className="edit-modal pdf-modal">
      <div className="modal-head"><h3>Download PDF</h3><button className="icon-btn" onClick={() => setPdfOpts(null)}><X /></button></div>
      <label>Kaun si PDF ke questions?<select value={pdfOpts.source} onChange={e => setPdfOpts({ ...pdfOpts, source: e.target.value })}>
        {pdfSources.map(src => <option key={src.value} value={src.value}>{src.label} · {src.qs.length} Q{src.created_at ? ` · ${new Date(src.created_at).toLocaleString()}` : ""}</option>)}
        <option value="table">Table mein jo dikh raha hai ({filtered.length} Q{chapterFilter ? ` · ${chapterFilter}` : ""}{query ? " · search" : ""})</option>
      </select></label>
      <p className="pdf-note">Sirf us PDF ke questions aayenge, PDF wale order mein, 1, 2, 3… number se. Review mein ruke questions approve hone ke baad hi aayenge.</p>
      <label>Title<input value={pdfOpts.title} onChange={e => setPdfOpts({ ...pdfOpts, title: e.target.value })} placeholder="Khali chhodo to chapter ka naam aayega" /></label>
      <label>Language<select value={pdfOpts.lang} onChange={e => setPdfOpts({ ...pdfOpts, lang: e.target.value })}><option value="both">English + Hindi (dono)</option><option value="en">Sirf English</option><option value="hi">Sirf Hindi</option></select></label>
      <label>Answers<select value={pdfOpts.answers} onChange={e => setPdfOpts({ ...pdfOpts, answers: e.target.value })}><option value="end">Answer key end mein</option><option value="inline">Har question ke neeche answer + solution</option><option value="none">Answers nahi (sirf question paper)</option></select></label>
      <button className="primary-btn" onClick={() => downloadPdf(pdfOpts)}><Download size={17} /> Download PDF</button>
    </div></div>}

    {sbOpen && <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && !sbBusy && setSbOpen(false)}><div className="edit-modal pdf-modal sb-modal">
      <div className="modal-head"><h3>Asli Supabase mein bhejo</h3><button className="icon-btn" disabled={sbBusy} onClick={() => setSbOpen(false)}><X /></button></div>
      {server && !server.supabase && <p className="bad-note">learniq/.env mein <code>LEARNIQ_SERVER_URL=https://TUMHARI-SITE.vercel.app</code> daalo aur <code>npm run dev</code> dobara chalao.</p>}
      {sbStep === "choose" ? <>
        <p className="sb-question">Ye questions kis class ke hain?</p>
        <div className="sb-targets">
          {Object.entries(CLASSES).map(([c, label]) => <button key={c} className={`soft-btn ${sbClass === c ? "picked" : ""}`} onClick={() => setSbClass(c)}><b>{label} class</b><small>Class {c}</small></button>)}
        </div>
        <p className="sb-question">Ye questions kahan save karne hain: Questions ya PYQ?</p>
        <div className="sb-targets">
          <button className={`soft-btn ${sbTarget === "questions" ? "picked" : ""}`} onClick={() => setSbTarget("questions")}><b>Questions</b><small>chapter-wise practice</small></button>
          <button className={`soft-btn ${sbTarget === "pyq" ? "picked" : ""}`} onClick={() => setSbTarget("pyq")}><b>PYQ</b><small>year PDF se, na ho to khali</small></button>
        </div>
        {sbTable && <p className="pdf-note">Ye questions table <b>{sbTable}</b> mein jayenge.</p>}
        <div className="dt-actions"><button className="primary-btn" disabled={!sbTable} onClick={goConfirm}>Aage</button></div>
      </> : <>
        <p className="pdf-note">Table: <b>{CLASSES[sbClass]} {TARGETS[sbTarget]}</b> ({sbTable}) · <button className="link-btn" disabled={sbBusy} onClick={() => { setSbStep("choose"); setSbGroups(null); setSbMsg(null); }}>badlo</button><br />
          {sbGroups ? <><b>{sbCount}</b> questions jayenge (jo is table mein abhi tak nahi bheje, ya "Add again" wale). Neeche PDF se pehchana gaya subject aur chapter likha hai — check karo, zarurat ho to badlo.</> : "Questions gin rahe hain…"} Review wale questions approve hone ke baad hi jayenge.</p>
        {sbGroups?.map((g, i) => <div className="sb-group" key={g.key}>
          <div className="sb-group-head"><b>{g.file || "PDF"}</b><span>{g.ids.length} questions</span></div>
          <div className="sb-grid">
            <label>Subject<input value={g.subject} disabled={sbBusy} onChange={e => patchGroup(i, { subject: e.target.value })} /></label>
            <label>Chapter (English)<input value={g.chapter_name_en} disabled={sbBusy} onChange={e => patchGroup(i, { chapter_name_en: e.target.value })} /></label>
            <label>Chapter (Hindi)<input value={g.chapter_name_hi} disabled={sbBusy} onChange={e => patchGroup(i, { chapter_name_hi: e.target.value })} /></label>
          </div>
        </div>)}
        {sbSent.length > 0 && <div className="sb-sent">
          <p className="sb-question">Pehle bheje hue</p>
          <p className="pdf-note">Ye apne aap dobara nahi jate. Supabase se delete kar diya tha, ya yahan edit kiya hai (✎)? "Add again" dabao, phir neeche save karo. Jo question Supabase mein abhi bhi hai uski copy nahi banegi, wahi row yahan wale data se badal jayegi.</p>
          {sbSent.map(g => { const ids = g.items.map(x => x.id), picked = ids.filter(id => sbAgain.has(id)).length; return <div className="sb-group" key={g.key}>
            <div className="sb-group-head"><b>{g.file || "PDF"} · {g.chapter}</b><button className={`soft-btn ${picked === ids.length ? "picked" : ""}`} disabled={sbBusy} onClick={() => toggleAgain(ids, picked !== ids.length)}><CloudUpload size={14} /> {picked === ids.length ? "Rehne do" : `Add again (${ids.length})`}</button></div>
            <details><summary>Sirf kuch questions chuno{picked ? ` · ${picked} chune` : ""}</summary><div className="sb-chips">{g.items.map(x => <button key={x.id} aria-pressed={sbAgain.has(x.id)} className={sbAgain.has(x.id) ? "on" : ""} disabled={sbBusy} onClick={() => toggleAgain([x.id], !sbAgain.has(x.id))}>Q{x.n}{x.changed ? " ✎" : ""}</button>)}</div></details>
          </div>; })}
        </div>}
        {sbProblems.map(p => <p className="bad-note" key={p}>{p}</p>)}
        <label>Admin password (Vercel ka ADMIN_PASSWORD)<input type="password" autoComplete="current-password" value={sbPw} onChange={e => setSbPw(e.target.value)} disabled={sbBusy} /></label>
        {sbProg && <div className="progress-wrap"><div className="progress-label"><span>Bhej rahe hain…</span><span>{sbProg.done}/{sbProg.total}</span></div><div className="progress-track"><div style={{ width: `${sbProg.total ? (sbProg.done / sbProg.total) * 100 : 0}%` }} /></div></div>}
        {sbMsg && <p className={sbMsg.ok ? "ok-note" : "bad-note"}>{sbMsg.text}</p>}
        <div className="dt-actions"><button className="soft-btn" disabled={sbBusy} onClick={() => sbRun("check")}>Connection check</button><button className="primary-btn" disabled={sbBusy || !sbCount || sbProblems.length > 0} onClick={() => sbRun("send")}>{sbBusy ? <span className="spinner" /> : <CloudUpload size={17} />} {sbCount ? `Haan, sahi hai — ${sbCount} questions save karo` : "Bhejne ko kuch nahi"}</button></div>
      </>}
      {sbStep === "choose" && sbMsg && <p className={sbMsg.ok ? "ok-note" : "bad-note"}>{sbMsg.text}</p>}
    </div></div>}

    {wordsOpen && <WordCheck all={allQuestions} words={words} refresh={refresh} onClose={() => setWordsOpen(false)} />}
    {checking && <GeminiCheck ids={checking} chat={chat} setChat={setChat} all={allQuestions} onFind={findByText} onRun={runCheck} onUndo={async id => { await undoSaved(id); await refresh(); }} onClose={() => { setChecking(null); setTicked(new Set()); }} />}
    {editing && <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && setEditing(null)}><div className="edit-modal">
      <div className="modal-head"><h3>Edit question #{editing.id}{editing.question_number ? ` · PDF Q${editing.question_number}` : ""}{editing.page ? ` · page ${editing.page}` : ""}</h3><button className="icon-btn" onClick={() => setEditing(null)}><X /></button></div>
      <DiagramTools row={editing} onPatch={patch => setEditing(e => ({ ...e, ...patch }))} {...diagramProps} />
      <div className="edit-grid">
        {COLUMNS.filter(c => !["id", "created_at", "correct_option"].includes(c)).map(c => <label key={c} className={c.startsWith("question") || c.startsWith("solution") ? "span2" : ""}>{c}{c.startsWith("question") || c.startsWith("solution") ? <textarea value={editing[c] || ""} onChange={e => setEditing({ ...editing, [c]: e.target.value })} /> : <input value={editing[c] || ""} onChange={e => setEditing({ ...editing, [c]: e.target.value })} />}</label>)}
        <label>correct_option<select value={editing.correct_option} onChange={e => setEditing({ ...editing, correct_option: e.target.value })}>{["A", "B", "C", "D"].map(x => <option key={x}>{x}</option>)}</select></label>
      </div>
      <button className="primary-btn" onClick={saveEdit}>Save changes</button>
    </div></div>}
  </div>;
}

/* ============================ IMPORT JSON ============================ */
function JsonImport({ disabled, busy, setBusy, noGemini, onSave, onSaved, goReview, addLog }) {
  const [file, setFile] = useState(null);   // { name, prepared }
  const [check, setCheck] = useState(true);
  const [prog, setProg] = useState(null);
  const [say, setSay] = useState(null);     // { bad, text, review }
  const input = useRef(null);
  async function choose(f) {
    if (!f) return;
    setSay(null); setFile(null); setBusy(true);
    try {
      if (!/\.json$/i.test(f.name)) throw new Error("Sirf .json file chuno.");
      setFile({ name: f.name, prepared: await prepareJson(readJson(await f.text())) });
    } catch (e) { setSay({ bad: true, text: `${e.message} Kuch save nahi hua.` }); }
    setBusy(false);
  }
  async function save() {
    if (check && noGemini) return setSay({ bad: true, text: `${noGemini} "Gemini se answer check karo" ka tick hatao, ya pehle ise theek karo.` });
    setBusy(true); setSay(null);
    try {
      const r = await onSave({ prepared: file.prepared, fileName: file.name, check, progress: setProg });
      setFile(null); setSay({ text: `${r.saved} questions Question Bank mein, ${r.held} Review mein.`, review: r.held > 0 });
      addLog(`✔ ${file.name}: ${r.saved} save · ${r.held} Review mein`);
      await onSaved();
    } catch (e) { setSay({ bad: true, text: `Save nahi hua: ${String(e.message).slice(0, 200)}` }); }
    setProg(null); setBusy(false);
  }
  const p = file?.prepared, why = new Map();
  p?.items.forEach(it => [...it.reasons, it.repeat].filter(Boolean).forEach(r => { const k = r.replace(/ \(.*$/, ""); why.set(k, (why.get(k) || 0) + 1); }));
  return <div className="panel json-panel">
    <div className="panel-head"><div><h3>Import JSON</h3><p>Taiyar questions ki .json file. Ye pehle isi computer ke Question Bank mein aate hain, phir "Supabase mein bhejo" se jate hain.</p></div><span className="step">JSON</span></div>
    <input ref={input} type="file" accept=".json,application/json" hidden aria-label="JSON file" onChange={e => { choose(e.target.files?.[0]); e.target.value = ""; }} />
    {!p && <button className="soft-btn" disabled={busy || disabled} onClick={() => input.current.click()}><FileJson size={16} /> {busy ? "File padh rahe hain…" : "JSON file chuno"}</button>}
    {p && <>
      <dl className="json-info"><div><dt>File</dt><dd>{file.name}</dd></div><div><dt>Subject</dt><dd>{p.subject || "(khali)"}</dd></div><div><dt>Chapter</dt><dd>{p.chapter_name_en || "(khali)"}{p.chapter_name_hi ? ` / ${p.chapter_name_hi}` : ""}</dd></div>
        <div><dt>Total</dt><dd>{p.total}</dd></div><div><dt>Sahi (Question Bank)</dt><dd className="ok-cell">{p.clean}</dd></div><div><dt>Review</dt><dd className={p.review ? "warn-cell" : ""}>{p.review}</dd></div></dl>
      {why.size > 0 && <ul className="json-why">{[...why].map(([k, n]) => <li key={k}>{k}: {n}</li>)}</ul>}
      <label className="json-check"><input type="checkbox" checked={check} disabled={busy} onChange={e => setCheck(e.target.checked)} /><span>Gemini se answer check karo<small>Gemini khud hal karta hai, use file ka answer nahi dikhta. Answer alag aaye to question Review mein jata hai, isliye Review ki ginti badh sakti hai. Har 10 questions = 1 call.</small></span></label>
      {prog && <div className="progress-wrap"><div className="progress-label"><b>Answer check ho rahe hain…</b><span>{prog.done}/{prog.total}</span></div><div className="progress-track"><div style={{ width: `${prog.total ? prog.done / prog.total * 100 : 0}%` }} /></div></div>}
      <div className="dt-actions"><button className="primary-btn" disabled={busy || disabled} onClick={save}>{busy ? <span className="spinner" /> : <CheckCircle2 size={16} />} Save karo</button><button className="soft-btn" disabled={busy} onClick={() => { setFile(null); setSay(null); }}>Cancel</button></div>
    </>}
    {say && <p className={`check-note ${say.bad ? "bad" : "ok"}`}>{say.bad ? <AlertCircle size={13} /> : <CheckCircle2 size={13} />} {say.text}{say.review && <button className="link-btn" onClick={goReview}>Review kholo</button>}</p>}
  </div>;
}

/* ============================== REPORT ============================== */
function Report({ report, goReview }) {
  const s = report.summary;
  return <div className="panel report">
    <div className="panel-head"><div><h3>Import report · {report.subject}</h3><p>Model: {report.model} · {report.pageCount} pages · {fmtTime(report.seconds)} · {report.apiCalls} API calls{report.api.rateLimited ? ` · ${report.api.rateLimited}× rate-limit par ruke` : ""}</p></div><span className="step">02 / REPORT</span></div>
    <div className="report-stats">
      <div><b>{s.total}</b><span>Questions mile</span></div>
      <div className="ok"><b>{s.saved}</b><span>Save hue (PDF answer + explanation)</span></div>
      <div className="flag"><b>{s.held}</b><span>Review mein</span></div>
      <div><b>{s.figures}</b><span>Figures crop hue</span></div>
      <div><b>{report.apiCalls}</b><span>API calls</span></div>
      <div><b>{fmtTime(report.seconds)}</b><span>Total time</span></div>
    </div>
    <div className="table-wrap chapter-table"><table><thead><tr><th>Chapter</th><th>Mile</th><th>Save</th><th>Review</th><th>Missing numbers</th><th>Answer key</th></tr></thead><tbody>
      {report.chapters.map((c, i) => <tr key={i}><td><b>{c.name_en}</b>{c.name_hi && c.name_hi !== c.name_en ? <small className="hi"> · {c.name_hi}</small> : null}</td><td>{c.found}</td><td className="ok-cell">{c.saved}</td><td className={c.review ? "warn-cell" : ""}>{c.review}</td><td className={c.missing.length ? "warn-cell" : ""}>{c.missing.length ? c.missing.join(", ") : "—"}</td><td>{c.answerKey || "—"}</td></tr>)}
    </tbody></table></div>
    {report.failedPages.length > 0 && <div className="failed-pages">{report.failedPages.map(f => <p key={f.page} className="report-note bad-note"><AlertCircle size={14} /> Page {f.page} extract nahi hua (3 koshish ke baad): {f.error} — is page ke questions missing honge. Resume / dobara import karo.</p>)}</div>}
    {(s.joined > 0 || s.foundOnRetry > 0) && <p className="report-note ok-note"><CheckCircle2 size={14} /> {s.joined ? `${s.joined} questions do pages mein bante the, jode gaye. ` : ""}{s.foundOnRetry ? `${s.foundOnRetry} missing questions dobara dhoondhne par mile.` : ""}</p>}
    {s.held > 0 && <>
      <button className="soft-btn primary-soft review-link" onClick={goReview}><ShieldCheck size={16} /> {s.held} questions Review page par dekho</button>
      <div className="report-list">{report.items.slice(0, 60).map(it => <div key={it.key} className="report-item">
        <div className="report-head"><b>Q{it.n}</b><span className="vbadge held">review</span><small>page {it.page} · {it.chapter}</small></div>
        {it.reasons.map((r, i) => <p key={i} className="report-note"><AlertCircle size={14} /> {r}</p>)}
      </div>)}{report.items.length > 60 && <p className="report-note">…aur {report.items.length - 60} (Review page par sab hain)</p>}</div>
    </>}
  </div>;
}

/* ========================= DIAGRAM TOOLS ========================= */
// Shows the original crop, the approved clean version and a new candidate side by side.
// onPatch({ diagram | option_diagram | diagram_svg | diagram_spec }) — the caller decides where it is saved.
function DiagramTools({ row, onPatch, geminiKey, model, flash, withPdf }) {
  const [crop, setCrop] = useState(null); // "diagram" | "option_diagram"
  const [upload, setUpload] = useState(null); // the same, for an image from the computer or the clipboard
  const [cand, setCand] = useState(null);
  const [busy, setBusy] = useState(false);
  const canCrop = !!withPdf?.has(row.import_id); // a JSON import has no PDF
  async function makeClean() {
    setBusy(true);
    try {
      clearStop();
      const r = await makeCleanDiagram({ image: row.diagram, key: geminiKey, model });
      if (r.kind === "none") flash(`Clean version nahi bana: ${r.note}`); else setCand(r);
    } catch (e) { flash(`Clean version fail: ${e.message.slice(0, 140)}`); }
    finally { setBusy(false); }
  }
  return <div className="diagram-tools">
    {(row.diagram || row.option_diagram) && <div className="dt-row">
      {row.diagram && <figure><img src={row.diagram} alt="original figure" /><figcaption>Original crop</figcaption></figure>}
      {row.diagram_svg && <figure className="clean"><img src={svgUrl(row.diagram_svg)} alt="clean figure" /><figcaption>Clean version (approved — yahi dikhega) <button className="link-btn" onClick={() => onPatch({ diagram_svg: "", diagram_spec: "" })}>hatao</button></figcaption></figure>}
      {cand && <figure className="cand"><img src={svgUrl(cand.svg)} alt="clean candidate" /><figcaption>Naya clean version{cand.note ? ` · ${cand.note}` : ""}<span className="dt-cand-actions"><button className="primary-btn small" onClick={() => { onPatch({ diagram_svg: cand.svg, diagram_spec: cand.spec || "" }); setCand(null); }}>Approve</button><button className="icon-btn" onClick={() => setCand(null)}>Discard</button></span></figcaption></figure>}
      {row.option_diagram && <figure><img src={row.option_diagram} alt="option figures" /><figcaption>Options (A)–(D)</figcaption></figure>}
    </div>}
    <div className="dt-actions">
      <button className="icon-btn" disabled={!canCrop} title={canCrop ? "" : "Is import ki PDF nahi hai. Image upload karo."} onClick={() => setCrop("diagram")}><Crop size={13} /> {row.diagram ? "Figure re-crop" : "Figure crop karo"}</button>
      <button className="icon-btn" disabled={!canCrop} onClick={() => setCrop("option_diagram")}><Crop size={13} /> {row.option_diagram ? "Options re-crop" : "Options ki figure crop karo"}</button>
      <button className="icon-btn" onClick={() => setUpload("diagram")}><ImagePlus size={13} /> Figure: Image upload karo</button>
      <button className="icon-btn" onClick={() => setUpload("option_diagram")}><ImagePlus size={13} /> Options: Image upload karo</button>
      {row.diagram && <button className="icon-btn" disabled={busy} onClick={makeClean}><Sparkles size={13} /> {busy ? "Ban raha hai…" : "Make clean version"}</button>}
      {row.diagram && <button className="icon-btn danger" onClick={() => onPatch({ diagram: "", diagram_svg: "", diagram_spec: "" })}><Trash2 size={13} /> Figure hatao</button>}
      {row.option_diagram && <button className="icon-btn danger" onClick={() => onPatch({ option_diagram: "" })}><Trash2 size={13} /> Options figure hatao</button>}
    </div>
    {upload && <ImageModal title={upload === "diagram" ? "Figure" : "Options (A)–(D) ek hi image mein"} onClose={() => setUpload(null)}
      onSave={url => { onPatch(upload === "diagram" ? { diagram: url, diagram_svg: "", diagram_spec: "" } : optionPatch(row, url)); setUpload(null); }} />}
    {crop && <CropModal importId={row.import_id} page={row.page || 1} title={crop === "diagram" ? "Figure" : "Options (A)–(D) labels ke saath"} onClose={() => setCrop(null)}
      onSave={url => { onPatch({ [crop]: url, ...(crop === "diagram" ? { diagram_svg: "", diagram_spec: "" } : {}) }); setCrop(null); }} />}
  </div>;
}

// an options picture: empty option texts get "Figure (A)" / "चित्र (A)" …
const optionPatch = (row, url) => { const q = nameOptionFigures({ ...row, option_diagram: url }); return { option_diagram: url, ...Object.fromEntries(["a", "b", "c", "d"].flatMap(k => [`option_${k}_en`, `option_${k}_hi`]).filter(f => q[f] !== row[f]).map(f => [f, q[f]])) }; };

// "Image upload karo": choose a file, or paste a copied picture with Ctrl+V.
function ImageModal({ title, onSave, onClose }) {
  const [img, setImg] = useState("");
  const [err, setErr] = useState("");
  async function take(file) {
    if (!file) return;
    setErr("");
    try { setImg(await imageToDataUrl(file)); } catch (e) { setImg(""); setErr(e.message); }
  }
  useEffect(() => {
    const paste = e => { const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith("image/")); e.preventDefault(); if (f) take(f); else setErr("Clipboard mein image nahi hai. Pehle image copy karo."); };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, []);
  return <div className="modal-backdrop crop-backdrop" onClick={e => e.target === e.currentTarget && onClose()}><div className="edit-modal pdf-modal">
    <div className="modal-head"><h3>Image upload karo · {title}</h3><button className="icon-btn" aria-label="Band karo" onClick={onClose}><X /></button></div>
    <label className="dropzone image-drop"><input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { take(e.target.files?.[0]); e.target.value = ""; }} />
      {img ? <img src={img} alt="chuni hui image" /> : <><div className="upload-icon"><ImagePlus size={24} /></div><b>Image chuno, ya Ctrl+V se paste karo</b><span>PNG, JPG ya WebP. Badi image apne aap chhoti ho jayegi.</span></>}</label>
    {err && <p className="bad-note">{err}</p>}
    <div className="dt-actions"><button className="soft-btn" onClick={onClose}>Cancel</button><button className="primary-btn" disabled={!img} onClick={() => onSave(img)}>Ye image lagao</button></div>
  </div></div>;
}

// Manual re-crop: the PDF page is shown, drag a box around the figure, save.
function CropModal({ importId, page, title, onSave, onClose }) {
  const [pg, setPg] = useState(page);
  const [pageCount, setPageCount] = useState(0);
  const [img, setImg] = useState("");
  const [err, setErr] = useState("");
  const [box, setBox] = useState(null);   // [ymin, xmin, ymax, xmax] on 0–1000
  const [start, setStart] = useState(null);
  const [saving, setSaving] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    let off = false; setImg(""); setBox(null); setErr("");
    pdfFor(importId).then(async pdf => { setPageCount(pdf.pageCount); const url = await pdf.pageImage(pg - 1); if (!off) setImg(url); }).catch(e => !off && setErr(e.message));
    return () => { off = true; };
  }, [importId, pg]);
  const at = e => { const r = ref.current.getBoundingClientRect(); const c = v => Math.min(1000, Math.max(0, Math.round(v))); return [c((e.clientY - r.top) / r.height * 1000), c((e.clientX - r.left) / r.width * 1000)]; };
  const down = e => { e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); const p = at(e); setStart(p); setBox([p[0], p[1], p[0], p[1]]); };
  const move = e => { if (!start) return; const p = at(e); setBox([Math.min(start[0], p[0]), Math.min(start[1], p[1]), Math.max(start[0], p[0]), Math.max(start[1], p[1])]); };
  const up = () => setStart(null);
  async function save() {
    setSaving(true);
    try { const url = await (await pdfFor(importId)).crop(pg - 1, box, { pad: 0 }); if (!url) throw new Error("Box bahut chhota hai"); onSave(url); }
    catch (e) { setErr(e.message); setSaving(false); }
  }
  const ok = box && box[2] - box[0] > 15 && box[3] - box[1] > 15;
  return <div className="modal-backdrop crop-backdrop" onClick={e => e.target === e.currentTarget && onClose()}><div className="edit-modal crop-modal">
    <div className="modal-head"><h3>Re-crop · {title}</h3><button className="icon-btn" onClick={onClose}><X /></button></div>
    <div className="crop-bar">
      <button className="icon-btn" disabled={pg <= 1} onClick={() => setPg(pg - 1)}>‹ Page</button><span>Page {pg}{pageCount ? ` / ${pageCount}` : ""}</span><button className="icon-btn" disabled={pageCount && pg >= pageCount} onClick={() => setPg(pg + 1)}>Page ›</button>
      <span className="crop-hint">Figure ke chaaron taraf mouse se box banao{title.startsWith("Options") ? " — (A)–(D) labels bhi andar rakho" : ""}.</span>
      <button className="primary-btn small" disabled={!ok || saving} onClick={save}>{saving ? "Save…" : "Crop save karo"}</button>
    </div>
    {err && <p className="report-note bad-note"><AlertCircle size={14} /> {err}</p>}
    <div className="crop-stage">
      {img ? <div ref={ref} className="crop-page" onPointerDown={down} onPointerMove={move} onPointerUp={up}>
        <img src={img} alt={`page ${pg}`} draggable={false} />
        {box && <div className="crop-box" style={{ top: `${box[0] / 10}%`, left: `${box[1] / 10}%`, height: `${(box[2] - box[0]) / 10}%`, width: `${(box[3] - box[1]) / 10}%` }} />}
      </div> : !err && <div className="empty-activity"><span className="spinner dark" /> Page load ho raha hai…</div>}
    </div>
  </div></div>;
}

/* ===================== QUESTION BANK: GEMINI CHECK ===================== */
const FIELD_NAMES = { question_text_en: "Question (English)", question_text_hi: "Question (Hindi)", solution_short_en: "Explanation (English)", solution_short_hi: "Explanation (Hindi)", exam_year: "Exam year", diagram: "Diagram", option_diagram: "Options ka diagram",
  ...Object.fromEntries(["a", "b", "c", "d"].flatMap(k => [[`option_${k}_en`, `Option ${k.toUpperCase()} (English)`], [`option_${k}_hi`, `Option ${k.toUpperCase()} (Hindi)`]])) };
// A chat: the admin writes what is wrong (one line or a long list), Gemini finds the questions, corrects them and answers.
// The next message may refer to what was said before. ids given (ticked rows / one row): only those questions.
function GeminiCheck({ ids, all, chat, setChat, onFind, onRun, onUndo, onClose }) {
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  const byId = useMemo(() => new Map(all.map(q => [q.id, q])), [all]);
  const name = id => { const q = byId.get(id); return `Q${q?.question_number || id}`; };
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [chat.length, busy]);
  const patch = fn => setChat(c => c.map((t, i) => (i === c.length - 1 ? { ...t, ...fn(t) } : t))); // the turn being answered
  // what Gemini is told about its own earlier turns
  const history = chat.map(t => t.role === "admin" ? t : { role: "gemini", text: [t.text, ...(t.items || []).map(it => { const r = t.results[it.id]; return r?.changed?.length ? `${name(it.id)}: ${r.undone ? "taken back by the admin" : `corrected ${r.changed.join(", ")}`}` : r?.error ? `${name(it.id)}: failed` : ""; })].filter(Boolean).join("\n") });
  async function send() {
    const text = ask.trim(); if (busy || (!text && !ids.length)) return;
    setBusy(true); setAsk("");
    setChat(c => [...c, { role: "admin", text: text || "Poora question check karo" }, { role: "gemini", text: "", items: [], results: {}, busy: text ? "Samajh raha hoon, questions dhoondh raha hoon…" : "Shuru…" }]);
    try {
      const r = text ? await onFind({ text, history, ids }) : { items: ids.map(id => ({ id, instruction: "" })), message: "" };
      if (!r.items.length) return patch(() => ({ text: r.message || "Koi question nahi mila. PDF wala question number aur chapter likho." }));
      patch(() => ({ text: r.message, items: r.items }));
      if (r.items.length > 10) {
        const n = await countCalls(r.items);
        if (!confirm(`${r.items.length} questions mile. Sabko check karke theek karein? Lagbhag ${n} Gemini calls lagenge.`)) return patch(() => ({ text: `${r.message ? r.message + "\n" : ""}${r.items.length} questions mile the, kuch badla nahi gaya.`, items: [] }));
      }
      patch(() => ({ busy: "Theek kar raha hoon…" }));
      await onRun({ items: r.items, text: text || "Check every field against the page.", history, onOne: (id, res) => patch(t => ({ results: { ...t.results, [id]: res } })) });
    } catch (e) { patch(t => ({ bad: true, text: `${t.text ? t.text + "\n" : ""}Ruk gaya: ${String(e.message).slice(0, 200)}` })); }
    finally { patch(() => ({ busy: "" })); setBusy(false); }
  }
  async function undo(turn, id) { await onUndo(id); setChat(c => c.map((t, i) => (i === turn ? { ...t, results: { ...t.results, [id]: { ...t.results[id], undone: true } } } : t))); }
  // the last turn that changed a question is the one that can be taken back
  const lastFor = id => { for (let i = chat.length - 1; i >= 0; i--) if (chat[i].results?.[id]?.changed?.length) return i; return -1; };
  function report() {
    const cell = v => `"${(/^data:/.test(v) ? "(photo)" : String(v ?? "")).replace(/"/g, '""')}"`;
    const rows = chat.flatMap(t => (t.items || []).flatMap(it => { const r = t.results[it.id], q = byId.get(it.id); if (!r || r.undone) return [];
      return [...(r.changed || []).map(f => [q?.question_number, q?.chapter_name_en, FIELD_NAMES[f] || f, r.before[f], r.after[f], ""]), ...(r.reasons || []).map(x => [q?.question_number, q?.chapter_name_en, "", "", "", x])]; }));
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + [["Question", "Chapter", "Field", "Pehle", "Ab", "Note"], ...rows].map(r => r.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    a.download = "learniq-correction-report.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const anyChange = chat.some(t => Object.values(t.results || {}).some(r => r.changed?.length || r.reasons?.length));
  const show = (f, v) => (/diagram/.test(f) ? (v ? <img className="thumb" src={v} alt={FIELD_NAMES[f]} /> : "—") : v ? <MathText text={v} /> : "(khali)");
  const result = (t, turn) => {
    const rs = t.items.map(it => ({ id: it.id, q: byId.get(it.id), r: t.results[it.id] }));
    const done = rs.filter(x => x.r && !x.r.busy), changed = done.filter(x => x.r.changed?.length), failed = done.filter(x => x.r.error);
    const sent = changed.filter(x => x.q?.synced_at).length, shown = done.filter(x => x.r.changed?.length || x.r.error || x.r.reasons?.length);
    return <>
      <p className="check-note">{t.busy ? `${done.length}/${rs.length} question ho gaye` : `${rs.length} questions dekhe: ${changed.length} mein badla, ${done.length - changed.length - failed.length} waise hi${failed.length ? `, ${failed.length} nahi hue` : ""}.`}{!t.busy && sent > 0 && ` ${sent} Supabase mein ja chuke hain, unhe "Add again" se bhejo.`}</p>
      {shown.map(({ id, q, r }) => <details className="check-item" key={id} open={shown.length <= 5}>
        <summary className="check-head"><b>{name(id)}</b><span>{r.error ? "nahi hua" : r.undone ? "purana wapas aa gaya" : r.changed.length ? `${r.changed.length} jagah badla` : "dekho"}{r.reasons?.length ? " · dhyan do" : ""}</span></summary>
        {q && <p className="review-q"><MathText text={q.question_text_en || q.question_text_hi} /></p>}
        {r.error && <p className="check-note bad"><AlertCircle size={13} /> {r.error}</p>}
        {(r.reasons || []).map((x, i) => <p className="check-note bad" key={i}><AlertCircle size={13} /> {x}</p>)}
        {!r.undone && (r.changed || []).filter(f => FIELD_NAMES[f]).map(f => <div className="check-diff" key={f}><b>{FIELD_NAMES[f]}</b><div className="old"><small>Pehle</small><div>{show(f, r.before[f])}</div></div><div className="new"><small>Ab</small><div>{show(f, r.after[f])}</div></div></div>)}
        {!r.undone && r.changed?.length > 0 && q?.gemini_before && lastFor(id) === turn && <button className="icon-btn" disabled={busy} onClick={() => undo(turn, id)}>Purana wapas lao</button>}
      </details>)}
    </>;
  };
  return <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && !busy && onClose()}><div className="edit-modal check-modal chat-modal">
    <div className="modal-head"><h3>Gemini se baat karo{ids.length ? ` · ${ids.length <= 4 ? ids.map(name).join(", ") : `${ids.length} chune hue questions`}` : ""}</h3><div className="chat-tools">{anyChange && <button className="icon-btn" disabled={busy} onClick={report}><Download size={13} /> Report</button>}{chat.length > 0 && <button className="icon-btn" disabled={busy} onClick={() => setChat([])}>Nayi baat</button>}<button className="icon-btn" aria-label="Band karo" disabled={busy} onClick={onClose}><X /></button></div></div>
    <div className="chat-list">
      {!chat.length && <p className="chat-empty">Likho kis question mein kya galti hai, ya poori list paste karo. Jaise: "Optics ke sab questions PDF se check karo" ya "Q12 ka option C galat hai". Phir usi par aage bhi baat kar sakte ho: "Q12 ki Hindi abhi bhi galat hai".</p>}
      {chat.map((t, i) => <div className={`chat-turn ${t.role}`} key={i}>
        {t.text && <div className={`chat-text ${t.bad ? "bad" : ""}`}>{t.text}</div>}
        {t.busy && <p className="check-note"><span className="spinner dark" /> {t.busy}</p>}
        {t.items?.length > 0 && result(t, i)}
      </div>)}
      <div ref={end} />
    </div>
    <form className="chat-box" onSubmit={e => { e.preventDefault(); send(); }}>
      <textarea autoFocus aria-label="Gemini ko message" maxLength={MAX_ASK} value={ask} disabled={busy} onChange={e => setAsk(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} placeholder={ids.length ? "Kya galti hai? Khali bhejo to poora question check hoga." : chat.length ? "Aage kya karna hai?" : "Yahan likho ya paste karo…"} />
      <div><small>{ask.length > 1000 ? `${ask.length.toLocaleString("en-IN")} / ${MAX_ASK.toLocaleString("en-IN")} akshar · ` : ""}Answer nahi badlega (uske liye Edit). Bhejo: Ctrl + Enter</small><button className="primary-btn" disabled={busy || (!ask.trim() && !ids.length)}>{busy ? <span className="spinner" /> : <Sparkles size={14} />} Bhejo</button></div>
    </form>
  </div></div>;
}

/* ===================== QUESTION BANK: WORD CHECK (code only) ===================== */
function WordCheck({ all, words, refresh, onClose }) {
  const [wrong, setWrong] = useState("");
  const [right, setRight] = useState("");
  const [guesses, setGuesses] = useState({}); // suspect word → right word typed by the admin
  const [skip, setSkip] = useState(() => new Set());
  const [last, setLast] = useState(null); // what the last "theek karo" changed, to take it back
  const [say, setSay] = useState(null);
  const [busy, setBusy] = useState(false);
  const list = useMemo(() => allWords(words), [words]);
  const pairs = list.filter(w => w.right && !w.builtIn), built = list.filter(w => w.builtIn), fine = list.filter(w => !w.right);
  const hits = useMemo(() => { const rules = compile(list); return rules.length ? all.map(q => ({ q, patch: wordPatch(q, rules) })).filter(h => Object.keys(h.patch).length) : []; }, [all, list]);
  const doubts = useMemo(() => suspects(all, list), [all, list]);
  const picked = hits.filter(h => !skip.has(h.q.id));
  const act = async fn => { setBusy(true); setSay(null); try { await fn(); } catch (e) { setSay({ bad: true, text: String(e.message || e) }); } await refresh(); setBusy(false); };
  const add = (w, r) => act(async () => { await addWord(w, r); });
  const addTyped = () => act(async () => { await addWord(wrong, right); setWrong(""); setRight(""); });
  const apply = () => act(async () => {
    const done = await applyWords(picked.map(h => h.q.id)); setLast(done);
    const sent = done.filter(d => all.find(q => q.id === d.id)?.synced_at).length;
    setSay({ text: `${done.length} questions theek ho gaye.${sent ? ` Inme se ${sent} Supabase mein ja chuke hain, unhe "Add again" se bhejo.` : ""}` });
  });
  const undo = () => act(async () => { const n = await undoWords(last); setLast(null); setSay({ text: `${n} questions ka purana text wapas aa gaya.` }); });
  return <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && !busy && onClose()}><div className="edit-modal check-modal">
    <div className="modal-head"><h3>Shabd theek karo</h3><button className="icon-btn" aria-label="Band karo" disabled={busy} onClick={onClose}><X /></button></div>
    <form className="review-ask" onSubmit={e => { e.preventDefault(); addTyped(); }}>
      <div className="word-add">
        <label>Galat shabd<input autoFocus value={wrong} onChange={e => setWrong(e.target.value)} placeholder="विधुत" /></label>
        <label>Sahi shabd<input value={right} onChange={e => setRight(e.target.value)} placeholder="विद्युत" /></label>
        <button className="primary-btn" disabled={busy || !wrong.trim() || !right.trim()}>Dhoondho</button>
      </div>
      <small>Hindi ya English. Poora shabd likho. Ye list yaad rehti hai aur nayi PDF par apne aap lagti hai. Answer, formula aur number nahi badalte, Gemini nahi lagta.</small>
    </form>
    {say && <p className={`check-note ${say.bad ? "bad" : "ok"}`}>{say.bad ? <AlertCircle size={13} /> : <CheckCircle2 size={13} />} {say.text}{last?.length > 0 && !say.bad && <button className="link-btn" disabled={busy} onClick={undo}>Wapas lao</button>}</p>}
    <div className="check-list">
      {hits.length > 0 && <section className="word-sec">
        <div className="word-head"><b>{hits.length} questions mein galat shabd mile</b><button className="primary-btn" disabled={busy || !picked.length} onClick={apply}>{picked.length} questions theek karo</button></div>
        {hits.slice(0, 100).map(({ q, patch }) => <div className="check-item" key={q.id}>
          <label className="check-head"><input type="checkbox" checked={!skip.has(q.id)} disabled={busy} onChange={e => setSkip(s => { const n = new Set(s); e.target.checked ? n.delete(q.id) : n.add(q.id); return n; })} /><b>Q{q.question_number || q.id}</b><span>{q.chapter_name_en}</span></label>
          {Object.keys(patch).map(f => <div className="check-diff" key={f}><b>{FIELD_NAMES[f]}</b><div className="old"><small>Pehle</small><div><MathText text={q[f]} /></div></div><div className="new"><small>Ab</small><div><MathText text={patch[f]} /></div></div></div>)}
        </div>)}
        {hits.length > 100 && <p className="check-note">Yahan pehle 100 dikh rahe hain. Button sab {picked.length} theek karega.</p>}
      </section>}
      {pairs.length > 0 && !hits.length && <p className="check-note ok"><CheckCircle2 size={13} /> Tumhari list ka koi galat shabd ab questions mein nahi hai.</p>}
      <section className="word-sec">
        <div className="word-head"><b>Code ko ye shabd galat lag rahe hain{doubts.length ? ` (${doubts.length})` : ""}</b></div>
        {doubts.length ? <p className="check-note">Ye sirf shak hai. Sahi shabd dekh kar "Galat hai" dabao, ya "Sahi hai" to dobara nahi dikhega.</p> : <p className="check-note ok">Koi shak wala shabd nahi mila.</p>}
        {doubts.slice(0, 60).map(d => { const g = guesses[d.word] ?? d.guess; return <div className="word-row" key={d.word}>
          <div><b>{d.word}</b><small>{d.why} · {d.count} question{d.count > 1 ? "s" : ""}</small><small>Q{d.example.n}: …{d.example.before}<mark>{d.example.hit}</mark>{d.example.after}…</small></div>
          <input aria-label={`${d.word} ka sahi shabd`} value={g} placeholder="sahi shabd" onChange={e => setGuesses({ ...guesses, [d.word]: e.target.value })} />
          <button className="icon-btn" disabled={busy || !g.trim()} onClick={() => add(d.word, g)}>Galat hai</button>
          <button className="icon-btn" disabled={busy} onClick={() => act(() => markFine(d.word))}>Sahi hai</button>
        </div>; })}
        {doubts.length > 60 && <p className="check-note">Pehle 60 dikh rahe hain, baaki inke baad aayenge.</p>}
      </section>
      {<details className="word-sec"><summary>Poori list ({pairs.length} tumhare, {built.length} pehle se, {fine.length} sahi maane)</summary>
        <div className="word-chips">{[...pairs, ...fine, ...built].map(w => <span key={w.wrong}>{w.right ? `${w.wrong} → ${w.right}` : `${w.wrong} (sahi)`}<button aria-label={`${w.wrong} list se hatao`} disabled={busy} onClick={() => act(() => (w.builtIn ? markFine(w.wrong) : removeWord(w.wrong)))}><X size={12} /></button></span>)}</div>
      </details>}
    </div>
  </div></div>;
}

/* ============================ REVIEW CARD ============================ */
function ReviewCard({ item, onApprove, onReject, onFix, fixing, diagramProps }) {
  const [data, setData] = useState(item.data);
  const [answer, setAnswer] = useState(item.printed_answer || "");
  const [editMode, setEditMode] = useState(false);
  const [edits, setEdits] = useState({});
  const [busy, setBusy] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [ask, setAsk] = useState("");
  const v = f => (f in edits ? edits[f] : data[f]) || "";
  // "Prompt dekar theek karo": text typed in "Text edit" is saved first, so Gemini starts from it
  async function fixWithPrompt() {
    if (Object.keys(edits).length) { const next = { ...data, ...edits }; await db.pending_questions.update(item.id, { data: next }); setData(next); setEdits({}); }
    await onFix(item, ask.trim());
  }
  // figure changes are saved on the held question at once, so they are kept even before approval
  const [reasons, setReasons] = useState(item.reasons || []);
  async function patchDiagram(patch) {
    const next = { ...data, ...patch }, left = next.diagram || next.option_diagram ? reasons.filter(r => !noFigureYet(r)) : reasons;
    setData(next); setReasons(left); await db.pending_questions.update(item.id, { data: next, reasons: left });
  }
  async function go() {
    setBusy(true);
    const changed = Object.fromEntries(Object.entries(edits).filter(([f, val]) => val !== data[f]));
    try { await onApprove({ ...item, data }, answer, changed); } catch { setBusy(false); }
  }
  return <div className="review-card">
    <div className="review-top">
      <b>Q{item.question_number || item.seq + 1}</b><span className="review-file">{item.file_name} · {data.chapter_name_en}{data.page ? ` · page ${data.page}` : ""}</span>
      <div className="review-actions">
        <button className="icon-btn" disabled={fixing || busy} onClick={() => onFix(item)}><Sparkles size={13} /> {fixing ? "Gemini theek kar raha hai…" : item.fixed_at ? "Gemini se dobara theek karo" : "Gemini se theek karo"}</button>
        <button className="icon-btn" disabled={fixing || busy} onClick={() => setAskOpen(!askOpen)}><Sparkles size={13} /> {askOpen ? "Prompt band" : "Prompt dekar theek karo"}</button>
        <button className="icon-btn" onClick={() => setEditMode(!editMode)}><Pencil size={13} /> {editMode ? "Edit band" : "Text edit"}</button>
        <button className="icon-btn danger" onClick={() => onReject(item)} disabled={busy}><Trash2 size={13} /> Hatao</button>
      </div>
    </div>
    <div className="review-reasons">{reasons.map((r, i) => <span key={i}><AlertCircle size={13} /> {r}</span>)}</div>
    {askOpen && <div className="review-ask">
      <textarea autoFocus maxLength={MAX_ASK} value={ask} disabled={fixing} onChange={e => setAsk(e.target.value)} placeholder="Hindi, English ya Hinglish mein likho kya theek karna hai. Jaise: option B ka formula galat hai, PDF se dekh kar theek karo · explanation aur aasaan karo · diagram dobara crop karo" />
      <div><small>Answer PDF wala hi rahega. Explanation har baar nayi likhi jayegi.</small><button className="primary-btn" disabled={!ask.trim() || fixing || busy} onClick={fixWithPrompt}>{fixing ? <><span className="spinner" /> Theek ho raha hai…</> : <><Sparkles size={14} /> Is prompt se theek karo</>}</button></div>
    </div>}

    {editMode ? <div className="edit-grid review-edit">{SRC_FIELDS.map(f => <label key={f} className={f.startsWith("question") ? "span2" : ""}>{f}{(item.locked || []).includes(f) ? " · PDF mein chhapa" : ""}{f.startsWith("question") ? <textarea value={v(f)} onChange={e => setEdits({ ...edits, [f]: e.target.value })} /> : <input value={v(f)} onChange={e => setEdits({ ...edits, [f]: e.target.value })} />}</label>)}</div> : <>
      {v("question_text_en") && <p className="review-q"><MathText text={v("question_text_en")} /></p>}
      {v("question_text_hi") && <p className="review-q hi"><MathText text={v("question_text_hi")} /></p>}
    </>}
    <DiagramTools row={data} onPatch={patchDiagram} {...diagramProps} />

    <div className="review-options">{["A", "B", "C", "D"].map(k => {
      const en = v(`option_${k.toLowerCase()}_en`), hi = v(`option_${k.toLowerCase()}_hi`);
      return <button key={k} className={`review-opt ${answer === k ? "chosen" : ""}`} onClick={() => setAnswer(k)}>
        <span className="t-letter">{k}</span>
        <span className="review-otext"><MathText text={en} />{en && hi && en !== hi ? <><br /><span className="hi"><MathText text={hi} /></span></> : !en ? <span className="hi"><MathText text={hi} /></span> : null}</span>
        <span className="review-tags">
          {item.printed_answer === k && <em className="tag-pdf">{/\.json$/i.test(item.file_name || "") ? "JSON" : "PDF"}</em>}
          {item.solver_answer === k && <em className="tag-ai">Solver</em>}
        </span>
      </button>;
    })}</div>
    {item.ai_reason && <p className="review-reason"><b>Explanation{item.ai_answer ? ` (${item.ai_answer})` : ""}:</b> <MathText text={item.ai_reason} /></p>}

    <div className="review-foot">
      <span>{answer ? `Final answer: ${answer}` : "Pehle sahi answer chuno"}</span>
      <button className="primary-btn" disabled={!answer || busy || fixing} onClick={go}>{busy ? <><span className="spinner" /> Save…</> : <><CheckCircle2 size={16} /> Approve &amp; add</>}</button>
    </div>
  </div>;
}

/* ============================ TEST SCREEN ============================ */
function TestScreen({ test, setTest }) {
  const { qs, idx, answers, lang, seconds, submitted, showResult } = test;
  const q = qs[idx];
  const upd = patch => setTest(t => ({ ...t, ...patch }));

  useEffect(() => {
    if (submitted) return;
    const t = setInterval(() => setTest(s => s && !s.submitted ? { ...s, seconds: s.seconds + 1 } : s), 1000);
    return () => clearInterval(t);
  }, [submitted]);
  useEffect(() => { document.getElementById(`pal-${idx}`)?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" }); }, [idx]);

  const score = useMemo(() => {
    let right = 0, wrong = 0;
    qs.forEach(x => { const a = answers[x.id]; if (a) a === x.correct_option ? right++ : wrong++; });
    return { right, wrong, skipped: qs.length - right - wrong };
  }, [answers, qs]);

  const exit = () => { if (submitted || confirm("Test chhod kar bahar jana hai?")) setTest(null); };
  const submit = () => { if (confirm(`Submit karna hai? ${score.skipped} questions unattempted hain.`)) upd({ submitted: true, showResult: true }); };

  if (showResult) return <div className="t-shell"><div className="t-result">
    <Trophy size={44} className="t-trophy" />
    <h2>Test submitted</h2>
    <div className="t-score">{score.right}<span> / {qs.length}</span></div>
    <div className="t-result-grid">
      <div className="ok"><CheckCircle2 size={18} /><b>{score.right}</b><span>Correct</span></div>
      <div className="bad"><XCircle size={18} /><b>{score.wrong}</b><span>Wrong</span></div>
      <div><Circle size={18} /><b>{score.skipped}</b><span>Skipped</span></div>
      <div><Clock3 size={18} /><b>{fmtTime(seconds)}</b><span>Time</span></div>
    </div>
    <button className="t-next" onClick={() => upd({ showResult: false, idx: 0 })}>Review answers</button>
    <button className="t-prev" onClick={() => setTest(null)}>Exit</button>
  </div></div>;

  const chosen = answers[q.id];
  const reveal = submitted || !!chosen;
  const fig = shownDiagram(q);
  return <div className="t-shell">
    <header className="t-head">
      <button className="t-back" onClick={exit}><ArrowLeft size={24} /></button>
      <div className="t-title"><span>{(q.subject || "TEST").toUpperCase()}</span><b><Clock3 size={18} /> {fmtTime(seconds)}</b></div>
      {submitted ? <button className="t-submit" onClick={() => upd({ showResult: true })}>Result</button> : <button className="t-submit" onClick={submit}>Submit</button>}
    </header>
    <div className="t-palette">
      <div className="t-pal-scroll">{qs.map((x, i) => {
        const a = answers[x.id]; let cls = "t-pal";
        if (i === idx) cls += " current";
        if (a) cls += a === x.correct_option ? " right" : " wrong";
        return <button id={`pal-${i}`} key={x.id} className={cls} onClick={() => upd({ idx: i })}>{i + 1}</button>;
      })}</div>
      <span className="t-count">{idx + 1}/{qs.length}</span>
    </div>
    <main className="t-body">
      <div className="t-row"><span className="t-qchip">QUESTION {idx + 1}</span><button className="t-lang" onClick={() => upd({ lang: lang === "en" ? "hi" : "en" })}>{lang === "en" ? "ENG" : "HIN"}</button></div>
      <h2 className={`t-question ${lang === "hi" ? "hi" : ""}`}><MathText text={qText(q, lang)} /></h2>
      {fig && <img className="t-diagram" src={fig} alt="figure" />}
      {q.option_diagram && <img className="t-diagram" src={q.option_diagram} alt="option figures" />}
      <div className="t-chips"><span>+1.0 Marks</span>{q.exam_year && <span className="year">● {q.exam_year}</span>}</div>
      <div className="t-options">{["A", "B", "C", "D"].map(k => {
        const text = optText(q, k, lang); if (!text) return null;
        let cls = "t-option";
        if (reveal && k === q.correct_option) cls += " right";
        else if (chosen === k) cls += " wrong";
        return <button key={k} className={cls} disabled={reveal} onClick={() => upd({ answers: { ...answers, [q.id]: k } })}>
          <span className="t-letter">{k}</span><span className={`t-otext ${lang === "hi" ? "hi" : ""}`}><MathText text={text} /></span>
          {reveal && k === q.correct_option && <CheckCircle2 size={20} className="t-ico ok" />}
          {chosen === k && k !== q.correct_option && <XCircle size={20} className="t-ico bad" />}
        </button>;
      })}</div>
      {reveal && solText(q, lang) && <div className={`t-solution ${lang === "hi" ? "hi" : ""}`}><b>{lang === "hi" ? "हल" : "Solution"}</b><p><MathText text={solText(q, lang)} /></p></div>}
    </main>
    <footer className="t-foot">
      <button className="t-prev" disabled={idx === 0} onClick={() => upd({ idx: idx - 1 })}>Prev</button>
      <button className="t-next" onClick={() => idx === qs.length - 1 ? (submitted ? upd({ showResult: true }) : submit()) : upd({ idx: idx + 1 })}>{idx === qs.length - 1 ? (submitted ? "Result" : "Submit") : "Next"}</button>
    </footer>
  </div>;
}

/* ============================ LOGIN (online only) ============================ */
// On this computer (npm run dev) there is no login. Online, /api/status says login: true until the password is given.
function Login({ setup }) {
  const [pw, setPw] = useState(""), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  async function go(e) {
    e.preventDefault(); setBusy(true); setMsg("");
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pw }) });
      if (r.ok) return location.reload();
      setMsg((await r.json().catch(() => ({}))).error?.message || `Server error ${r.status}`);
    } catch { setMsg("Internet / server se connection nahi ho raha."); }
    setBusy(false);
  }
  return <div className="login-page"><form className="login-card" onSubmit={go}>
    <div className="brand-mark">L</div><h1>Learniq admin</h1>
    {setup ? <p className="bad-note">{setup}</p> : <>
      <label>Password<input type="password" autoFocus autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} disabled={busy} /></label>
      {msg && <p className="bad-note">{msg}</p>}
      <button className="primary-btn" disabled={!pw || busy}>{busy ? <span className="spinner" /> : <KeyRound size={15} />} Login</button>
    </>}
  </form></div>;
}
function Root() {
  const [st, setSt] = useState(null);
  useEffect(() => { fetch("/api/status").then(r => (r.ok ? r.json() : {})).catch(() => ({})).then(s => { setOnline(s.online); setSt(s); }); }, []);
  if (!st) return null;
  return st.login ? <Login setup={st.setup} /> : <App />;
}

createRoot(document.getElementById("root")).render(<Root />);
