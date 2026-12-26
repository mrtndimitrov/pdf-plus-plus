// The text of the documents' pages, as they are now (src/shared/pagetext.js),
// read with pdf.js the first time it is needed and kept.
import { letterWidths } from './render.js';

const T = window.pdfPageText;
const TextEdit = window.pdfTextEdit;

const NONE = { lines: [], blocks: [] };

const pen = document.createElement('canvas').getContext('2d');
export function measure(text, font) {
  const wanted = /px/.test(font ?? '') ? font : `100px ${font || 'sans-serif'}`;
  if (measure.font !== wanted) {
    pen.font = wanted;
    measure.font = wanted;
  }
  return pen.measureText(text).width;
}

// A page of a PDF as it came: { lines, blocks }, read once per source.
function ownText(doc, page) {
  const source = doc.sources.get(page.source);
  if (!source) return NONE; // the document was closed
  source.texts ??= new Map(); // index -> Promise, and once read the text itself
  if (!source.texts.has(page.index)) {
    const loading = source.pdf
      .getPage(page.index + 1)
      .then((p) => p.getTextContent())
      .then((content) => TextEdit.allLinesFromTextContent(content))
      .catch(() => [])
      .then((lines) => {
        const text = { lines, blocks: T.blocksOf(lines) };
        source.texts.set(page.index, text);
        return text;
      });
    source.texts.set(page.index, loading);
  }
  return source.texts.get(page.index);
}

// The PDF's own lines that can be edited, whatever was changed here since:
// null while they are being read.
const across = (text) => text.lines.filter((line) => line.turn === 0);
export function ownLinesNow(doc, page) {
  if (page.kind !== 'pdf') return [];
  const own = ownText(doc, page);
  return own instanceof Promise ? null : across(own);
}
export const ownLines = async (doc, page) => (page.kind === 'pdf' ? across(await ownText(doc, page)) : []);

/**
 * Gets the exact places of the letters of a page that has marks on it (until
 * then they are measured with a font like the PDF's). True when they have
 * just come, so the marks are to be drawn again.
 */
export async function placeLetters(doc, page) {
  const source = page.kind === 'pdf' ? doc.sources.get(page.source) : null;
  source && (source.placed ??= new Set());
  if (!source || source.placed.has(page.index)) return false;
  source.placed.add(page.index);
  try {
    const { lines } = await ownText(doc, page);
    if (!lines.length) return false;
    T.placeLetters(lines, await letterWidths(source.pdf, page.index));
    return true;
  } catch {
    return false; // the document was closed, or the page can't be read: measured as before
  }
}

const changesText = (item) => item.type === 'text' || item.role === 'erase';

function withItems(doc, page, own) {
  const items = page.items.filter(changesText);
  if (!items.length) return own;
  // The same object until the page's text changes: a selection holds on to it.
  doc.texts ??= new Map();
  const mark = JSON.stringify(items);
  const kept = doc.texts.get(page.key);
  if (kept?.own === own && kept.mark === mark) return kept.text;
  const lines = T.pageLines(own.lines, page, measure);
  const text = { lines, blocks: T.blocksOf(lines) };
  doc.texts.set(page.key, { own, mark, text });
  return text;
}

/** { lines, blocks } of a page, or null while the PDF's own text is still being read. */
export function pageTextNow(doc, page) {
  const own = page.kind === 'pdf' ? ownText(doc, page) : NONE;
  return own instanceof Promise ? null : withItems(doc, page, own);
}

export async function pageText(doc, page) {
  const own = page.kind === 'pdf' ? await ownText(doc, page) : NONE;
  return withItems(doc, page, own);
}

/**
 * Every page's: [{ key, page, view, lines, blocks }]. progress(done, all) is
 * told now and then; stop() true ends it, with null.
 */
export async function docText(doc, { progress = null, stop = () => false } = {}) {
  const pages = [...doc.pages];
  const out = [];
  let told = performance.now();
  for (let i = 0; i < pages.length; i += 8) {
    const some = pages.slice(i, i + 8);
    const texts = some.map((page) => pageTextNow(doc, page));
    const all = texts.every(Boolean) ? texts : await Promise.all(some.map((page) => pageText(doc, page)));
    if (stop()) return null;
    some.forEach((page, k) => out.push({ key: page.key, page, view: page.view, ...all[k] }));
    if (progress && performance.now() - told > 250) {
      told = performance.now();
      progress(out.length, pages.length);
    }
  }
  return out;
}

export const boxOf = (page, { line, from, to }) => T.boxOf(line, from, to, page.view, measure);
export const boxesOf = (page, block, from = 0, to = block.text.length) => T.slices(block, from, to).map((slice) => boxOf(page, slice));

/** The document's text for a model: paragraphs apart, headings marked. */
export async function plainText(doc) {
  const pages = await docText(doc, { stop: () => doc.closed });
  return blocksText(T.reading(pages ?? []));
}
export const blocksText = (blocks) => blocks.map((b) => (b.heading ? `## ${b.text}` : b.text)).join('\n\n');
