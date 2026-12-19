import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const RENDER_SCALE = 3;  // high resolution for sharp figure crops (A4 ≈ 1790 × 2530 px)
const MAX_FIGURE = 1200; // longest side of a saved figure, px (larger crops are scaled down, smaller ones are kept)
const MAX_RENDERED = 3;  // rendered pages kept in memory (each is ~18 MB of pixels)

export async function bytesToBase64(bytes) {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  return String(url).split(",")[1];
}

/**
 * Opens a PDF once and gives:
 *  - chunk(s, e): pages s..e-1 as a small base64 PDF (for Gemini)
 *  - crop(pageIndex, box, { pad }): a figure cut out of that page as a small WebP data URL
 *    box = [ymin, xmin, ymax, xmax] on a 0–1000 scale (Gemini's box format)
 *  - pageImage(pageIndex): the whole page as a JPEG data URL (for the manual re-crop tool)
 */
export async function openPdf(bytes) {
  const lib = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const chunkCache = new Map();
  let jsDoc = null;
  const rendered = new Map(); // pageIndex → Promise<canvas>, oldest first

  async function chunk(s, e) {
    const k = `${s}-${e}`;
    if (!chunkCache.has(k)) chunkCache.set(k, (async () => {
      const doc = await PDFDocument.create();
      (await doc.copyPages(lib, Array.from({ length: e - s }, (_, i) => s + i))).forEach(p => doc.addPage(p));
      return bytesToBase64(await doc.save());
    })());
    return chunkCache.get(k);
  }

  function renderPage(i) {
    if (rendered.has(i)) { const p = rendered.get(i); rendered.delete(i); rendered.set(i, p); return p; }
    const p = (async () => {
      jsDoc ||= await pdfjs.getDocument({ data: bytes.slice() }).promise; // pdf.js takes ownership of the buffer
      const page = await jsDoc.getPage(i + 1);
      const viewport = page.getViewport({ scale: RENDER_SCALE });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      return canvas;
    })();
    rendered.set(i, p);
    while (rendered.size > MAX_RENDERED) rendered.delete(rendered.keys().next().value);
    return p;
  }

  async function crop(pageIndex, box, { pad = 15 } = {}) {
    if (!Array.isArray(box) || box.length !== 4) return "";
    let [y0, x0, y1, x1] = box.map(Number);
    if (![y0, x0, y1, x1].every(Number.isFinite) || y1 <= y0 || x1 <= x0) return "";
    const page = await renderPage(pageIndex);
    y0 = Math.max(0, y0 - pad); x0 = Math.max(0, x0 - pad); y1 = Math.min(1000, y1 + pad); x1 = Math.min(1000, x1 + pad);
    const sx = (x0 / 1000) * page.width, sy = (y0 / 1000) * page.height;
    const sw = ((x1 - x0) / 1000) * page.width, sh = ((y1 - y0) / 1000) * page.height;
    if (sw < 20 || sh < 20) return "";
    const out = document.createElement("canvas");
    const k = Math.min(1, MAX_FIGURE / Math.max(sw, sh));
    out.width = Math.round(sw * k); out.height = Math.round(sh * k);
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(page, sx, sy, sw, sh, 0, 0, out.width, out.height);
    const webp = out.toDataURL("image/webp", 0.85);
    return webp.startsWith("data:image/webp") ? webp : out.toDataURL("image/jpeg", 0.9); // browser without WebP encoding
  }

  async function pageImage(pageIndex) {
    return (await renderPage(pageIndex)).toDataURL("image/jpeg", 0.85);
  }

  return { pageCount: lib.getPageCount(), chunk, crop, pageImage };
}
