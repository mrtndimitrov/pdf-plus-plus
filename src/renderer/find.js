// Find (Ctrl+F) and Replace (Ctrl+H): a bar over the document's top right
// corner. It looks through the text of the pages as they are now, paragraph by
// paragraph (so words over the end of a line are found), marks every match and
// goes from one to the next. Replacing changes the lines the match is on, as
// Edit text does (viewer.js, lineItems).
import { app, byId, dialogOpen, focusActive, numberFormat, remember, recall, WORD_CHAR } from './ui.js';
import { boxesOf, docText } from './text.js';
import { hasSelection, selectionStart, selectionText } from './selection.js';
import { pageFrame } from './doc.js';
import { drawPdfPage } from './render.js';

const T = window.pdfPageText;
const MAX_MATCHES = 10_000; // past this, the count says "10,000+"

const els = {
  bar: byId('find-bar'),
  expand: byId('find-expand'),
  text: byId('find-text'),
  count: byId('find-count'),
  previous: byId('find-previous'),
  next: byId('find-next'),
  close: byId('find-close'),
  replaceRow: byId('find-replace-row'),
  replacement: byId('find-replacement'),
  replaceOne: byId('find-replace-one'),
  replaceAll: byId('find-replace-all'),
};
const OPTIONS = { matchCase: byId('find-case'), wholeWord: byId('find-word'), regex: byId('find-regex') };

const find = {
  open: false,
  query: '',
  replacement: '',
  matchCase: false,
  wholeWord: false,
  regex: false,
  error: false, // the regular expression doesn't compile
  matches: [], // { key, index (of the page), block (its number), of (the block), start, end, match }
  byPage: new Map(), // page key -> its matches
  capped: false,
  current: -1, // the match it is on, or -1
  // Where looking starts: a place on the pages, { index, y }, or in their text,
  // { index, block, start }.
  origin: { index: 0, y: 0 },
  doc: null, // what was looked through, and its version then
  version: -1,
  run: 0, // the latest look, and whether it is still going
  looking: null,
  note: '', // "Replaced 3", until the next search
};

export const findOpen = () => find.open;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The search as a regular expression, or null when there is nothing to look
// for or it doesn't compile. A space finds any white space.
function findPattern() {
  find.error = false;
  if (!find.query) return null;
  const source = find.regex ? find.query : escapeRegExp(find.query).replace(/\s+/g, '\\s+');
  const flags = `gm${find.matchCase ? '' : 'i'}`;
  // With u (\p{L} and the like), else without (where u is stricter: \-, {).
  for (const unicode of ['u', '']) {
    try {
      return new RegExp(source, flags + unicode);
    } catch {
      /* try the next */
    }
  }
  find.error = true;
  return null;
}

const isWordChar = (ch) => ch !== undefined && (ch === '_' || WORD_CHAR.test(ch));

// Whole words only: a match that begins or ends inside a word doesn't count.
function standsAlone(text, start, end) {
  if (isWordChar(text[start]) && isWordChar(text[start - 1])) return false;
  return !(isWordChar(text[end - 1]) && isWordChar(text[end]));
}

