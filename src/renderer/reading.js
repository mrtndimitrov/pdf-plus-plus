// Read aloud: the pages' text, the part selected on them, or the summary, read
// by the service chosen in Read Aloud Settings (src/tts.js), and those
// settings. The service gets the text a few paragraphs at a time, the first
// piece short so the voice starts soon; the next piece is fetched while one
// plays. The paragraphs being read are tinted.
import { app, area, byId, fillSelect, focusActive, patchFor, recall, remember, WORD_CHAR } from './ui.js';
import { boxesOf, docText, pageTextNow } from './text.js';
import { hasSelection, placeAt, selectionBlocks } from './selection.js';

/* global api */
const T = window.pdfPageText;

const els = {
  readButton: byId('btn-read'),
  readingSpeed: byId('reading-speed'),
  statusReading: byId('status-reading'),
  readingText: byId('reading-text'),
  readingPause: byId('reading-pause'),
  readingStop: byId('reading-stop'),
  settings: byId('read-settings'),
  setSpeed: byId('set-speed'),
  setStatus: byId('set-status'),
  setCheck: byId('set-check'),
  setFields: [...document.querySelectorAll('[data-setting]')],
  setProviders: [...document.querySelectorAll('section[data-provider]')],
  summaryText: byId('summary-text'),
  summaryBody: byId('summary-body'),
  summaryPanel: byId('summary-panel'),
};

/** The summary's part in reading, set by summary.js: shown() is the one on show; changed(). */
export const summaryReading = { shown: () => null, changed() {} };

const FIRST_PIECE = 250; // characters: short, so the voice starts soon
const PIECE = 900; // then a few paragraphs at a time
const MAX_PIECE = 1600; // Google takes 5,000 bytes, and a letter can be 3 (Cyrillic: 2)

