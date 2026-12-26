// Selecting the text of the pages with the Select tool: drag over it, double-
// click a word, triple-click a line, Shift+click to stretch it; over as many
// pages as it takes. The selection is places in the text, not of the browser:
// the pages' text is only drawn.
import { app, area, WORD_CHAR } from './ui.js';
import { boxOf, pageText, pageTextNow, docText, measure } from './text.js';

const T = window.pdfPageText;

// { doc, anchor, head }: a place is { key, text (the page's, text.js), line, at }.
let selected = null;
const listeners = [];
export const onSelection = (fn) => listeners.push(fn);
const told = () => {
  if (selected && selected.doc === app.active) {
    // The pages between are read, for copying.
    const ends = [selected.anchor, selected.head].map((place) => selected.doc.pageIndex(place.key)).sort((a, b) => a - b);
    for (const page of selected.doc.pages.slice(ends[0], ends[1] + 1)) pageTextNow(selected.doc, page);
  }
  app.viewer.drawMarks();
  for (const fn of listeners) fn();
};

export function clearSelection() {
  if (!selected) return;
  selected = null;
  told();
}

// The selection, if its text is still there as it was: { doc, from, to } in order.
function current() {
  if (!selected || selected.doc !== app.active) return null;
  const { doc, anchor, head } = selected;
  const [a, b] = [anchor, head].map((place) => doc.pageIndex(place.key));
  const stands = (place, index) => index !== -1 && pageTextNow(doc, doc.pages[index]) === place.text;
  if (!stands(anchor, a) || !stands(head, b)) {
    selected = null;
    return null;
  }
  const order = a - b || anchor.line - head.line || anchor.at - head.at;
  if (!order) return null;
  return order < 0 ? { doc, from: anchor, to: head } : { doc, from: head, to: anchor };
}

export const hasSelection = () => Boolean(current());

/** Where the selection starts: { index (of the page), y (down it, as seen) }, or null. */
export function selectionStart() {
  const sel = current();
  if (!sel) return null;
  const page = sel.doc.page(sel.from.key);
  const line = sel.from.text.lines[sel.from.line];
  return { index: sel.doc.pageIndex(page.key), y: app.viewer.seenTop(page, boxOf(page, { line, from: 0, to: line.text.length })) };
}

// What of a page's lines is selected: [{ line, from, to }].
function linesOn(sel, page) {
  const { doc, from, to } = sel;
  const index = doc.pageIndex(page.key);
  const first = doc.pageIndex(from.key);
  const last = doc.pageIndex(to.key);
  const text = index >= first && index <= last ? pageTextNow(doc, page) : null;
  if (!text) return [];
  const out = [];
  text.lines.forEach((line, i) => {
    if ((index === first && i < from.line) || (index === last && i > to.line)) return;
    const a = index === first && i === from.line ? from.at : 0;
    const b = index === last && i === to.line ? to.at : line.text.length;
    if (a < b) out.push({ line, from: a, to: b });
  });
  return out;
}

export function selectionMarks(page) {
  const sel = current();
  return sel ? linesOn(sel, page).map((slice) => ({ box: boxOf(page, slice), kind: 'selection' })) : [];
}

/** The selected text as it lies on the pages, a line each: '' for none. */
export function selectionText() {
  const sel = current();
  if (!sel) return '';
  return sel.doc.pages.flatMap((page) => linesOn(sel, page).map(({ line, from, to }) => line.text.slice(from, to))).join('\n');
}

/** The selected text as paragraphs, [{ text, heading }], or null. */
export function selectionBlocks() {
  const sel = current();
  if (!sel) return null;
  const out = [];
  for (const page of sel.doc.pages) {
    const slices = new Map(linesOn(sel, page).map((slice) => [slice.line, slice]));
    if (!slices.size) continue;
    for (const block of pageTextNow(sel.doc, page).blocks) {
      let from = Infinity;
      let to = -1;
      for (const part of block.parts) {
        const slice = slices.get(part.line);
        if (!slice) continue;
        from = Math.min(from, part.at + Math.min(slice.from, part.length));
        to = Math.max(to, part.at + Math.min(slice.to, part.length));
      }
      const text = to > from ? block.text.slice(from, to).trim() : '';
      if (text) out.push({ text, heading: block.heading });
    }
  }
  return out.length ? out : null;
}