// The pattern's matches in text, in order, at most limit; empty ones don't count.
function matchesIn(text, pattern, limit) {
  const found = [];
  let match;
  pattern.lastIndex = 0;
  while (found.length < limit && (match = pattern.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    if (start === end) {
      pattern.lastIndex = start + (pattern.unicode && text.codePointAt(start) > 0xffff ? 2 : 1);
      continue;
    }
    if (find.wholeWord && !standsAlone(text, start, end)) {
      pattern.lastIndex = start + 1; // a whole word may still start further in
      continue;
    }
    found.push({ start, end, match });
  }
  return found;
}

function matchesOn(pages, pattern, limit) {
  const found = [];
  pages.forEach((page, index) => {
    page.blocks.forEach((of, block) => {
      if (found.length >= limit) return;
      for (const m of matchesIn(of.text, pattern, limit - found.length)) found.push({ key: page.key, index, block, of, ...m });
    });
  });
  return found;
}

// The boxes of a match on its page.
const matchBoxes = (page, m) => boxesOf(page, m.of, m.start, m.end);

function isAfterOrigin(m) {
  const { index, y, block, start } = find.origin;
  if (m.index !== index) return m.index > index;
  if (block !== undefined) return m.block > block || (m.block === block && m.start >= start);
  const page = app.active.page(m.key);
  const [box] = page ? matchBoxes(page, m) : [];
  return !box || app.viewer.seenTop(page, box) >= y - 1;
}

function firstFromOrigin() {
  if (!find.matches.length) return -1;
  const at = find.matches.findIndex(isAfterOrigin);
  return at === -1 ? 0 : at;
}

function setMatches(matches) {
  find.matches = matches;
  find.byPage = new Map();
  for (const m of matches) {
    if (!find.byPage.has(m.key)) find.byPage.set(m.key, []);
    find.byPage.get(m.key).push(m);
  }
}

// Looks again: the search or the document changed. With seek it goes to the
// first match from the origin; otherwise it stays on the one it was on.
export function refreshFind({ seek = false } = {}) {
  if (!find.open) return Promise.resolve();
  const run = ++find.run;
  find.looking = look(run, seek).finally(() => {
    if (run === find.run) find.looking = null;
  });
  return find.looking;
}

async function look(run, seek) {
  const doc = app.active;
  const pattern = doc ? findPattern() : null;
  const was = find.doc === doc ? find.matches[find.current] : null;
  let matches = [];
  if (pattern) {
    const pages = await docText(doc, {
      progress: (done, all) => run === find.run && (els.count.textContent = `Searching… ${Math.round((done / all) * 100)}%`),
      stop: () => run !== find.run || app.active !== doc,
    });
    if (!pages || run !== find.run) return;
    matches = matchesOn(pages, pattern, MAX_MATCHES + 1);
  }
  find.doc = doc;
  find.version = doc?.version ?? -1;
  find.capped = matches.length > MAX_MATCHES;
  setMatches(matches.slice(0, MAX_MATCHES));
  if (seek) {
    find.current = firstFromOrigin();
    goToMatch();
  } else {
    find.current = was ? find.matches.findIndex((m) => m.key === was.key && m.block === was.block && m.start === was.start && m.end === was.end) : -1;
  }
  showFind();
}

/** The document on screen, or its text, changed. */
export function findFollows() {
  if (!find.open || (find.doc === app.active && find.version === app.active?.version)) return;
  find.note = '';
  refreshFind();
}

function goToMatch() {
  const m = find.matches[find.current];
  const page = m && app.active?.page(m.key);
  if (!page) return;
  find.origin = { index: m.index, block: m.block, start: m.start };
  const [box] = matchBoxes(page, m);
  if (box) app.viewer.reveal(m.key, box, { clear: els.bar.offsetHeight + 16 });
}

/** What Find marks on a page: [{ box, kind }]. */
export function findMarks(page) {
  if (!find.open || find.doc !== app.active) return [];
  const current = find.matches[find.current];
  return (find.byPage.get(page.key) ?? []).flatMap((m) => matchBoxes(page, m).map((box) => ({ box, kind: m === current ? 'find-current' : 'find' })));
}

// Next (1) or previous (-1) match: from the one it is on, else from the top of
// what is in view.
async function stepFind(direction) {
  if (!find.open || !app.active) return;
  if (find.looking) await find.looking;
  else if (find.doc !== app.active || find.version !== app.active.version) await refreshFind();
  const n = find.matches.length;
  find.note = '';
  if (n) {
    if (find.current >= 0) find.current = (find.current + direction + n) % n;
    else {
      find.origin = app.viewer.topPlace();
      const first = firstFromOrigin();
      find.current = direction > 0 ? first : (first - 1 + n) % n;
    }
    goToMatch();
  }
  showFind();
}

function showFind() {
  const n = find.matches.length;
  const count = (k) => numberFormat.format(k) + (find.capped && k === n ? '+' : '');
  let text = '';
  if (find.note) text = find.note;
  else if (find.error) text = 'Invalid pattern';
  else if (!find.query) text = '';
  else if (!n) text = 'No results';
  else if (find.current >= 0) text = `${numberFormat.format(find.current + 1)} of ${count(n)}`;
  else text = `${count(n)} ${n === 1 ? 'match' : 'matches'}`;
  els.count.textContent = text;
  els.count.dataset.state = find.error ? 'bad' : '';
  els.text.setAttribute('aria-invalid', String(find.error));
  for (const button of [els.previous, els.next, els.replaceOne, els.replaceAll]) button.disabled = !n;
  app.viewer.drawMarks();
}

function showReplaceRow(shown) {
  els.replaceRow.hidden = !shown;
  els.expand.setAttribute('aria-expanded', String(shown));
  els.expand.setAttribute('aria-label', shown ? 'Hide Replace' : 'Show Replace');
  els.expand.title = shown ? 'Hide Replace' : 'Replace (Ctrl+H)';
}

// Ctrl+F (find) and Ctrl+H (replace too). What is selected on the pages
// becomes the search; it starts there, or from the top of what is in view.
export function openFind({ replace = false } = {}) {
  if (!app.active || dialogOpen()) return;
  app.viewer.commitEditing();
  const inBar = find.open && els.bar.contains(document.activeElement);
  const selected = !inBar && hasSelection() ? selectionText() : '';
  const seed = selected.trim() && selected.length <= 200 && !selected.includes('\n') ? selected.trim() : null;
  const wasOpen = find.open;
  find.open = true;
  els.bar.hidden = false;
  showReplaceRow(replace || (wasOpen && !els.replaceRow.hidden));
  if (seed) {
    find.query = find.regex ? escapeRegExp(seed) : seed;
    els.text.value = find.query;
  }
  find.note = '';
  if (seed || !wasOpen || find.current < 0) find.origin = (seed && selectionStart()) || app.viewer.topPlace();
  const field = replace && find.query ? els.replacement : els.text;
  field.focus();
  field.select();
  refreshFind({ seek: true });
}

// F3 and Shift+F3: the bar opens (without the focus) with the last search.
export async function findAgain(direction) {
  if (!app.active || dialogOpen()) return;
  if (!find.query) {
    openFind();
    return;
  }
  if (!find.open) {
    find.open = true;
    els.bar.hidden = false;
    showReplaceRow(false);
    find.current = -1;
    await refreshFind();
  }
  await stepFind(direction);
}

export function closeFind() {
  if (!find.open) return;
  const inBar = els.bar.contains(document.activeElement);
  find.open = false;
  find.run += 1;
  els.bar.hidden = true;
  setMatches([]);
  find.current = -1;
  find.doc = null;
  app.viewer.drawMarks();
  if (inBar) focusActive();
}

// ---------------------------------------------------------------------------
// Replacing

// The text that replaces a match. With regular expressions, $1, $<name>, $&
// and $$ as in JavaScript's replace.
function replacementFor(match) {
  if (!find.regex) return find.replacement;
  return find.replacement.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g, (all, what, name) => {
    if (what === '$') return '$';
    if (what === '&') return match[0];
    if (name !== undefined) return match.groups ? match.groups[name] ?? '' : all;
    const number = Number(what);
    if (number > 0 && number < match.length) return match[number] ?? '';
    const one = Number(what[0]); // $12 with one group: $1, then "2"
    if (what.length === 2 && one > 0 && one < match.length) return (match[one] ?? '') + what[1];
    return all;
  });
}

