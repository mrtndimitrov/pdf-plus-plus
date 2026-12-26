// File > Print: each page drawn at print quality on a sheet of its own, for
// the system's print dialog (styles.css shows only those while printing).
import { byId } from './ui.js';
import { drawPdfPage, loadPdf } from './render.js';
import { pageFrame } from './doc.js';

/* global api */
const sheets = byId('print-pages');

/**
 * Prints doc. build(): its PDF as it would be saved, when anything was added
 * or isn't a PDF's page. progress(done, all) is told as pages are drawn.
 */
export async function printDoc(doc, { build, progress }) {
  const pages = [...doc.pages];
  const asItCame = pages.every((page) => page.kind === 'pdf' && !page.items.length);
  const built = asItCame ? null : await loadPdf(await build(), doc.name);
  const dpi = pages.length > 100 ? 150 : 200;
  const ratio = Math.min(window.devicePixelRatio || 1, 3); // drawPdfPage multiplies by it
  const urls = [];
  const title = document.title;
  try {
    for (const [i, page] of pages.entries()) {
      progress(i + 1, pages.length);
      const { width, height, turn } = pageFrame(page);
      const pdf = built ? built.pdf : doc.sources.get(page.source).pdf;
      const canvas = document.createElement('canvas');
      // A wide page is turned to fill an upright sheet (back, if it was turned here).
      const extra = width <= height ? 0 : turn === 270 ? 90 : 270;
      await drawPdfPage(pdf, built ? i : page.index, canvas, dpi / 72 / ratio, (turn + extra) % 360).promise;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      canvas.width = 0;
      const img = new Image();
      img.src = URL.createObjectURL(blob);
      urls.push(img.src);
      await img.decode();
      const sheet = document.createElement('div');
      sheet.className = 'print-sheet';
      sheet.append(img);
      sheets.append(sheet);
    }
    document.title = doc.name; // names the print job
    progress(0, 0);
    await api.print();
  } finally {
    document.title = title;
    sheets.replaceChildren();
    for (const url of urls) URL.revokeObjectURL(url);
    built?.task.destroy();
  }
}