export async function selectAllText() {
  const doc = app.active;
  if (!doc) return;
  const pages = (await docText(doc, { stop: () => app.active !== doc }))?.filter((p) => p.lines.length);
  if (!pages) return;
  if (!pages.length) {
    app.showStatus('This PDF has no text to select: its pages are pictures.');
    return;
  }
  const [first, last] = [pages[0], pages.at(-1)];
  selected = {
    doc,
    anchor: { key: first.key, text: first, line: 0, at: 0 },
    head: { key: last.key, text: last, line: last.lines.length - 1, at: last.lines.at(-1).text.length },
  };
  // (docText's entries are copies: hold on to the pages' own.)
  for (const place of [selected.anchor, selected.head]) place.text = pageTextNow(doc, doc.page(place.key));
  area.last = 'pages';
  told();
}

/** The place in the text nearest to a point of a page: { ..., distance }, or null without text. */
export function placeAt(doc, page, seen, text = pageTextNow(doc, page)) {
  if (!text?.lines.length) return null;
  const point = app.viewer.unturned(page, seen);
  let line = 0;
  let least = Infinity;
  text.lines.forEach((l, i) => {
    const far = T.distance(l, point, page.view);
    if (far < least) [line, least] = [i, far];
  });
  return { key: page.key, text, line, at: T.indexAt(text.lines[line], point, page.view, measure), distance: least };
}

/** The word around a place of a line: [from, to]. */
export function wordAt(text, at) {
  let from = at;
  let to = at;
  while (from > 0 && WORD_CHAR.test(text[from - 1])) from--;
  while (to < text.length && WORD_CHAR.test(text[to])) to++;
  if (from === to && to < text.length) to++;
  return [from, to];
}

// How many presses in a row this one is (pointer events don't say): 1 to 3.
let lastPress = { time: -Infinity, x: 0, y: 0, count: 0 };
function countPress({ timeStamp: time, clientX: x, clientY: y }) {
  const again = time - lastPress.time < 500 && Math.hypot(x - lastPress.x, y - lastPress.y) < 5;
  lastPress = { time, x, y, count: again ? (lastPress.count % 3) + 1 : 1 };
  return lastPress.count;
}

/**
 * The button went down on a page, with the Select tool and not on something
 * added. clicked(): it was only a click.
 */
export async function pressOnPage(e, page, seen, clicked) {
  const { viewer, active: doc } = app;
  area.last = 'pages';
  window.getSelection().removeAllRanges(); // the summary's
  const point = { x: e.clientX, y: e.clientY };
  let pointer = point;
  let anchor = null;
  let dragging = false;
  let up = false;
  let scroller = 0;
  const { shiftKey } = e;
  const detail = countPress(e);

  const stretch = () => {
    const at = viewer.nearestPage(pointer.x, pointer.y);
    const place = at && placeAt(doc, at.page, at.point);
    if (!anchor || !place || app.active !== doc) return;
    selected = { doc, anchor, head: place };
    told();
  };
  viewer.track(
    e,
    (ev) => {
      pointer = { x: ev.clientX, y: ev.clientY };
      if (!dragging && Math.hypot(pointer.x - point.x, pointer.y - point.y) < 3) return;
      if (!dragging) {
        dragging = true;
        // Past the top or bottom edge: the pages scroll along.
        scroller = setInterval(() => {
          const r = viewer.scroller.getBoundingClientRect();
          const by = pointer.y < r.top + 16 ? pointer.y - r.top - 16 : pointer.y > r.bottom - 16 ? pointer.y - r.bottom + 16 : 0;
          if (!by) return;
          viewer.scroller.scrollTop += Math.max(-40, Math.min(40, by / 2));
          stretch();
        }, 30);
      }
      stretch();
    },
    () => {
      up = true;
      clearInterval(scroller);
      if (!dragging && !shiftKey && detail < 2) {
        clearSelection();
        clicked();
      }
    },
  );

  const text = await pageText(doc, page);
  if (app.active !== doc) return;
  const place = placeAt(doc, page, seen, text);
  if (!place) return;
  const { line } = place;
  if (shiftKey && selected?.doc === doc) {
    ({ anchor } = selected);
    selected = { doc, anchor, head: place };
    told();
  } else if (detail >= 2 && place.distance < 4) {
    const words = text.lines[line].text;
    const [from, to] = detail === 2 ? wordAt(words, place.at) : [0, words.length];
    anchor = { ...place, at: from };
    selected = { doc, anchor, head: { ...place, at: to } };
    told();
  } else anchor = place;
  if (dragging && !up) stretch();
}