// What the matches change, line by line: Map line -> { key, line, cuts:
// [{ from, to, text }] }. A match over the end of a line: its replacement
// goes in the first, and the rest leaves the others (with the hyphen of a
// word that was cut there). skipped: matches on
// lines that can't be changed (set sideways, as on a page the PDF turns).
function plannedChanges(matches) {
  const lines = new Map();
  let skipped = 0;
  let count = 0;
  for (const m of matches) {
    const slices = T.slices(m.of, m.start, m.end);
    if (!slices.length || slices.some(({ line }) => line.item === undefined && line.turn !== 0)) {
      skipped += 1;
      continue;
    }
    count += 1;
    const words = replacementFor(m.match);
    slices.forEach(({ line, from, to }, i) => {
      if (!lines.has(line)) lines.set(line, { key: m.key, line, cuts: [] });
      const goesOn = i < slices.length - 1 && /^[-\u00ad\u2010]$/.test(line.text.slice(to));
      lines.get(line).cuts.push({ from, to: goesOn ? line.text.length : to, text: i ? '' : words });
    });
  }
  return { lines: [...lines.values()], skipped, count };
}

function changedText({ line, cuts }) {
  let text = line.text;
  for (const { from, to, text: words } of [...cuts].sort((a, b) => b.from - a.from)) text = text.slice(0, from) + words + text.slice(to);
  return cuts.some((c) => c.from === 0 && !c.text) ? text.trimStart() : text;
}

