/*
 * Chapter names: only the name. "PHYSICS · 2. CURRENT ELECTRICITY" → "Current Electricity / विद्युत धारा". Code only, no AI.
 *   chapterName(en, hi) — { name_en, name_hi }
 * 1. number, subject, class, board and words like "Objective Questions" are removed
 * 2. a name in LIST (also with a small spelling mistake) gets the list's spelling, in both languages
 * A name that is not in the list is kept, cleaned. To add a chapter or another name for it, add a line to LIST:
 *   English | Hindi | other names (; between them)
 */
const LIST = `
Electrostatics | स्थिरवैद्युतिकी | स्थिर वैद्युतिकी; स्थिर विद्युत; स्थिर वैद्युत
Electric Charges and Fields | वैद्युत आवेश तथा क्षेत्र | विद्युत आवेश तथा क्षेत्र; विद्युत आवेश और क्षेत्र
Electrostatic Potential and Capacitance | स्थिरवैद्युत विभव तथा धारिता |
Current Electricity | विद्युत धारा | धारा विद्युत
Magnetic Effect of Current | विद्युत धारा का चुंबकीय प्रभाव | Magnetic Effect of Current and Magnetism; Magnetic Effect of Electric Current; Magnetic Effect of Electric Current and Magnetism; विद्युत धारा का चुंबकीय प्रभाव तथा चुंबकत्व; धारा का चुंबकीय प्रभाव; विद्युत धारा के चुंबकीय प्रभाव; विद्युत धारा के चुंबकीय प्रभाव तथा चुंबकत्व
Moving Charges and Magnetism | गतिमान आवेश और चुंबकत्व |
Magnetism and Matter | चुंबकत्व एवं द्रव्य |
Electromagnetic Induction | वैद्युतचुंबकीय प्रेरण | विद्युत चुंबकीय प्रेरण
Electromagnetic Induction and Alternating Current | वैद्युतचुंबकीय प्रेरण तथा प्रत्यावर्ती धारा | विद्युत चुंबकीय प्रेरण तथा प्रत्यावर्ती धारा
Alternating Current | प्रत्यावर्ती धारा |
Electromagnetic Waves | वैद्युतचुंबकीय तरंगें | विद्युत चुंबकीय तरंगें
Optics | प्रकाशिकी |
Ray Optics and Optical Instruments | किरण प्रकाशिकी एवं प्रकाशिक यंत्र |
Ray Optics | किरण प्रकाशिकी |
Wave Optics | तरंग प्रकाशिकी |
Dual Nature of Radiation and Matter | विकिरण तथा द्रव्य की द्वैत प्रकृति | Dual Nature of Matter and Radiation
Atoms | परमाणु |
Nuclei | नाभिक |
Atoms and Nuclei | परमाणु तथा नाभिक |
Semiconductor Electronics | अर्धचालक इलेक्ट्रॉनिकी | Electronic Devices; Semiconductor; Semiconductor Electronics Materials Devices and Simple Circuits
Communication Systems | संचार व्यवस्था |
Solid State | ठोस अवस्था |
Solutions | विलयन |
Electrochemistry | वैद्युत रसायन | विद्युत रसायन
Chemical Kinetics | रासायनिक बलगतिकी |
Surface Chemistry | पृष्ठ रसायन |
General Principles and Processes of Isolation of Elements | तत्वों के निष्कर्षण के सिद्धांत एवं प्रक्रम |
p-Block Elements | p-ब्लॉक के तत्व |
d- and f-Block Elements | d- एवं f-ब्लॉक के तत्व |
Coordination Compounds | उपसहसंयोजन यौगिक |
Haloalkanes and Haloarenes | हैलोऐल्केन तथा हैलोऐरीन |
Alcohols, Phenols and Ethers | ऐल्कोहॉल, फीनॉल एवं ईथर |
Aldehydes, Ketones and Carboxylic Acids | ऐल्डिहाइड, कीटोन एवं कार्बोक्सिलिक अम्ल |
Amines | ऐमीन |
Biomolecules | जैव अणु |
Polymers | बहुलक |
Chemistry in Everyday Life | दैनिक जीवन में रसायन |
Reproduction in Organisms | जीवों में जनन |
Sexual Reproduction in Flowering Plants | पुष्पी पादपों में लैंगिक जनन |
Human Reproduction | मानव जनन |
Reproductive Health | जनन स्वास्थ्य |
Principles of Inheritance and Variation | वंशागति तथा विविधता के सिद्धांत |
Molecular Basis of Inheritance | वंशागति के आणविक आधार |
Evolution | विकास |
Human Health and Disease | मानव स्वास्थ्य तथा रोग |
Microbes in Human Welfare | मानव कल्याण में सूक्ष्मजीव |
Biotechnology: Principles and Processes | जैव प्रौद्योगिकी: सिद्धांत व प्रक्रम |
Biotechnology and its Applications | जैव प्रौद्योगिकी एवं उसके उपयोग |
Organisms and Populations | जीव और समष्टियाँ |
Ecosystem | पारितंत्र |
Biodiversity and Conservation | जैव विविधता एवं संरक्षण |
Environmental Issues | पर्यावरण के मुद्दे |
Relations and Functions | संबंध एवं फलन |
Inverse Trigonometric Functions | प्रतिलोम त्रिकोणमितीय फलन |
Matrices | आव्यूह |
Determinants | सारणिक |
Continuity and Differentiability | सांतत्य तथा अवकलनीयता |
Application of Derivatives | अवकलज के अनुप्रयोग |
Integrals | समाकलन |
Application of Integrals | समाकलनों के अनुप्रयोग |
Differential Equations | अवकल समीकरण |
Vector Algebra | सदिश बीजगणित |
Three Dimensional Geometry | त्रिविमीय ज्यामिति |
Linear Programming | रैखिक प्रोग्रामन |
Probability | प्रायिकता |
Chemical Reactions and Equations | रासायनिक अभिक्रियाएँ एवं समीकरण |
Acids, Bases and Salts | अम्ल, क्षारक एवं लवण |
Metals and Non-metals | धातु एवं अधातु |
Carbon and its Compounds | कार्बन एवं उसके यौगिक |
Periodic Classification of Elements | तत्वों का आवर्त वर्गीकरण |
Life Processes | जैव प्रक्रम |
Control and Coordination | नियंत्रण एवं समन्वय |
How do Organisms Reproduce | जीव जनन कैसे करते हैं |
Heredity | आनुवंशिकता |
Heredity and Evolution | आनुवंशिकता एवं जैव विकास |
Light: Reflection and Refraction | प्रकाश: परावर्तन तथा अपवर्तन |
Human Eye and the Colourful World | मानव नेत्र तथा रंगबिरंगा संसार |
Electricity | विद्युत |
Sources of Energy | ऊर्जा के स्रोत |
Our Environment | हमारा पर्यावरण |
Management of Natural Resources | प्राकृतिक संसाधनों का प्रबंधन |
Real Numbers | वास्तविक संख्याएँ |
Polynomials | बहुपद |
Pair of Linear Equations in Two Variables | दो चर वाले रैखिक समीकरण युग्म |
Quadratic Equations | द्विघात समीकरण |
Arithmetic Progressions | समांतर श्रेढ़ियाँ |
Triangles | त्रिभुज |
Coordinate Geometry | निर्देशांक ज्यामिति |
Introduction to Trigonometry | त्रिकोणमिति का परिचय |
Some Applications of Trigonometry | त्रिकोणमिति के कुछ अनुप्रयोग |
Circles | वृत्त |
Areas Related to Circles | वृत्तों से संबंधित क्षेत्रफल |
Surface Areas and Volumes | पृष्ठीय क्षेत्रफल और आयतन |
Statistics | सांख्यिकी |
`;