// A link written as a bare address is read as its site: "github.com".
function siteName(url) {
  try {
    return new URL(/^www\./i.test(url) ? `http://${url}` : url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// One line of words as the voice should have them: no runs of spaces, a table's
// cells apart, and an address read as its site.
const tidy = (text) =>
  text
    .replace(/\s*\t\s*/g, ', ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, siteName)
    .replace(/\s+/g, ' ')
    .trim();
const asSentence = (text) => (T.ENDS_SENTENCE.test(text) ? text : `${text}.`);
const hasWords = (text) => WORD_CHAR.test(text);
const spoken = (blocks) => blocks.filter(({ text }) => hasWords(text)).map((block) => ({ ...block, text: asSentence(tidy(block.text)) }));

// The document's paragraphs to read: [{ text, heading, parts: [{ key, block,
// at }] }], parts being the paragraphs of its pages (at: where in text), to
// tint; from (placeAt) starts at the word there. Null when stopped.
async function documentBlocks(doc, { from = null, progress, stop }) {
  const pages = await docText(doc, { progress, stop });
  if (!pages) return null;
  const byKey = new Map(pages.map((page, index) => [page.key, { ...page, index }]));
  let blocks = T.reading(pages).map(({ text, heading, parts }) => ({ text, heading, parts: parts.map(({ key, index, at }) => ({ key, index, at, block: byKey.get(key).blocks[index] })) }));
  if (from) {
    const page = byKey.get(from.key);
    const line = page?.lines[from.line];
    const inside = page ? page.blocks.findIndex((block) => block.parts.some((part) => part.line === line)) : -1;
    if (inside === -1) return [];
    const reached = (part) => byKey.get(part.key).index - page.index || part.index - inside;
    const first = blocks.findIndex(({ parts }) => parts.some((part) => reached(part) >= 0));
    if (first === -1) return [];
    blocks = blocks.slice(first);
    const here = blocks[0].parts.find((part) => reached(part) === 0);
    if (here) {
      const piece = here.block.parts.find((part) => part.line === line);
      const { text } = blocks[0];
      let cut = here.at + piece.at + Math.min(from.at, piece.length);
      while (cut > 0 && WORD_CHAR.test(text[cut - 1])) cut--; // the whole of the word
      const rest = text.slice(cut);
      if (hasWords(rest)) blocks[0] = { ...blocks[0], text: rest };
      else blocks.shift();
    }
  }
  return spoken(blocks);
}

// The summary's blocks to read: headings, paragraphs, list items, table rows,
// without code blocks: [{ el, text, heading }].
const SILENT = new Set(['PRE', 'HR']);
const CONTAINERS = new Set(['UL', 'OL', 'BLOCKQUOTE', 'DIV', 'TABLE', 'THEAD', 'TBODY', 'DETAILS']);
const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TR', 'SUMMARY']);
const isBlock = (el) => CONTAINERS.has(el.tagName) || BLOCKS.has(el.tagName);
const hasOwnText = (el) => [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());

// The words of one block, leaving out the blocks nested in it. With from, a
// point in the summary, only those from the word the point is in on.
function spokenText(el, from = null) {
  if (el.tagName === 'TR') return [...el.cells].map((cell) => spokenText(cell, from)).filter(Boolean).join(', ');
  let text = '';
  let cut = from ? null : 0;
  const range = from && document.createRange();
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (cut === null) {
          range.selectNodeContents(child);
          const where = range.comparePoint(from.node, from.offset);
          if (where < 0) cut = text.length;
          else if (where === 0) cut = text.length + (from.node === child ? from.offset : 0);
        }
        text += child.data;
      } else if (child.nodeType === Node.ELEMENT_NODE && !SILENT.has(child.tagName) && !isBlock(child)) {
        if (child.tagName === 'BR') text += ' ';
        else walk(child);
      }
    }
  };
  walk(el);
  if (cut === null) return '';
  while (cut > 0 && WORD_CHAR.test(text[cut - 1])) cut--; // the whole of the word the point is in
  return tidy(text.slice(cut));
}

function speechBlocks(root) {
  const blocks = [];
  const collect = (elements) => {
    for (const el of elements) {
      if (SILENT.has(el.tagName)) continue;
      if (CONTAINERS.has(el.tagName) && !hasOwnText(el)) {
        collect(el.children);
        continue;
      }
      const text = spokenText(el);
      if (hasWords(text)) blocks.push({ el, text: asSentence(text), heading: /^H[1-6]$/.test(el.tagName) });
      collect([...el.children].filter(isBlock)); // a list inside a list item
    }
  };
  collect(root.children);
  return blocks;
}

/** Read from Here in the summary: its blocks from a point ({ node, offset }) on, or null. */
export function summaryFrom(point) {
  const root = els.summaryText;
  if (!point || !root.contains(point.node)) return null;
  const blocks = speechBlocks(root);
  // The innermost block the point is in: one nested in another comes after it.
  const inside = blocks.findLastIndex(({ el }) => el.contains(point.node));
  const text = inside === -1 ? '' : spokenText(blocks[inside].el, point);
  if (hasWords(text)) return [{ ...blocks[inside], text: asSentence(text) }, ...blocks.slice(inside + 1)];
  const at = document.createRange();
  at.setStart(point.node, point.offset);
  const next = blocks.findIndex(({ el }) => at.comparePoint(el, 0) > 0);
  return next === -1 ? null : blocks.slice(next);
}

// A block too long for one request is cut after a sentence, else at a space.
function splitLong(text) {
  const parts = [];
  let rest = text;
  while (rest.length > MAX_PIECE) {
    const head = rest.slice(0, MAX_PIECE);
    let cut = 0;
    for (const match of head.matchAll(/[.!?…]["'»“”’)\]]*\s/g)) cut = match.index + match[0].length;
    if (cut < MAX_PIECE / 2) cut = head.lastIndexOf(' ') + 1;
    if (cut <= 0) cut = MAX_PIECE;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  if (rest.trim()) parts.push(rest.trim());
  return parts;
}

const SCRIPTS = Object.entries({
  latin: /\p{Script=Latin}/gu,
  cyrillic: /\p{Script=Cyrillic}/gu,
  greek: /\p{Script=Greek}/gu,
  arabic: /\p{Script=Arabic}/gu,
  hebrew: /\p{Script=Hebrew}/gu,
  cjk: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
  devanagari: /\p{Script=Devanagari}/gu,
});

// The alphabet most of the letters are in, or null when there are none.
function scriptOf(text) {
  let best = null;
  let most = 0;
  for (const [name, letters] of SCRIPTS) {
    const count = text.match(letters)?.length ?? 0;
    if (count > most) [best, most] = [name, count];
  }
  return best;
}

// Pieces of text for the service: { text, first, last } (indexes of blocks).
// A heading stays with the paragraph after it. The service reads a piece in
// one voice, so a change of alphabet (a Bulgarian section in an English
// document) starts a new piece.
function makePieces(blocks) {
  const pieces = [];
  let piece = null;
  blocks.forEach((block, index) => {
    const script = scriptOf(block.text);
    if (piece?.script && script && script !== piece.script) {
      pieces.push(piece);
      piece = null;
    }
    for (const text of splitLong(block.text)) {
      if (piece && piece.text.length + 1 + text.length > MAX_PIECE) {
        pieces.push(piece);
        piece = null;
      }
      if (piece) {
        piece.text += `\n${text}`;
        piece.last = index;
        piece.script ??= script;
      } else {
        piece = { text, first: index, last: index, script };
      }
      if (piece.text.length >= (pieces.length ? PIECE : FIRST_PIECE) && !block.heading) {
        pieces.push(piece);
        piece = null;
      }
    }
  });
  if (piece) pieces.push(piece);
  return pieces;
}

// The text selected in the summary panel, as blocks to read, or null.
export function summarySelectionBlocks() {
  const selection = window.getSelection();
  if (selection.isCollapsed || !els.summaryText.contains(selection.anchorNode) || !els.summaryText.contains(selection.focusNode)) return null;
  const blocks = spoken(
    selection
      .toString()
      .split(/\n+/)
      .map((text) => ({ text })),
  );
  return blocks.length ? blocks : null;
}

// How fast the service reads: 0.5 to 2, 1 being the voice's own speed.
let readingSpeed = 1;

// Read Aloud Settings as the main process keeps them (src/tts.js):
// { settings, providers, languages, models, defaults }. Defaults until they
// arrive.
let readAloud = {
  settings: { provider: 'service', highlight: true, follow: true },
  providers: [],
  languages: { latin: [], cyrillic: [] },
  models: [],
  defaults: {},
};

/**
 * The reading in progress: { doc, summary (the one being read, if it is the
 * summary), selection, blocks, pieces, index, audio, clips (piece index ->
 * clip, see clipFor), waiting, paused }.
 */
export let reading = null;
let starting = null; // the pages' text is being collected for one

// Reads the selection, or else the whole document; with from (placeAt), from
// a place on. A reading already going stops first. Text selected in the
// summary panel, where the reader was last, is read from there.
export async function startReading({ from = null } = {}) {
  const doc = app.active;
  if (!doc) return;
  if (!from && area.last === 'summary' && summarySelectionBlocks()) {
    readSummary();
    return;
  }
  stopReading();
  app.viewer.commitEditing();
  const selected = from ? null : selectionBlocks();
  let blocks = selected && spoken(selected);
  if (!blocks) {
    const start = {};
    starting = start;
    updateReading();
    blocks = await documentBlocks(doc, {
      from,
      progress: (done, all) => starting === start && app.showStatus(`Collecting the text… page ${done} of ${all}`),
      stop: () => starting !== start || !app.docs.includes(doc),
    });
    if (starting !== start) return;
    starting = null;
    updateReading();
    if (!blocks) return;
  }
  if (!blocks.length) {
    let text = "This PDF has no text to read aloud. Its pages may be scans: pictures of the words.";
    if (selected) text = 'The selection has no words to read aloud.';
    else if (from) text = 'There are no words to read from there on.';
    app.showStatus(text);
    return;
  }
  app.showStatus('');
  beginReading({ doc, selection: Boolean(selected), blocks });
}

// Reads the summary in the panel: the part selected in it, or all of it; with
// from (summaryFrom), from a place on. Not while it's being written.
export function readSummary(from = null) {
  const summary = summaryReading.shown();
  if (!summary?.markdown) return; // none, or one on its way
  stopReading();
  const selected = from ? null : summarySelectionBlocks();
  const blocks = from ?? selected ?? speechBlocks(els.summaryText);
  if (!blocks.length) {
    app.showStatus('The summary has no words to read aloud.');
    return;
  }
  beginReading({ doc: null, summary, selection: Boolean(selected), blocks }); // no tab: closing one doesn't stop it
}

function beginReading(session) {
  Object.assign(session, { index: 0, pieces: makePieces(session.blocks), audio: new Audio(), clips: new Map() });
  const { pieces } = session;
  session.audio.addEventListener('ended', () => {
    if (reading !== session) return;
    if (session.index + 1 < pieces.length) playPiece(session, session.index + 1);
    else stopReading();
  });
  session.audio.addEventListener('error', () => {
    if (reading !== session || !session.audio.getAttribute('src')) return;
    stopReading();
    app.showStatus("The audio couldn't be played.");
  });
  reading = session;
  playPiece(session, 0);
}

// The audio for one piece at the reading speed, asked for once: { speed, url:
// Promise of a blob: URL, or null, fixed }. speed becomes the speed it was
// made at; fixed, when the service couldn't make it at the one asked for (the
// player makes up the difference, at any speed). An error stops the reading
// (the main process has already shown it). A clip dropped for a new speed
// comes to null.
function clipFor(session, index) {
  let clip = session.clips.get(index);
  if (!clip && index < session.pieces.length) {
    clip = { speed: readingSpeed, fixed: false };
    const { text, script } = session.pieces[index];
    clip.url = api
      .speak(text, { speed: clip.speed, script })
      .catch(() => null)
      .then((result) => {
        if (reading !== session || session.clips.get(index) !== clip) return null;
        if (!result) {
          stopReading();
          return null;
        }
        if (Number.isFinite(result.speed) && result.speed !== clip.speed) {
          clip.speed = result.speed;
          clip.fixed = true;
        }
        return URL.createObjectURL(new Blob([result.audio], { type: 'audio/mpeg' }));
      });
    session.clips.set(index, clip);
  }
  return clip;
}

// How much faster than it was made a clip plays: 1, except for the part that
// was playing when the speed changed (see changeSpeed).
function setPlaybackRate(audio, rate) {
  audio.defaultPlaybackRate = rate; // a new src resets playbackRate to this
  audio.playbackRate = rate;
}

async function playPiece(session, index) {
  session.index = index;
  session.waiting = true;
  updateReading({ scroll: true });
  const clip = clipFor(session, index);
  const url = await clip.url;
  if (reading !== session || !url || session.clips.get(index) !== clip) return;
  clipFor(session, index + 1); // ready by the time this one ends
  session.waiting = false;
  session.audio.src = url;
  setPlaybackRate(session.audio, readingSpeed / clip.speed);
  if (!session.paused) session.audio.play().catch(() => {}); // a pause meanwhile interrupts play()
  updateReading();
}

// A new speed while reading: the part playing changes speed at once (the
// player stretches it, keeping the pitch), and the parts after it are asked
// for again at the new speed, unless the service can't change the speed
// anyway (asking again would only be paid for twice).
function changeSpeed(session) {
  const playing = session.waiting ? null : session.clips.get(session.index);
  for (const [index, clip] of session.clips) {
    if (clip === playing || clip.fixed) continue;
    session.clips.delete(index);
    clip.url.then((url) => url && URL.revokeObjectURL(url));
  }
  api.stopSpeaking(); // the requests for them still on the way
  if (playing) {
    setPlaybackRate(session.audio, readingSpeed / playing.speed);
    clipFor(session, session.index + 1);
  } else {
    playPiece(session, session.index);
  }
}

function setReadingSpeed(speed, { keep = true } = {}) {
  if (![...els.readingSpeed.options].some((option) => Number(option.value) === speed)) speed = 1;
  els.readingSpeed.value = String(speed);
  if (els.setSpeed.options.length) els.setSpeed.value = String(speed); // the settings dialog's copy
  if (speed === readingSpeed) return;
  readingSpeed = speed;
  if (keep) remember('readingSpeed', speed);
  if (reading) changeSpeed(reading);
}

export function stopReading() {
  const session = reading;
  if (starting) {
    starting = null; // not begun yet
    app.showStatus('');
    if (!session) updateReading();
  }
  if (!session) return;
  reading = null;
  api.stopSpeaking();
  session.audio.pause();
  session.audio.removeAttribute('src');
  for (const clip of session.clips.values()) clip.url.then((url) => url && URL.revokeObjectURL(url));
  updateReading();
}

export function togglePause() {
  const session = reading;
  if (!session) return;
  session.paused = !session.paused;
  if (session.paused) session.audio.pause();
  else if (!session.waiting) session.audio.play().catch(() => {});
  updateReading();
}

function readingStatus(session) {
  let what = session.selection ? 'the selection' : session.doc?.name;
  if (session.summary) what = session.selection ? 'the selection of the summary' : 'the summary';
  const part = session.pieces.length > 1 ? `, part ${session.index + 1} of ${session.pieces.length}` : '';
  if (session.paused) return `Paused reading ${what}${part}`;
  if (session.waiting) return `Getting the audio for ${what}${part}…`;
  return `Reading ${what} aloud${part}`;
}

function updateReading({ scroll = false } = {}) {
  const session = reading;
  els.readButton.setAttribute('aria-pressed', String(isReading()));
  updateReadTitle();
  els.statusReading.hidden = !session;
  if (session) {
    els.readingText.textContent = readingStatus(session);
    els.readingPause.textContent = session.paused ? 'Resume' : 'Pause';
  }
  markReadingPlace({ scroll });
  summaryReading.changed();
}

/** The button says what it will do: stop, read the selection, or read it all. */
export function updateReadTitle() {
  let title = 'Read aloud';
  if (isReading()) title = 'Stop reading';
  else if ((area.last === 'summary' && summarySelectionBlocks()) || hasSelection()) title = 'Read the selection aloud';
  els.readButton.title = `${title} (Ctrl+Shift+U)`;
}

/** Is something being read, or about to be? */
export const isReading = () => Boolean(reading || starting);

const paragraphsNow = (session) => {
  const { first, last } = session.pieces[session.index];
  return session.blocks.slice(first, last + 1);
};

// The paragraph's box on its page: around its lines.
function paragraphBox(page, block) {
  const boxes = boxesOf(page, block);
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x: x - 3, y: y - 2, w: Math.max(...boxes.map((b) => b.x + b.w)) - x + 6, h: Math.max(...boxes.map((b) => b.y + b.h)) - y + 4 };
}

/** What is being read of a page, to tint: [{ box, kind }]. */
export function readingMarks(page) {
  const session = reading;
  if (!session || session.selection || session.doc !== app.active || !readAloud.settings.highlight) return [];
  return paragraphsNow(session).flatMap(({ parts }) => parts.filter(({ key }) => key === page.key).map(({ block }) => ({ box: paragraphBox(page, block), kind: 'reading' })));
}

// Tints the paragraphs being read, on the pages or in the summary panel, and
// with scroll, brings them into view if they're off screen.
export function markReadingPlace({ scroll = false } = {}) {
  for (const el of document.querySelectorAll('.is-reading')) el.classList.remove('is-reading');
  app.viewer.drawMarks();
  const session = reading;
  if (!session || session.selection) return;
  const { highlight, follow } = readAloud.settings;
  if (!session.summary) {
    const [part] = paragraphsNow(session)[0].parts;
    const page = session.doc === app.active && session.doc.page(part.key);
    if (scroll && follow && page) app.viewer.reveal(part.key, paragraphBox(page, part.block), { smooth: true });
    return;
  }
  if (session.summary !== summaryReading.shown() || els.summaryPanel.hidden) return;
  // The panel may have been drawn again since: its elements now, by their order.
  const all = speechBlocks(els.summaryText);
  const from = all.length - session.blocks.length;
  const { first, last } = session.pieces[session.index];
  const place = all.slice(from + first, from + last + 1).map((block) => block.el);
  if (highlight) for (const el of place) el.classList.add('is-reading');
  if (!scroll || !follow || !place.length) return;
  const pane = els.summaryBody.getBoundingClientRect();
  const top = place[0].getBoundingClientRect().top;
  if (top < pane.top || top > pane.bottom - 48) {
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    place[0].scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
  }
}

/** Can the text at a point of a page be read from? Its place, or null. */
export function readingPlace(page, point) {
  return pageTextNow(app.active, page) ? placeAt(app.active, page, point) : null;
}

// ---------------------------------------------------------------------------
// Read Aloud Settings (File > Read Aloud Settings, or the sliders icon). Each
// change is saved at once; the text fields when they lose the focus. A
// field's data-setting says where its value is kept: "provider", or
// "azure.region" for a field of one service.

const LET_SERVICE_DECIDE = 'Let the service decide';

// What the last check of each service found: provider -> { lists: { voices,
// models, defaultModel } }, for the choices.
const checked = new Map();

async function loadReadAloudSettings() {
  readAloud = (await api.readAloudSettings()) ?? readAloud;
}

const settingOf = (path) => path.split('.').reduce((value, name) => value?.[name], readAloud.settings);

const modelLabel = (id) => readAloud.models.find(([value]) => value === id)?.[1] ?? id;

// The e-Prosveta service's AIs. Once a check has found out, only those the key
// may use, with the default for it and which can't be reached now.
function serviceModels({ models, defaultModel = '' }) {
  const allowed = models ?? readAloud.models.map(([id, label]) => ({ id, label }));
  const fallback =
    defaultModel === 'none' ? "The service's default (no AI)" : defaultModel ? `The service's default (${modelLabel(defaultModel)})` : "The service's default";
  const options = [['', fallback], ...allowed.map((m) => [m.id, m.ready === false ? `${m.label} (not reachable now)` : m.label])];
  const chosen = settingOf('service.model');
  if (models && chosen && !models.some((m) => m.id === chosen)) options.push([chosen, `${modelLabel(chosen)} (not allowed for this key)`]);
  return options;
}

function choicesFor(path) {
  const { providers, languages, defaults } = readAloud;
  if (path === 'provider') return providers;
  const [section, field] = path.split('.');
  const lists = checked.get(section)?.lists ?? {};
  if (section === 'service') return field === 'model' ? serviceModels(lists) : [['', LET_SERVICE_DECIDE], ...languages[field]];
  const fallback = [['', defaults[section]?.[field] ?? 'Default']];
  return [...fallback, ...((field === 'model' ? lists.models : lists.voices) ?? [])];
}

// The lists of the chosen service's section (voices can run to a thousand,
// so the hidden sections' are left until they're shown).
function fillChoices() {
  for (const field of els.setFields) {
    if (field.tagName !== 'SELECT' || field.closest('section[data-provider]')?.hidden) continue;
    fillSelect(field, choicesFor(field.dataset.setting), settingOf(field.dataset.setting) ?? '');
  }
}

// Shows the saved values (also after a save, which may tidy them up).
function showSettingsValues() {
  fillSelect(els.setSpeed, [...els.readingSpeed.options].map((o) => [o.value, o.textContent]), String(readingSpeed));
  for (const section of els.setProviders) section.hidden = section.dataset.provider !== readAloud.settings.provider;
  for (const field of els.setFields) {
    const value = settingOf(field.dataset.setting);
    if (field.type === 'checkbox') field.checked = Boolean(value);
    else if (field.tagName !== 'SELECT') field.value = value ?? '';
  }
  fillChoices();
}

async function saveSettings(patch) {
  const next = await api.updateReadAloudSettings(patch);
  if (next) readAloud = next;
  showSettingsValues(); // a failed save puts the old values back
  if (reading) markReadingPlace();
  return Boolean(next);
}

const fieldValue = (field) => (field.type === 'checkbox' ? field.checked : field.value);

// A changed field is saved. When it changes how the service is reached (which
// one, its key or region), the service is checked again.
async function saveField(field) {
  const path = field.dataset.setting;
  const value = fieldValue(field);
  if ((typeof value === 'string' ? value.trim() : value) === settingOf(path)) return;
  const saved = await saveSettings(patchFor(path, value));
  if (saved && els.settings.open && /^(provider|\w+\.(key|region))$/.test(path)) checkService();
}

let checkRun = 0;

async function checkService() {
  const run = ++checkRun;
  els.setStatus.dataset.state = 'busy';
  els.setStatus.textContent = 'Checking…';
  const result = await api.checkReadingService();
  if (run !== checkRun || !result) return;
  if (result.lists) checked.set(result.provider, result);
  els.setStatus.dataset.state = result.good ? 'good' : 'bad';
  els.setStatus.textContent = result.text;
  fillChoices(); // not the text fields, which may be being typed in
}

export async function showReadSettings() {
  if (els.settings.open) return;
  await loadReadAloudSettings();
  showSettingsValues();
  els.setStatus.textContent = '';
  els.settings.showModal();
  checkService();
}

els.setSpeed.addEventListener('change', () => setReadingSpeed(Number(els.setSpeed.value)));
for (const field of els.setFields) field.addEventListener('change', () => saveField(field));
els.setCheck.addEventListener('click', checkService);
els.settings.addEventListener('close', () => {
  for (const field of els.setFields) if (field.tagName === 'INPUT' && field.type !== 'checkbox') saveField(field); // typed in, then Done or Enter
  checkRun += 1; // a check still running has nothing to show
  focusActive();
});

els.readingSpeed.addEventListener('change', () => setReadingSpeed(Number(els.readingSpeed.value)));
els.readButton.addEventListener('mousedown', (event) => event.preventDefault()); // a selection in the summary stays
els.readingPause.addEventListener('click', togglePause);
els.readingStop.addEventListener('click', stopReading);

setReadingSpeed(parseFloat(recall('readingSpeed') ?? '1'), { keep: false });
loadReadAloudSettings();