let replacing = false;

// Makes the changes, as one step for Undo. { count, skipped, covered (lines of
// the PDF that can only be covered) }, or null if the document changed meanwhile.
async function replaceMatches(matches) {
  const { viewer, active: doc } = app;
  const { version } = doc;
  const { lines, skipped, count } = plannedChanges(matches);
  if (!lines.length) return { count: 0, skipped, covered: 0 };

  // First what takes time: how each line of the PDF looks, and whether it can
  // be taken out (app.lineInfo); the page is drawn once for its colours.
  await Promise.all(['400', '700', 'italic 400', 'italic 700'].map((w) => document.fonts.load(`${w} 20px "pdfpp Sans"`)));
  const own = Map.groupBy(lines.filter(({ line }) => line.item === undefined), (change) => change.key);
  let done = 0;
  for (const [key, changes] of own) {
    if (own.size > 3) app.showStatus(`Replacing… page ${++done} of ${own.size}`, { stay: true });
    const page = doc.page(key);
    const canvas = document.createElement('canvas');
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    await drawPdfPage(doc.sources.get(page.source).pdf, page.index, canvas, 2 / ratio, pageFrame(page).turn).promise;
    for (const change of changes) {
      change.info = await app.lineInfo(doc, page, change.line);
      change.colors = viewer.lineColors(page, change.line, canvas);
    }
    canvas.width = 0; // its memory goes at once
  }
  if (own.size > 3) app.showStatus('');
  if (app.active !== doc || doc.version !== version) return null;

  doc.checkpoint();
  const items = Map.groupBy(lines.filter(({ line }) => line.item !== undefined), ({ line }) => line.item);
  for (const [id, changes] of items) {
    const { item } = doc.findItem(id);
    const rows = item.text.split('\n');
    for (const change of changes) rows[change.line.row] = changedText(change);
    item.text = rows.join('\n');
    if (item.text.trim()) viewer.fitText(item);
    else doc.removeItem(id);
  }
  for (const changes of own.values()) {
    for (const change of changes) viewer.lineItems(doc.page(change.key), change.info, { colors: change.colors, words: changedText(change) });
  }
  app.refresh(doc, [...new Set(lines.map(({ key }) => key))]);
  return { count, skipped, covered: [...own.values()].flat().filter(({ info }) => !info.replace).length };
}