// compare without case, plurals, "the / and / &" and small Hindi spelling variants (म्ब / ंब, एवं / तथा / और)
const norm = s => String(s || "").normalize("NFC").toLowerCase().replace(/(?:ङ्|ञ्|ण्|न्|म्)(?=[क-म])/g, "ं").replace(/[ँ़]/g, m => (m === "ँ" ? "ं" : ""))
  .replace(/&/g, " and ").replace(/[^a-z0-9\u0900-\u097F]+/g, " ").split(" ").filter(w => w && !/^(the|and|एवं|तथा|और|व)$/.test(w)).map(w => (/^[a-z]{4,}s$/.test(w) && !/(ss|ics)$/.test(w) ? w.slice(0, -1) : w)).join("");
const CHAPTERS = LIST.trim().split("\n").map(l => l.split("|").map(x => x.trim()))
  .map(([en, hi, more]) => ({ name_en: en, name_hi: hi, keys: [en, hi, ...(more || "").split(";")].map(norm).filter(Boolean) }));

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}
function inList(s) {
  const k = norm(s); if (!k) return null;
  const exact = CHAPTERS.find(c => c.keys.includes(k)); if (exact) return exact;
  if (!/^[a-z0-9]{9,}$/.test(k)) return null; // spelling mistakes only in longer English names
  const near = CHAPTERS.map(c => ({ c, d: Math.min(...c.keys.map(x => (/^[a-z0-9]+$/.test(x) ? distance(k, x) : 99))) })).sort((a, b) => a.d - b.d);
  return near[0].d <= (k.length >= 16 ? 2 : 1) && near[1].d > near[0].d ? near[0].c : null;
}

