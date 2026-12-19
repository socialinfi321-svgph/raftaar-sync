/*
 * Broken Hindi. Many PDFs print Hindi correctly but carry a damaged hidden text ("धा रा", "सुग्रासुग्राहि ता").
 * Gemini therefore gets pictures of the pages, never the PDF itself (pipeline.js, pageParts). This check catches
 * whatever still comes out broken:
 *   brokenHindi(text) — [] if the Hindi looks fine, else the broken pieces found
 */
const C = "[\\u0915-\\u0939\\u0958-\\u095F]\\u093C?"; // a consonant
const M = "[\\u0900-\\u0903\\u093A\\u093B\\u093E-\\u094C\\u0955-\\u0957\\u0962\\u0963]"; // a matra, anusvara, chandrabindu …
const SYL = `(?:${C}\\u094D)*${C}`;
const ONE = new RegExp(`^${SYL}${M}*\\u094D?$`);
const STARTS_WITH_SIGN = new RegExp(`^(?:${M}|\\u094D)`);
// the same syllable with its matra again after one other syllable: "वेगवे", "चुंबचुं", "गुनीगुनी"
const REPEATED = new RegExp(`(${SYL}${M}+)(?:${SYL}${M}*|${C}\\u094D)\\1`);
const REAL_REPEAT = /कार्यका|प्रतिकृति|प्रतिप्रति|बार-?बार/;
// real one-syllable Hindi words
const WORDS = new Set(("का की के को कि से में मे है हैं हो हों ही भी तो न ना ने या जो दो दी दे दें दिए ले ली लें लो वे व ये था थी थे थीं जा जी क्या क्यों हाँ हां " +
  "मैं तू सी सा से सो पी छः छै श्री स्व द्वि त्रि मी सेमी मिमी किमी ग्रा सेकंड वा गा गी गे रे हे क्यूँ त्यों ज्यों यों सौ नौ").split(" "));

export function brokenHindi(text) {
  const plain = String(text || "").replace(/\$[^$]*\$/g, " ");
  const hard = new Set(), single = new Set();
  for (const w of plain.split(/[^\u0900-\u0963\u0970-\u097F()\-]+/)) {
    const word = w.replace(/^[(\-]+/, "");
    if (!/[\u0900-\u0963]/.test(word)) continue;
    if (/\)/.test(word) && word.length <= 3) continue; // "(क)" labels
    const bare = word.replace(/[)(\-]+$/g, "").replace(/\u0903$/, ""); // "है:" typed with a visarga
    if (STARTS_WITH_SIGN.test(bare) || (REPEATED.test(bare) && !REAL_REPEAT.test(bare))) hard.add(word);
    else if (ONE.test(bare) && !WORDS.has(bare) && !WORDS.has(word)) single.add(word);
  }
  return hard.size || single.size >= 2 ? [...hard, ...single] : [];
}
const HI = ["question_text_hi", "option_a_hi", "option_b_hi", "option_c_hi", "option_d_hi"];
export const brokenHindiIn = q => brokenHindi(HI.map(f => q[f] || "").join(" \n "));
export const brokenHindiRow = q => brokenHindiIn(q).length > 0 || brokenHindi(q.solution_short_hi).length > 0;

// "[BSEB, 2025 (A)]" → "BSEB, 2025 (A)"; "(2018)" → "2018"; a lost last bracket "BSEB, 2025 (A" is put back.
export function cleanYear(s) {
  let t = String(s ?? "").replace(/\s+/g, " ").trim().replace(/^[\s.,;:]+|[\s.,;:]+$/g, "");
  for (let m; (m = t.match(/^\[([^\[\]]*)\]?$|^\(([^()]*)\)$|^\{([^{}]*)\}$|^【([^【】]*)】$/)); ) t = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
  const n = c => t.split(c).length - 1;
  while (t.endsWith("]") && n("]") > n("[")) t = t.slice(0, -1).trim();
  while (t.endsWith(")") && n(")") > n("(")) t = t.slice(0, -1).trim();
  if (n("(") === n(")") + 1 && !t.startsWith("(")) t = t.replace(/\(\s*$/, "").trim() + (/\(\s*$/.test(t) ? "" : ")");
  else if (n("(") > n(")")) t = t.replace(/^\(/, "").trim();
  return t;
}