function report({ skipped, covered }) {
  const words = [];
  if (covered) words.push(`${covered === 1 ? 'One line' : `${numberFormat.format(covered)} lines`} can only be covered: the old words stay in the file under the new ones.`);
  if (skipped) words.push(`${skipped === 1 ? 'One match is' : `${numberFormat.format(skipped)} matches are`} in text set sideways in the PDF, which can't be replaced.`);
  if (words.length) app.showStatus(words.join(' '), { stay: true });
}

async function replacingWith(task) {
  if (replacing || !find.open || !app.active) return;
  replacing = true;
  document.body.classList.add('is-busy');
  try {
    app.viewer.commitEditing();
    if (find.looking) await find.looking;
    if (find.doc !== app.active || find.version !== app.active.version) await refreshFind();
    if (!find.error && find.query) await task();
  } finally {
    replacing = false;
    document.body.classList.remove('is-busy');
  }
}

// Replace: the match it is on, then on to the next. Not on one yet: only to the next.
const replaceOne = () =>
  replacingWith(async () => {
    const m = find.matches[find.current];
    if (!m) {
      await stepFind(1);
      return;
    }
    const result = await replaceMatches([m]);
    if (!result) return;
    report(result);
    if (!result.count) {
      await stepFind(1);
      return;
    }
    find.origin = { index: m.index, block: m.block, start: m.start + replacementFor(m.match).length };
    find.note = '';
    await refreshFind({ seek: true });
  });

// Replace All: every match, in one step for Undo.
const replaceAll = () =>
  replacingWith(async () => {
    const pattern = findPattern();
    const pages = pattern && (await docText(app.active));
    const matches = pages ? matchesOn(pages, pattern, Infinity) : [];
    if (!matches.length) return;
    const result = await replaceMatches(matches);
    if (!result) return;
    report(result);
    await refreshFind();
    find.note = `Replaced ${numberFormat.format(result.count)}`;
    showFind();
  });

// ---------------------------------------------------------------------------
// The bar

const run = (task) => task().catch((err) => {
  console.error(err);
  app.showStatus(`The text could not be replaced (${err?.message ?? err}).`);
});

// The options are kept for next time; the search itself isn't.
for (const [name, button] of Object.entries(OPTIONS)) {
  find[name] = (recall('findOptions') ?? '').split(' ').includes(name);
  button.setAttribute('aria-pressed', String(find[name]));
  button.addEventListener('click', () => {
    find[name] = !find[name];
    button.setAttribute('aria-pressed', String(find[name]));
    remember('findOptions', Object.keys(OPTIONS).filter((option) => find[option]).join(' '));
    find.note = '';
    refreshFind({ seek: true });
  });
}

// The bar's buttons leave the keyboard focus where it was (in a field).
els.bar.addEventListener('mousedown', (event) => {
  if (event.target.closest('button')) event.preventDefault();
});
els.text.addEventListener('input', () => {
  find.query = els.text.value;
  find.note = '';
  refreshFind({ seek: true });
});
els.replacement.addEventListener('input', () => (find.replacement = els.replacement.value));
els.bar.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  const plain = event.key === 'Enter' && !event.ctrlKey && !event.altKey;
  if (event.key === 'Escape') closeFind();
  else if (event.key === 'Enter' && event.ctrlKey && event.altKey) run(replaceAll);
  else if (plain && event.target === els.replacement) run(replaceOne);
  else if (plain && event.target === els.text) stepFind(event.shiftKey ? -1 : 1);
  else return;
  event.preventDefault();
});
els.previous.addEventListener('click', () => stepFind(-1));
els.next.addEventListener('click', () => stepFind(1));
els.close.addEventListener('click', closeFind);
els.replaceOne.addEventListener('click', () => run(replaceOne));
els.replaceAll.addEventListener('click', () => run(replaceAll));
els.expand.addEventListener('click', () => {
  const shown = els.replaceRow.hidden;
  showReplaceRow(shown);
  (shown ? els.replacement : els.text).focus();
});