const SUBJECT = "physics|chemistry|biology|botany|zoology|mathematics|maths?|science|भौतिक(?:ी| विज्ञान| शास्त्र)|रसायन(?: विज्ञान| शास्त्र)|जीव ?विज्ञान|गणित|विज्ञान";
const NOISE = new RegExp([
  "\\.pdf$", "(?:target )?(?:objective|mcqs?|multiple choice|important|previous year|practice)(?: (?:type|questions?|answers?|mcqs?|papers?|and|&))*",
  "question bank", "digital book", "question(?:s)? (?:and |& )?answers?", "with answers?", "bseb|cbse|ncert|neet|jee|pyqs?",
  "(?:class|std|कक्षा)\\s*[-–:]?\\s*(?:1[0-2]|xii?|x|१[०-२])(?:th)?", "1[0-2]th(?: class)?", "वस्तुनिष्ठ प्रश्न(?:ोत्तर)?", "\\bv\\d+$"].map(x => `(?<![\\p{L}\\p{M}])(?:${x})(?![\\p{L}\\p{M}])`).join("|"), "giu");
const EDGE = /^[\s.,;:·|\-–—_()[\]]+|[\s.,;:·|\-–—_([]+$/g;
const NUMBER = /^(?:(?:chapter|unit|lesson|ch|अध्याय|इकाई|पाठ)\.?\s*[-–:.]?\s*(?:[\d०-९]+|[ivx]+\b)?|[\d०-९]+(?=[\s.):\-–])(?!\s*-?\s*d\b)|[ivx]+(?=[.)]))[\s.):\-–]*/i;
const SMALL = /^(of|and|the|in|to|its|a|an|on|for|with|by)$/i;
const title = s => (/[a-z]/.test(s) && /[A-Z]/.test(s) ? s : s.toLowerCase().split(" ").map((w, i) => (i && SMALL.test(w) ? w : w.replace(/^\(?[a-z]/, c => c.toUpperCase()))).join(" "));

// one name without number, subject, class …; "" when nothing is left
function strip(s) {
  let t = String(s || "").normalize("NFC").replace(/[_\s]+/g, " ").trim();
  for (let before = null; before !== t; ) {
    before = t;
    if (inList(t)) return t; // "Chemistry in Everyday Life", "Solutions"
    t = t.replace(NOISE, " ").replace(/\s+/g, " ").replace(EDGE, "").replace(NUMBER, "").replace(EDGE, "");
    if (inList(t)) return t;
    t = t.replace(new RegExp(`^(?:${SUBJECT})(?:\\s*[-–:·|,]\\s*|\\s+(?!(?:in|of|and|में|के|की|का)\\s)|$)`, "iu"), "")
      .replace(new RegExp(`(?:\\s*[-–:·|,]\\s*)(?:${SUBJECT})$`, "iu"), "").replace(/\s+[\d०-९]+$/, "").replace(/\(\s*\)/g, "").replace(EDGE, "");
  }
  return t;
}
// "PHYSICS · 2. CURRENT ELECTRICITY / विद्युत धारा" → its parts, cleaned
const pieces = s => String(s || "").split(/\s*[·|•\n]\s*|\s+\/\s+|\s+[-–—]\s+|[([](?=[\u0900-\u097F])|[)\]](?=\s*$)/).map(strip).filter(x => /\p{L}/u.test(x));
const HINDI = /[\u0900-\u097F]/;

export function chapterName(en, hi = "") {
  const parts = [...[en, hi].map(strip), ...pieces(en), ...pieces(hi)];
  for (const p of parts) { const c = inList(p); if (c) return { name_en: c.name_en, name_hi: c.name_hi }; }
  const E = pieces(en), H = pieces(hi);
  const name_en = title(E.find(x => !HINDI.test(x)) || H.find(x => !HINDI.test(x)) || E[0] || H[0] || "");
  return { name_en, name_hi: H.find(x => HINDI.test(x)) || E.find(x => HINDI.test(x)) || name_en };
}
