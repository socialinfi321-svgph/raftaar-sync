/*
 * "Make clean version" of a cropped figure. Gemini looks at the crop and returns either
 *   - kind "graph": a JSON spec of a simple line graph, which we draw as SVG ourselves (specToSvg), or
 *   - kind "svg":   an SVG of a simple shape / circuit, or
 *   - kind "none":  too complex to redraw — keep the original.
 * The result is only a candidate: the app shows it next to the original and saves it (diagram_spec / diagram_svg)
 * only after the admin approves. The original crop is always kept. SVG is shown with <img>, never injected as HTML,
 * so nothing inside it can run.
 */
import { callGemini } from "./gemini.js";

const STR = { type: "STRING" }, NUM = { type: "NUMBER" };
const obj = (properties, order) => ({ type: "OBJECT", properties, required: order, propertyOrdering: order });
const CLEAN_SCHEMA = obj({
  kind: { type: "STRING", enum: ["graph", "svg", "none"] },
  note: STR,
  graph: obj({
    x_label: STR, y_label: STR, x_min: NUM, x_max: NUM, y_min: NUM, y_max: NUM,
    lines: { type: "ARRAY", items: obj({ label: STR, points: { type: "ARRAY", items: obj({ x: NUM, y: NUM }, ["x", "y"]) } }, ["label", "points"]) }
  }, ["x_label", "y_label", "x_min", "x_max", "y_min", "y_max", "lines"]),
  svg: STR
}, ["kind", "note", "graph", "svg"]);

const CLEAN_RULES = `Redraw this figure from an exam question as a clean, exact, simple version.
- A simple line graph (axes + one or more lines/curves): kind "graph". Fill graph with the axis labels exactly as printed, the axis ranges and, for each line, its label (or "") and enough points to trace its shape exactly (straight line: 2 points; curve: 8–15 points). Use the printed scale; if there are no numbers, use 0–10 and keep the shape. svg = "".
- A simple shape, circuit, ray diagram or apparatus: kind "svg". svg = one complete <svg> element with viewBox, black strokes on white, labels as <text> exactly as printed (Unicode symbols like Ω, ε, ρ). Only basic shapes (line, polyline, path, rect, circle, ellipse, polygon, text, g). No scripts, no images, no links, no CSS. graph = empty values.
- Anything too complex to redraw exactly (photos, detailed structures): kind "none".
- Never invent labels, values or parts that are not in the figure. note: one short line about what you drew.`;

export async function makeCleanDiagram({ image, key, model }) {
  const [head, data] = image.split(",");
  const out = await callGemini({ key, model, thinking: "low", temperature: 0.1, schema: CLEAN_SCHEMA,
    parts: [{ text: "FIGURE:" }, { inline_data: { mime_type: head.slice(5, head.indexOf(";")) || "image/jpeg", data } }, { text: CLEAN_RULES }] });
  if (out.kind === "graph" && out.graph?.lines?.some(l => l.points?.length >= 2)) {
    return { kind: "graph", note: out.note || "", spec: JSON.stringify(out.graph), svg: specToSvg(out.graph) };
  }
  if (out.kind === "svg") {
    const svg = safeSvg(out.svg);
    if (svg) return { kind: "svg", note: out.note || "", spec: "", svg };
  }
  return { kind: "none", note: out.note || "Yeh figure itna simple nahi ki saaf dobara banaya ja sake." };
}

const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Draw a line-graph spec as SVG.
export function specToSvg(g) {
  const W = 480, H = 340, L = 56, R = 20, T = 20, B = 50;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  let x0 = num(g.x_min, 0), x1 = num(g.x_max, 10), y0 = num(g.y_min, 0), y1 = num(g.y_max, 10);
  if (x1 <= x0) x1 = x0 + 1;
  if (y1 <= y0) y1 = y0 + 1;
  const X = x => L + ((x - x0) / (x1 - x0)) * (W - L - R), Y = y => H - B - ((y - y0) / (y1 - y0)) * (H - T - B);
  const ticks = (a, b) => Array.from({ length: 6 }, (_, i) => a + ((b - a) * i) / 5);
  const fmt = v => String(Math.round(v * 100) / 100);
  const colors = ["#1f5fbf", "#c0392b", "#1e8449", "#8e44ad"];
  const parts = [
    `<rect width="${W}" height="${H}" fill="#fff"/>`,
    `<line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="#111" stroke-width="1.5"/>`,
    `<line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" stroke="#111" stroke-width="1.5"/>`,
    ...ticks(x0, x1).map(v => `<line x1="${X(v)}" y1="${H - B}" x2="${X(v)}" y2="${H - B + 5}" stroke="#111"/><text x="${X(v)}" y="${H - B + 18}" font-size="11" text-anchor="middle">${fmt(v)}</text>`),
    ...ticks(y0, y1).map(v => `<line x1="${L - 5}" y1="${Y(v)}" x2="${L}" y2="${Y(v)}" stroke="#111"/><text x="${L - 8}" y="${Y(v) + 4}" font-size="11" text-anchor="end">${fmt(v)}</text>`),
    `<text x="${(L + W - R) / 2}" y="${H - 10}" font-size="13" text-anchor="middle">${esc(g.x_label)}</text>`,
    `<text x="16" y="${(T + H - B) / 2}" font-size="13" text-anchor="middle" transform="rotate(-90 16 ${(T + H - B) / 2})">${esc(g.y_label)}</text>`
  ];
  (g.lines || []).forEach((l, i) => {
    const pts = (l.points || []).filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)).sort((a, b) => a.x - b.x);
    if (pts.length < 2) return;
    const c = colors[i % colors.length];
    parts.push(`<polyline fill="none" stroke="${c}" stroke-width="2" points="${pts.map(p => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(" ")}"/>`);
    if (l.label) { const p = pts[pts.length - 1]; parts.push(`<text x="${X(p.x) - 4}" y="${Y(p.y) - 6}" font-size="12" fill="${c}" text-anchor="end">${esc(l.label)}</text>`); }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="sans-serif">${parts.join("")}</svg>`;
}

// Keep only a plain <svg>…</svg>; drop scripts, event handlers, links and foreign content. (Shown via <img> anyway.)
export function safeSvg(s) {
  const m = String(s || "").match(/<svg[\s\S]*<\/svg>/i);
  if (!m) return "";
  let svg = m[0]
    .replace(/<(script|foreignObject|iframe|image|use|a|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|foreignObject|iframe|image|use|a|style)\b[^>]*\/?>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(xlink:)?href\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  if (!/xmlns=/.test(svg)) svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return svg;
}

export const svgUrl = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
// what to show for a question's figure: the approved clean version, else the original crop
export const shownDiagram = row => (row?.diagram_svg ? svgUrl(row.diagram_svg) : row?.diagram || "");

// An image chosen or pasted by the admin → a small data URL, longest side at most 1200 px (like the crops from a PDF)
const MAX_SIDE = 1200;
export async function imageToDataUrl(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file?.type || "")) throw new Error("Sirf PNG, JPG ya WebP image chalegi.");
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("Ye image khul nahi rahi (file kharab hai)."); }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
  const webp = c.toDataURL("image/webp", 0.85);
  return webp.startsWith("data:image/webp") ? webp : c.toDataURL("image/jpeg", 0.9);
}
