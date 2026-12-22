/*
 * Word checker ("Shabd theek karo" in the Question Bank, and every new import). Code only, no Gemini.
 *   - the admin's own list: wrong word → right word (db.word_fixes). right "" means "this word is fine, do not ask again"
 *   - BUILT_IN: known mistakes, used together with the admin's list
 *   - autoRules(): the list applied by itself to every new import (pipeline.js)
 *   - suspects(): words that look wrong. Only shown to the admin; nothing is changed from a guess.
 * Only whole words outside $formulas$ are replaced; the answer, exam year and numbers are never touched.
 */
import { db } from "./db.js";
import { brokenHindi } from "./hindi.js";

export const WORD_FIELDS = ["question_text_en", "question_text_hi", ...["a", "b", "c", "d"].flatMap(k => [`option_${k}_en`, `option_${k}_hi`]), "solution_short_en", "solution_short_hi"];
const MATH = /(\$[^$]*\$)/;
const IN = "[\\p{L}\\p{M}\\p{N}\\u200c\\u200d]"; // a character that belongs to a word
const norm = s => String(s ?? "").normalize("NFC").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
const source = s => norm(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
const digits = s => (norm(s).match(/\p{N}+/gu) || []).join(",");
const up = s => s.charAt(0).toUpperCase() + s.slice(1);
const down = s => s.charAt(0).toLowerCase() + s.slice(1);

/* ---------------------------- known mistakes (built in) ---------------------------- */
// Only words that are never right in a question. "X" on one in the window switches it off (saved as "this word is fine").
export const BUILT_IN = Object.entries({
  "विधुत": "विद्युत", "विध्युत": "विद्युत", "विद्धुत": "विद्युत", "वैधुत": "वैद्युत", "स्थिरवैधुत": "स्थिरवैद्युत", "उर्जा": "ऊर्जा", "चुम्बकिय": "चुम्बकीय", "चुंबकिय": "चुंबकीय",
  "आवृति": "आवृत्ति", "त्वरन": "त्वरण", "किरन": "किरण", "गुरुत्वाकर्षन": "गुरुत्वाकर्षण", "रसायनिक": "रासायनिक", "अभिक्रीया": "अभिक्रिया", "समिकरण": "समीकरण", "निम्नलिखीत": "निम्नलिखित",
  "इलेक्ट्रोन": "इलेक्ट्रॉन", "प्रोटोन": "प्रोटॉन", "न्युट्रॉन": "न्यूट्रॉन", "न्युटन": "न्यूटन", "अपवर्तनाक": "अपवर्तनांक", "प्रतीरोध": "प्रतिरोध", "परीपथ": "परिपथ", "विभावांतर": "विभवांतर",
  // from the admin's list for Electromagnetic Induction and Alternating Current
  "एम्शियर": "एम्पियर", "परिनालिक": "परिनालिका", "परिनलिका": "परिनालिका", "परिणलिका": "परिनालिका", "परनालिका": "परिनालिका", "कलानंतर": "कलांतर", "प्रेण्डन कुण्डली": "प्रेरण कुंडली", "प्रेण्डन": "प्रेरण",
  "स्वप्रेरत्व": "स्वप्रेरकत्व", "स्वप्रेकता": "स्वप्रेरकत्व", "प्रेरकतत्व": "प्रेरकत्व", "प्रेरत्व": "प्रेरकत्व", "प्रेत्व": "प्रेरकत्व", "अन्योन्य प्रेरणत्व": "अन्योन्य प्रेरकत्व", "अनोन्य": "अन्योन्य",
  "प्रेकीय": "प्रेरकीय", "प्रेर्कीय": "प्रेरकीय", "प्रेरक प्रतिक्रिया": "प्रेरकीय प्रतिघात", "धारतीय": "धारितीय", "धारकीय": "धारितीय", "प्रेरण भट्टी": "प्रेरण भट्ठी",
  "उचछायी": "उच्चायी", "उचायी": "उच्चायी", "उचचायी": "उच्चायी", "उचाई ट्रांसफॉर्मर": "उच्चायी ट्रांसफॉर्मर", "गेल्वेनोमीटर": "गैल्वेनोमीटर", "जिसकी विमीय सूत्र": "जिसका विमीय सूत्र",
  "फेरनों": "फेरों", "प्रत्यवर्ती": "प्रत्यावर्ती",
  magnatic: "magnetic", feild: "field", resistence: "resistance", capacitence: "capacitance", inductence: "inductance", freqency: "frequency", wavelenght: "wavelength", velosity: "velocity",
  accleration: "acceleration", parrallel: "parallel", paralell: "parallel", paralel: "parallel", perpendiculer: "perpendicular", electricty: "electricity", temprature: "temperature",
  follwing: "following", folowing: "following", seperate: "separate", recieve: "receive", occured: "occurred", lenght: "length", strenght: "strength", potencial: "potential", equilibirum: "equilibrium"
}).map(([wrong, right]) => ({ wrong: norm(wrong), right: norm(right), builtIn: true }));
// the built-in words plus the admin's; the admin's entry for a word wins, and a built-in pair never undoes an admin's one
export const allWords = list => [...BUILT_IN.filter(b => !list.some(p => norm(p.wrong) === b.wrong || (norm(p.right) === b.wrong && norm(p.wrong) === b.right))), ...list];

/* ------------------------------- the admin's list ------------------------------- */
// "" if the pair can be used, else what is wrong with it
export function pairProblem(wrong, right) {
  const w = norm(wrong), r = norm(right);
  if (!w || !r) return "Galat aur sahi dono shabd likho.";
  if (w === r) return "Dono shabd ek jaise hain.";
  if (/\$/.test(w + r)) return "Formula yahan se nahi badalta. Uske liye Edit karo.";
  if (!/\p{L}/u.test(w)) return "Yahan sirf shabd badalte hain. Number ya nishan ke liye Edit karo.";
  if (digits(w) !== digits(r)) return "Number yahan se nahi badalta. Uske liye Edit karo.";
  if (/^[A-Za-z]$/.test(w)) return "Ek akela letter har jagah badal jayega. Uske liye Edit karo.";
  return "";
}
export const listWords = () => db.word_fixes.toArray();
export async function addWord(wrong, right) {
  const w = norm(wrong), r = norm(right);
  const bad = pairProblem(w, r);
  if (bad) throw new Error(bad);
  const back = await db.word_fixes.get(r); // the opposite pair would turn it back
  if (back && back.right === w) await db.word_fixes.delete(r);
  await db.word_fixes.put({ wrong: w, right: r, created_at: new Date().toISOString() });
}
export const markFine = word => db.word_fixes.put({ wrong: norm(word), right: "", created_at: new Date().toISOString() });
export const removeWord = wrong => db.word_fixes.delete(wrong);

/* --------------------------------- replacing --------------------------------- */
export function compile(list) {
  return list.filter(p => p.right && !pairProblem(p.wrong, p.right)).map(({ wrong, right }) => {
    const w = norm(wrong), r = norm(right);
    const anyCase = /^[A-Z]?[a-z]{2,}(?: [a-z]+)*$/.test(w) && w.toLowerCase() !== r.toLowerCase();
    // the right text is looked for first, so "धारा" → "विद्युत धारा" is not added twice
    const re = new RegExp(`(?<!${IN})(?:(${source(r)})|${source(w)})(?!${IN})`, anyCase ? "giu" : "gu");
    const put = (m, ok) => {
      if (ok !== undefined) return m;
      if (!anyCase) return r;
      if (m.length > 1 && m === m.toUpperCase()) return r.toUpperCase();
      if (/^[A-Z]/.test(m)) return up(r);
      return /^[A-Z]/.test(w) ? down(r) : r;
    };
    return { re, put };
  });
}
export function fixWords(text, rules) {
  const t = String(text ?? "");
  if (!t || !rules.length) return t;
  const n = t.normalize("NFC");
  const out = n.split(MATH).map((part, i) => (i % 2 ? part : rules.reduce((s, { re, put }) => s.replace(re, put), part))).join("");
  return out === n ? t : out;
}
// { field: new text } for the fields that change
export const wordPatch = (q, rules) => Object.fromEntries(WORD_FIELDS.map(f => [f, fixWords(q[f], rules), q[f] ?? ""]).filter(([, a, b]) => a !== b).map(([f, a]) => [f, a]));

// Corrects the given questions, from the text as it is now. Returns what is needed to take it back.
export async function applyWords(ids) {
  const rules = compile(allWords(await listWords())), done = [];
  for (const id of ids) {
    const q = await db.questions.get(id); if (!q) continue;
    const after = wordPatch(q, rules), fields = Object.keys(after);
    if (!fields.length) continue;
    await db.questions.update(id, after);
    done.push({ id, after, before: Object.fromEntries(fields.map(f => [f, q[f]])) });
  }
  return done;
}
export async function undoWords(done) {
  let n = 0;
  for (const { id, before, after } of done) {
    const q = await db.questions.get(id); if (!q) continue;
    const back = Object.fromEntries(Object.entries(before).filter(([f]) => q[f] === after[f])); // not over a later edit
    if (Object.keys(back).length) { await db.questions.update(id, back); n++; }
  }
  return n;
}

// For new imports and Gemini fixes, where nobody sees a preview: the same list, without very short words of the admin
// (a pair like "की" → "कि" is right in one sentence and wrong in the next).
export const autoRules = async () => compile(allWords(await listWords()).filter(p => p.builtIn || norm(p.wrong).length >= 4));

/* -------------------------------- suspects -------------------------------- */
const WORD = /[\p{L}\p{M}\u200c\u200d]+/gu;
const DEV = /[\u0900-\u0963\u0970-\u097f]/;
const BAD_SIGNS = /[\u093e-\u094c]{2}|\u094d[\u093e-\u094c\u094d]|[\u0904-\u0914][\u093e-\u094c]|[\u0901\u0902]{2}/; // two matras on one letter, a matra after a halant …
const TWICE = /(?<![\p{L}\p{M}'-])(the|a|an|of|is|are|in|to|and|for|by|with|on|from)\s+\1(?![\p{L}\p{M}'-])/giu;
const SIGNS = /[\u0900-\u0903\u093c\u093e-\u094c]/g;
const ENDING = /[\u0900-\u0903\u093e-\u094c]+$/;

// one letter different, missing, extra or two swapped, but not only at the end ("increases" / "increased")
function oneOff(a, b) {
  if (a[0] !== b[0] || a.startsWith(b) || b.startsWith(a) || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (i === a.length - 1) return false;
    return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return i < short.length - 1 && long.slice(i + 1) === short.slice(i);
}
// the same Hindi letters with another matra inside the word; another ending is only grammar (होता / होती), ँ / ं a variant
const plainEnd = w => w.replace(/\u0901/g, "\u0902").replace(/\u093c/g, "").replace(ENDING, "");

// list = allWords(saved rows) (already known words are left out)
// → [{ word, guess, why, count, ids, example: { n, before, hit, after } }], the surest first
export function suspects(questions, list = []) {
  const seen = new Set(list.map(p => norm(p.wrong).toLowerCase()));
  const found = new Map(), freq = new Map(), at = new Map();
  const example = (q, text, i, len) => ({ n: q.question_number || q.id, before: text.slice(Math.max(0, i - 30), i), hit: text.slice(i, i + len), after: text.slice(i + len, i + len + 30) });
  const add = (rank, word, guess, why, q, text, i) => {
    const k = word.toLowerCase(); if (seen.has(k)) return;
    if (!found.has(k)) found.set(k, { rank, word, guess, why, ids: new Set(), example: example(q, text, i, word.length) });
    found.get(k).ids.add(q.id);
  };
  const parts = [];
  for (const q of questions) for (const f of WORD_FIELDS) for (const p of String(q[f] || "").split(/\$[^$]*\$/)) if (p.trim()) parts.push([q, norm(p)]);
  for (const [q, text] of parts) for (const m of text.matchAll(WORD)) {
    const w = DEV.test(m[0]) ? m[0] : m[0].toLowerCase();
    freq.set(w, (freq.get(w) || 0) + 1);
    if (!at.has(w)) at.set(w, []);
    if (at.get(w).length < 3) at.get(w).push([q, text, m.index]);
  }
  for (const [q, text] of parts) {
    for (const m of text.matchAll(TWICE)) add(1, m[0], m[1], "shabd do baar", q, text, m.index);
    const broken = new Set(brokenHindi(text));
    let run = null; // broken pieces next to each other are one word: "धा रा"
    const flush = () => {
      if (run) { const word = text.slice(run.i, run.end), joined = word.replace(/\s+/g, ""); add(1, word, freq.has(joined) && joined !== word ? joined : "", "Hindi tooti hui", q, text, run.i); }
      run = null;
    };
    for (const m of text.matchAll(WORD)) {
      const w = m[0], end = m.index + w.length;
      if (broken.has(w)) { if (run && /^\s+$/.test(text.slice(run.end, m.index))) run.end = end; else { flush(); run = { i: m.index, end }; } continue; }
      flush();
      if (BAD_SIGNS.test(w)) add(1, w, "", "matra galat lagi hai", q, text, m.index);
      else if (/^[a-z]*([a-z])\1\1[a-z]*$/i.test(w) && !/^[ivxlcm]+$/i.test(w)) add(1, w, "", "akshar teen baar", q, text, m.index);
    }
    flush();
  }
  // a rare word that is almost a word used often in this question bank
  const common = [...freq].filter(([w, n]) => n >= 5 && w.length >= 4), bySkeleton = new Map();
  for (const [w] of common) if (DEV.test(w)) { const s = w.replace(SIGNS, ""); bySkeleton.set(s, [...(bySkeleton.get(s) || []), w]); }
  const english = common.map(([w]) => w).filter(w => /^[a-z]{6,}$/.test(w));
  for (const [w, n] of freq) {
    if (n > 2) continue;
    let guess = "";
    if (DEV.test(w)) { const s = w.replace(SIGNS, ""); if (s.length >= 3) guess = (bySkeleton.get(s) || []).find(c => plainEnd(c) !== plainEnd(w)) || ""; }
    else if (/^[a-z]{5,}$/.test(w)) guess = english.find(c => oneOff(w, c)) || "";
    if (guess) for (const [q, text, i] of at.get(w)) add(2, text.slice(i, i + w.length), guess, `"${guess}" jaisa`, q, text, i);
  }
  return [...found.values()].map(({ ids, ...x }) => ({ ...x, ids: [...ids], count: ids.size })).sort((a, b) => a.rank - b.rank || b.count - a.count);
}
