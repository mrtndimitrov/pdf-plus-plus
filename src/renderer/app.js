// PDF++: tabs of PDF documents, the commands on them, and saving. Finding,
// reading aloud and summaries have modules of their own (find.js, reading.js,
// summary.js); ui.js holds what they share with this one.
// `api` is the bridge from preload.js; window.pdfAssemble (src/shared/
// assemble.js), PDFLib and fontkit are loaded before this module.
import { Doc, newId, pageFrame } from './doc.js';
import { loadPdf, preparePicture } from './render.js';
import { Viewer } from './viewer.js';
import { Thumbs } from './thumbs.js';
import { app, area, byId, dialogOpen, recall, remember } from './ui.js';
import { ownLines, ownLinesNow, pageText, pageTextNow, placeLetters } from './text.js';
import { clearSelection, hasSelection, onSelection, placeAt, pressOnPage, selectAllText, selectionMarks, selectionText } from './selection.js';
import { closeFind, findAgain, findFollows, findMarks, findOpen, openFind } from './find.js';
import { isReading, reading, readingMarks, readingPlace, readSummary, showReadSettings, startReading, stopReading, summaryFrom, summarySelectionBlocks, togglePause, updateReadTitle } from './reading.js';
import { editSummaryInstructions, labelPanel, panelFollows, queueSummaryFresh, showSummarySettings, summarize, summaryMoves, summaryReady, summarySource, toggleSummary, updateSummarizeTitle, updateSummaryReadTitle } from './summary.js';
import { printDoc } from './print.js';
import { layOut } from './layout.js';

/* global api, PDFLib, fontkit */
const A = window.pdfAssemble;
const TextEdit = window.pdfTextEdit;

const els = {
  toolbar: document.querySelector('.toolbar'),
  tabs: document.getElementById('tabs'),
  tabsLeft: document.getElementById('tabs-left'),
  tabsRight: document.getElementById('tabs-right'),
  tabTemplate: document.getElementById('tab-template'),
  toolstrip: document.querySelector('.toolstrip'),
  tools: [...document.querySelectorAll('.tool[data-tool]')],
  options: document.getElementById('tool-options'),
  optFont: document.getElementById('opt-font'),
  optSize: document.getElementById('opt-size'),
  optBold: document.getElementById('opt-bold'),
  optItalic: document.getElementById('opt-italic'),
  optWidth: document.getElementById('opt-width'),
  optColors: document.getElementById('opt-colors'),
  workspace: document.getElementById('workspace'),
  thumbs: document.getElementById('thumbs'),
  viewer: document.getElementById('viewer'),
  pages: document.getElementById('pages'),
  welcome: document.getElementById('welcome'),
  emptyDoc: document.getElementById('empty-doc'),
  thumbsButton: document.getElementById('btn-thumbs'),
  zoomOut: document.getElementById('zoom-out'),
  zoomLevel: document.getElementById('zoom-level'),
  zoomIn: document.getElementById('zoom-in'),
  zoomFit: document.getElementById('zoom-fit'),
  themeButton: document.getElementById('btn-theme'),
  statusPath: document.getElementById('status-path'),
  statusMessage: document.getElementById('status-message'),
  statusPage: document.getElementById('status-page'),
};

const docs = [];
let active = null;
Object.assign(app, { docs, run, showStatus, refresh, lineInfo, newPdf });

// ---------------------------------------------------------------------------
// The look of new text, highlights, covers and drawings (remembered)

const PALETTES = {
  text: ['#1c2230', '#1a4fd6', '#c62828', '#2e7d32', '#ffffff'],
  pen: ['#1c2230', '#1a4fd6', '#c62828', '#2e7d32'],
  highlight: ['#ffd60a', '#7bd88f', '#ff8fb1', '#74c0fc'],
  cover: ['#ffffff', '#000000'],
};
const COLOR_NAMES = {
  '#1c2230': 'Black',
  '#1a4fd6': 'Blue',
  '#c62828': 'Red',
  '#2e7d32': 'Green',
  '#ffffff': 'White',
  '#000000': 'Black',
  '#ffd60a': 'Yellow',
  '#7bd88f': 'Green',
  '#ff8fb1': 'Pink',
  '#74c0fc': 'Blue',
};

const style = {
  font: 'sans',
  size: 14,
  bold: false,
  italic: false,
  width: 2,
  colors: { text: PALETTES.text[0], pen: PALETTES.pen[1], highlight: PALETTES.highlight[0], cover: PALETTES.cover[0] },
};
try {
  const saved = JSON.parse(localStorage.getItem('style') ?? 'null');
  if (saved) Object.assign(style, saved, { colors: { ...style.colors, ...saved.colors } });
} catch {
  /* defaults */
}
const keepStyle = () => {
  try {
    localStorage.setItem('style', JSON.stringify(style));
  } catch {
    /* not kept */
  }
};

// ---------------------------------------------------------------------------
// The views

const viewer = new Viewer(els.viewer, els.pages, {
  changed(keys) {
    thumbs.sync(keys);
    updateDirty(active);
    showPageStatus();
    pagesChanged();
  },
  pageClicked(key) {
    selectPages([key], key);
  },
  current(key) {
    if (!active) return;
    active.current = key;
    thumbs.marks();
    thumbs.reveal(key);
    showPageStatus();
  },
  itemSelected() {
    showOptions();
  },
  style: () => style,
  editing(on) {
    showOptions();
    if (!on && /the old line|only be covered/.test(els.statusMessage.textContent)) showStatus('');
  },
  lineAt: (page, point) => lineAt(page, point),
  findLine: (page, point) => findLine(active, page, point),
  lineEditing(info) {
    showStatus(info.replace ? 'Change the words, then click elsewhere. When you save, they replace the old line in the PDF.' : `This line can only be covered (${WHY_COVER[info.reason] ?? 'it can\'t be taken out'}): the old words stay in the file under yours.`, { stay: true });
  },
  pressed(event, page, point, clicked) {
    pressOnPage(event, page, point, clicked);
  },
  overText: (page, point) => (placeAt(active, page, point)?.distance ?? Infinity) < 2,
  pageShown(page) {
    const doc = active;
    if (doc && !pageTextNow(doc, page)) pageText(doc, page).then(() => doc === active && viewer.drawMarks());
  },
  marks(page) {
    const doc = active;
    const marks = [...readingMarks(page), ...selectionMarks(page), ...findMarks(page)];
    if (marks.length) placeLetters(doc, page).then((placed) => placed && doc === active && viewer.drawMarks());
    return marks;
  },
  startZoom() {
    const saved = recall('zoom');
    return saved === 'fit' ? 'fit' : Number(saved) || null;
  },
});

app.viewer = viewer;

// What is selected, read or summarized may have changed with the pages.
function pagesChanged() {
  viewer.drawMarks();
  findFollows();
  queueSummaryFresh();
  updateTitles();
}

function updateTitles() {
  updateReadTitle();
  updateSummarizeTitle();
  updateSummaryReadTitle();
}
onSelection(updateTitles);
document.addEventListener('selectionchange', updateTitles); // in the summary

// ---------------------------------------------------------------------------
// The PDF's own text (Edit text): its lines, from pdf.js, and whether each
// can be taken out of the page, from reading the page's instructions.

const WHY_COVER = {
  missing: 'it is part of a picture or graphic',
  font: "PDF++ can't read its font closely enough",
  hidden: 'the page is a scan, its words are a picture',
  shared: 'it is drawn together with other text',
  protected: 'the PDF is protected against changes',
};

// The line at a point (points, as the page is seen), from lines already read.
function hitLine(lines, page, point) {
  const { W, H, turn } = pageFrame(page);
  const [px, py] = A.frameToPage(point.x, point.y, W, H, turn);
  const ux = page.view[0] + px;
  const uy = page.view[3] - py;
  return (
    lines.find((l) => ux >= l.x0 - 2 && ux <= l.x1 + 2 && uy >= l.baseline + Math.min(-0.15, l.descent) * l.size - 1 && uy <= l.baseline + Math.max(0.7, l.ascent) * l.size + 1) ?? null
  );
}

function lineAt(page, point) {
  const lines = active && ownLinesNow(active, page);
  return lines ? hitLine(lines, page, point) : null;
}

/** The line clicked, with how it looks and whether it can be replaced. */
async function findLine(doc, page, point) {
  if (!doc || page.kind !== 'pdf') {
    showStatus('Pictures and blank pages have no text of their own to edit. Add text with Add text.');
    return null;
  }
  const line = hitLine(await ownLines(doc, page), page, point);
  if (!line) {
    showStatus("Click on a line of the PDF's own text to change it.");
    return null;
  }
  return lineInfo(doc, page, line);
}

/** How a line of the PDF looks, and whether it can be taken out of the page. */
async function lineInfo(doc, page, line) {
  const source = doc.sources.get(page.source);
  source.lib ??= PDFLib.PDFDocument.load(source.bytes, { updateMetadata: false, throwOnInvalidObject: false }).catch(() => null);
  const pdf = await source.lib;
  let match = { ok: false, reason: 'protected', runs: [] };
  if (pdf && !pdf.isEncrypted) {
    source.reads ??= new Map();
    if (!source.reads.has(page.index)) {
      let read = null;
      try {
        read = TextEdit.readPage(PDFLib, pdf.getPage(page.index));
      } catch (err) {
        console.error('Could not read the page:', err);
      }
      source.reads.set(page.index, read);
    }
    match = TextEdit.matchLine(source.reads.get(page.index), line);
  }
  const run = match.runs[0];
  return { line, look: TextEdit.fontLook(run?.baseFont, line.generic), color: run?.fill ?? null, replace: match.ok, reason: match.reason };
}

const thumbs = new Thumbs(els.thumbs, {
  select(keys, current, { scroll }) {
    selectPages(keys, current);
    if (scroll) viewer.scrollToPage(current);
  },
  move(keys, index) {
    if (!active) return;
    const doc = active;
    const before = doc.pages.map((p) => p.key).join();
    doc.checkpoint();
    const entry = doc.lastCheckpoint;
    doc.move(keys, index);
    if (doc.pages.map((p) => p.key).join() === before) doc.dropCheckpoint(entry);
    refresh(doc);
  },
  dropFiles(files, index) {
    addDroppedFiles(files, index);
  },
  menu(x, y) {
    if (active) api.showPagesMenu(x, y, { count: active.targetKeys().length });
  },
  remove() {
    run('pages:delete');
  },
});

function selectPages(keys, current) {
  if (!active) return;
  active.selected = new Set(keys);
  active.current = current;
  thumbs.marks();
  showPageStatus();
}

/** After pages or items changed: the views, the dot on the tab, the status bar. */
function refresh(doc, changedKeys = null) {
  updateDirty(doc);
  if (doc !== active) return;
  viewer.sync();
  thumbs.sync(changedKeys);
  showEmpty();
  showPageStatus();
  showOptions();
  pagesChanged();
}

function showEmpty() {
  els.welcome.hidden = docs.length > 0;
  els.emptyDoc.hidden = !active || active.pages.length > 0;
  els.toolstrip.classList.toggle('is-off', !active);
  for (const name of ['print', 'read-aloud', 'summarize']) els.toolbar.querySelector(`[data-action="${name}"]`).disabled = !active?.pages.length;
  for (const button of els.toolstrip.querySelectorAll('[data-action]')) {
    const action = button.dataset.action;
    const needsPages = action.startsWith('pages:');
    button.disabled = !active || (needsPages && !active.pages.length) || (action === 'undo' && !active.history.length) || (action === 'redo' && !active.future.length);
  }
}

function showPageStatus() {
  if (!active || !active.pages.length) {
    els.statusPage.textContent = active ? 'No pages' : '';
    return;
  }
  const n = active.pageIndex(active.current) + 1;
  const picked = active.selected.size;
  els.statusPage.textContent = `Page ${Math.max(1, n)} of ${active.pages.length}${picked > 1 ? ` · ${picked} selected` : ''}`;
  showEmpty();
}

let statusTimer = null;
function showStatus(text, { stay = false } = {}) {
  els.statusMessage.textContent = text;
  clearTimeout(statusTimer);
  if (!stay) statusTimer = setTimeout(() => (els.statusMessage.textContent = ''), 6000);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Tool options: for the tool in hand, or for what is selected

function selectedItem() {
  return active && viewer.selectedItem ? active.findItem(viewer.selectedItem) : null;
}

// What the options are about: 'text', 'pen', 'highlight', 'cover' or nothing.
function optionsKind() {
  const found = selectedItem();
  if (found) {
    const { item } = found;
    if (item.type === 'rect') return item.blend === 'multiply' ? 'highlight' : 'cover';
    return item.type === 'text' || item.type === 'pen' ? item.type : null;
  }
  return ['text', 'pen', 'highlight', 'cover'].includes(viewer.tool) ? viewer.tool : null;
}

function showOptions() {
  const kind = optionsKind();
  const item = selectedItem()?.item;
  els.optFont.hidden = kind !== 'text';
  els.optSize.hidden = kind !== 'text';
  els.optBold.hidden = kind !== 'text';
  els.optItalic.hidden = kind !== 'text';
  els.optWidth.hidden = kind !== 'pen';
  els.optColors.hidden = !kind;
  if (!kind) return;
  const value = (key, fallback) => (item && item[key] !== undefined ? item[key] : fallback);
  els.optFont.value = value('font', style.font);
  els.optSize.value = String(value('size', style.size));
  if (!els.optSize.value) {
    // A size not in the list: show it anyway.
    const size = value('size', style.size);
    els.optSize.append(new Option(String(size), String(size)));
    els.optSize.value = String(size);
  }
  els.optBold.setAttribute('aria-pressed', String(Boolean(value('bold', style.bold))));
  els.optItalic.setAttribute('aria-pressed', String(Boolean(value('italic', style.italic))));
  els.optWidth.value = String(value('width', style.width));
  const color = item ? (item.type === 'rect' ? item.fill : item.color) : style.colors[kind];
  els.optColors.replaceChildren(
    ...PALETTES[kind].map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(c === color));
      b.title = COLOR_NAMES[c] ?? c;
      b.setAttribute('aria-label', b.title);
      b.style.setProperty('--swatch', c);
      b.dataset.color = c;
      b.addEventListener('mousedown', (e) => e.preventDefault()); // typing keeps the caret
      return b;
    }),
  );
}

// A change in the options: for new items from now on, and for the selected one.
function setOption(patch) {
  const kind = optionsKind();
  if (!kind) return;
  if (patch.color) style.colors[kind] = patch.color;
  for (const key of ['font', 'size', 'bold', 'italic', 'width']) if (key in patch) style[key] = patch[key];
  keepStyle();
  const found = selectedItem();
  if (found) {
    const { page, item } = found;
    // While a new text box is being typed, it is one undo step with its text.
    if (!(viewer.editing?.isNew && viewer.editing.id === item.id)) active.checkpoint();
    if (patch.color) {
      if (item.type === 'rect') item.fill = patch.color;
      else item.color = patch.color;
    }
    for (const key of ['font', 'size', 'bold', 'italic', 'width']) if (key in patch && (key in item || (key === 'italic' && item.type === 'text'))) item[key] = patch[key];
    viewer.refreshPage(page.key);
    thumbs.sync([page.key]);
    updateDirty(active);
    pagesChanged();
  }
  showOptions();
}

els.optFont.addEventListener('change', () => setOption({ font: els.optFont.value }));
els.optSize.addEventListener('change', () => setOption({ size: Number(els.optSize.value) }));
els.optWidth.addEventListener('change', () => setOption({ width: Number(els.optWidth.value) }));
els.optBold.addEventListener('mousedown', (e) => e.preventDefault());
els.optBold.addEventListener('click', () => setOption({ bold: els.optBold.getAttribute('aria-pressed') !== 'true' }));
els.optItalic.addEventListener('mousedown', (e) => e.preventDefault());
els.optItalic.addEventListener('click', () => setOption({ italic: els.optItalic.getAttribute('aria-pressed') !== 'true' }));
els.optColors.addEventListener('click', (e) => {
  const color = e.target.closest('.swatch')?.dataset.color;
  if (color) setOption({ color });
});

function setTool(tool) {
  if (!active && tool !== 'select') return;
  if (tool === 'picture') {
    run('insert:picture');
    return;
  }
  viewer.setTool(tool);
  for (const b of els.tools) b.setAttribute('aria-checked', String(b.dataset.tool === tool));
  if (tool === 'edit' && active) {
    for (const page of active.pages) if (page.kind === 'pdf' && Math.abs(active.pageIndex(page.key) - active.pageIndex(active.current)) <= 2) ownLinesNow(active, page);
    showStatus("Click on a line of the PDF's own text to change it.");
  }
  showOptions();
}

for (const b of els.tools) {
  b.addEventListener('click', () => setTool(b.dataset.tool));
}

// ---------------------------------------------------------------------------
// Tabs

function addTab(doc) {
  const tab = els.tabTemplate.content.firstElementChild.cloneNode(true);
  tab.id = `tab-${doc.id}`;
  doc.tab = tab;
  els.tabs.append(tab);
  docs.push(doc);
  nameTab(doc);
}

function nameTab(doc) {
  doc.tab.querySelector('.tab-name').textContent = doc.name;
  doc.tab.title = doc.filePath ?? `${doc.name} (not saved yet)`;
  const close = doc.tab.querySelector('.tab-close');
  close.title = 'Close (Ctrl+W)';
  close.setAttribute('aria-label', `Close ${doc.name}`);
  labelDuplicateNames();
}

// Two open files with the same name: each tab also shows its folder.
function labelDuplicateNames() {
  const counts = new Map();
  for (const { name } of docs) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  for (const doc of docs) {
    const shared = doc.filePath && counts.get(doc.name.toLowerCase()) > 1;
    doc.tab.querySelector('.tab-dir').textContent = shared ? doc.filePath.split(/[\\/]/).at(-2) ?? '' : '';
  }
}

// The main process keeps the open files for next time, in the tabs' order.
const reportTabOrder = () => api.setTabOrder(docs.map((doc) => doc.id));

function updateDirty(doc) {
  if (!doc) return;
  const dirty = doc.dirty;
  if (doc.tab.classList.contains('is-dirty') !== dirty) {
    doc.tab.classList.toggle('is-dirty', dirty);
    api.setDirty(doc.id, dirty);
  }
  if (doc === active) showEmpty();
}

function activate(doc) {
  if (active === doc) return;
  viewer.commitEditing();
  if (active) {
    active.tab.setAttribute('aria-selected', 'false');
    active.tab.tabIndex = -1;
  }
  active = doc;
  app.active = doc;
  if (doc) {
    doc.tab.setAttribute('aria-selected', 'true');
    doc.tab.tabIndex = 0;
    doc.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    api.activateDocument(doc.id);
  }
  viewer.show(doc);
  thumbs.show(doc);
  showPath();
  setTool('select');
  showZoom();
  showEmpty();
  showPageStatus();
  showOptions();
  if (!doc) closeFind();
  findFollows();
  panelFollows(doc); // the summary panel, if open, shows this one's
  updateTitles();
}

function showPath() {
  let text = '';
  if (active) text = active.filePath ?? 'Not saved yet';
  if (active?.missing) text += ' (no longer on disk)';
  els.statusPath.textContent = text;
  els.statusPath.title = text;
}

function removeDoc(doc) {
  const index = docs.indexOf(doc);
  if (index === -1) return;
  if (reading?.doc === doc) stopReading();
  docs.splice(index, 1);
  doc.tab.remove();
  api.closeDocument(doc.id);
  reportTabOrder();
  labelDuplicateNames();
  if (active === doc) activate(docs[Math.min(index, docs.length - 1)] ?? null);
  doc.destroy();
  showEmpty();
}

els.tabs.addEventListener('click', (e) => {
  const doc = docs.find((d) => d.tab.contains(e.target));
  if (!doc) return;
  if (e.target.closest('.tab-close')) closeDocs([doc]);
  else activate(doc);
});
els.tabs.addEventListener('mousedown', (e) => {
  if (e.target.closest('.tab-close') || e.button === 1) e.preventDefault();
});
els.tabs.addEventListener('auxclick', (e) => {
  const doc = e.button === 1 && docs.find((d) => d.tab.contains(e.target));
  if (doc) closeDocs([doc]);
});
els.tabs.addEventListener('dblclick', (e) => {
  if (e.target === els.tabs) run('new');
});
els.tabs.addEventListener(
  'wheel',
  (e) => {
    if (!e.deltaY || els.tabs.scrollWidth <= els.tabs.clientWidth) return;
    e.preventDefault();
    els.tabs.scrollLeft += e.deltaY;
  },
  { passive: false },
);

function cycleTab(step) {
  if (docs.length < 2) return;
  const i = docs.indexOf(active);
  activate(docs[(i + step + docs.length) % docs.length]);
}

// Arrows either side of the tab strip when the tabs don't all fit.
function showTabArrows() {
  const strip = els.tabs;
  const shown = els.toolbar.classList.contains('tabs-overflow');
  const room = strip.clientWidth + (shown ? els.tabsLeft.offsetWidth + els.tabsRight.offsetWidth : 0);
  els.toolbar.classList.toggle('tabs-overflow', strip.scrollWidth > room + 1);
  els.tabsLeft.disabled = strip.scrollLeft <= 1;
  els.tabsRight.disabled = strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1;
}
let tabArrowsQueued = false;
const queueTabArrows = () => {
  if (tabArrowsQueued) return;
  tabArrowsQueued = true;
  requestAnimationFrame(() => {
    tabArrowsQueued = false;
    showTabArrows();
  });
};
for (const [button, direction] of [
  [els.tabsLeft, -1],
  [els.tabsRight, 1],
]) {
  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('click', () => {
    const tabs = [...els.tabs.children];
    const strip = els.tabs.getBoundingClientRect();
    const next =
      direction > 0 ? tabs.find((t) => t.getBoundingClientRect().right > strip.right + 1) : tabs.findLast((t) => t.getBoundingClientRect().left < strip.left - 1);
    next?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  });
}
els.tabs.addEventListener('scroll', showTabArrows, { passive: true });
new MutationObserver(queueTabArrows).observe(els.tabs, { childList: true, subtree: true, characterData: true });
new ResizeObserver(queueTabArrows).observe(els.tabs);

// ---------------------------------------------------------------------------
// Opening and adding

async function addSource(doc, bytes, name) {
  const loaded = await loadPdf(bytes, name);
  const id = newId('s');
  doc.sources.set(id, { name, bytes, pdf: loaded.pdf, task: loaded.task, pages: loaded.pages });
  return id;
}

async function addPicture(doc, file) {
  const picture = await preparePicture(file.bytes, file.name);
  const id = newId('m');
  doc.images.set(id, picture);
  return id;
}

async function report(failures, one, many) {
  if (!failures.length) return;
  await api.message({
    type: 'error',
    message: failures.length === 1 ? one : `${failures.length} ${many}`,
    detail: failures.map((err) => err?.message ?? String(err)).join('\n'),
  });
}

// Tabs for files the main process has read. first: the session's files at the
// start: the tab activeId in front, and no error box for those that fail (they
// go to Recently Closed). Returns the names of those.
async function openInfos(infos, { first = false, activeId = null } = {}) {
  const failures = [];
  const failed = [];
  let last = null;
  for (const info of infos ?? []) {
    if (info.alreadyOpen) {
      last = docs.find((d) => d.id === info.id) ?? last;
      continue;
    }
    const doc = new Doc(info);
    try {
      showStatus(`Opening ${info.name}…`, { stay: true });
      const id = await addSource(doc, info.bytes, info.name);
      doc.primary = id;
      doc.pages = doc.pdfPages(id, doc.sources.get(id).pages);
      doc.current = doc.pages[0]?.key ?? null;
    } catch (err) {
      api.closeDocument(info.id, !first);
      doc.destroy();
      failures.push(err);
      failed.push(info.name);
      continue;
    }
    addTab(doc);
    last = doc;
  }
  showStatus('');
  reportTabOrder();
  if (last) activate((first && docs.find((d) => d.id === activeId)) || last);
  if (first) return failed;
  await report(failures, 'The file could not be opened.', 'files could not be opened.');
  return failed;
}

async function newDocument() {
  const info = await api.newDocument();
  if (!info) return null;
  const doc = new Doc(info);
  addTab(doc);
  reportTabOrder();
  activate(doc);
  return doc;
}

/** A new tab with a summary (Markdown) laid out on its pages. */
async function newPdf(markdown) {
  await Promise.all(['400', '700'].map((weight) => document.fonts.load(`${weight} 20px "pdfpp Sans"`)));
  const pages = layOut(markdown);
  const doc = await newDocument();
  if (!doc) return;
  doc.checkpoint();
  doc.insertPages(0, pages);
  doc.selected.clear();
  refresh(doc);
}

// Pages from PDF files, inserted at `index` as one undo step.
async function insertPdfFiles(doc, files, index = doc.insertIndex()) {
  const added = [];
  const failures = [];
  for (const file of files) {
    try {
      const id = await addSource(doc, file.bytes, file.name);
      added.push(...doc.pdfPages(id, doc.sources.get(id).pages));
    } catch (err) {
      failures.push(err);
    }
  }
  if (added.length) {
    doc.checkpoint();
    doc.insertPages(Math.min(index, doc.pages.length), added);
    refresh(doc);
    if (doc === active) viewer.scrollToPage(added[0].key);
    showStatus(`Added ${plural(added.length, 'page')} from ${files.length === 1 ? files[0].name : plural(files.length, 'file')}.`);
  }
  await report(failures, 'The PDF could not be added.', 'PDFs could not be added.');
  return added.length;
}

// Pictures, each a page of its own.
async function insertPicturePages(doc, files, index = doc.insertIndex()) {
  const added = [];
  const failures = [];
  for (const file of files) {
    try {
      added.push(doc.picturePage(await addPicture(doc, file)));
    } catch (err) {
      failures.push(err);
    }
  }
  if (added.length) {
    doc.checkpoint();
    doc.insertPages(Math.min(index, doc.pages.length), added);
    refresh(doc);
    if (doc === active) viewer.scrollToPage(added[0].key);
    showStatus(`Added ${plural(added.length, 'picture')} as ${plural(added.length, 'page')}.`);
  }
  await report(failures, 'The picture could not be added.', 'pictures could not be added.');
}

// Pictures placed on a page (at a point, or in its middle).
async function placePictures(doc, files, pageKey, point = null) {
  const page = doc.page(pageKey);
  if (!page) return;
  const failures = [];
  const ids = [];
  for (const file of files) {
    try {
      ids.push(await addPicture(doc, file));
    } catch (err) {
      failures.push(err);
    }
  }
  if (ids.length && doc === active) {
    doc.checkpoint();
    ids.forEach((id, i) => {
      const at = point ? { x: point.x + i * 16, y: point.y + i * 16 } : null;
      viewer.placePicture(page, id, at);
    });
    setTool('select');
    refresh(doc, [page.key]);
  }
  await report(failures, 'The picture could not be added.', 'pictures could not be added.');
}

const isPdfName = (name) => /\.pdf$/i.test(name);
const isPictureName = (name) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);

// Files dropped onto the thumbnails: pages at that place.
async function addDroppedFiles(files, index) {
  if (!active) return;
  const doc = active;
  const paths = files.map((f) => api.pathForFile(f)).filter(Boolean);
  const pdfs = paths.filter(isPdfName);
  const pictures = paths.filter(isPictureName);
  const added = pdfs.length ? await insertPdfFiles(doc, await api.readPaths(pdfs, 'pdf'), index) : 0;
  if (pictures.length) await insertPicturePages(doc, await api.readPaths(pictures, 'image'), index + added);
}

// ---------------------------------------------------------------------------
// Saving

const fontCache = new Map();
const SANS = {
  sans: '../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf',
  'sans-bold': '../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf',
  'sans-italic': '../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Italic.ttf',
  'sans-bold-italic': '../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-BoldItalic.ttf',
};

async function fontBytes(key) {
  if (!fontCache.has(key)) {
    let bytes;
    if (SANS[key]) bytes = new Uint8Array(await (await fetch(new URL(SANS[key], import.meta.url))).arrayBuffer());
    else {
      const [family, ...style] = key.split('-');
      bytes = await api.systemFont(family, style.includes('bold'), style.includes('italic'));
      if (!bytes) throw new A.SaveError(`The ${family} font could not be found.`);
    }
    fontCache.set(key, bytes);
  }
  return fontCache.get(key);
}

/** The PDF of the document, or of some of its pages. */
async function buildPdf(doc, pages = doc.pages) {
  const job = { primary: doc.primary, sources: {}, images: {}, fonts: {}, pages: [] };
  const useSource = (id) => {
    const source = doc.sources.get(id);
    job.sources[id] = { bytes: source.bytes, name: source.name };
  };
  const useImage = (id) => {
    const image = doc.images.get(id);
    job.images[id] = { bytes: image.bytes, type: image.type };
  };
  if (doc.primary) useSource(doc.primary);
  for (const page of pages) {
    if (page.kind === 'pdf') useSource(page.source);
    if (page.kind === 'image') useImage(page.image);
    for (const item of page.items) {
      if (item.type === 'image') useImage(item.image);
      if (item.type === 'text') {
        const key = A.fontKey(item);
        job.fonts[key] ??= await fontBytes(key);
      }
    }
    job.pages.push({
      kind: page.kind,
      source: page.source,
      index: page.index,
      image: page.image,
      view: page.view,
      rotation: A.normTurn(page.baseRotate + page.rotate),
      items: page.items,
    });
  }
  return A.assemble(PDFLib, fontkit, job);
}

let saving = false;

/** Saves the document (asks where if new, or if `as`). True when saved. */
async function saveDoc(doc, { as = false } = {}) {
  if (saving || !doc) return false;
  viewer.commitEditing();
  if (!doc.pages.length) {
    await api.message({ type: 'info', message: 'There is nothing to save yet.', detail: 'Add a PDF, a picture or a blank page first.' });
    return false;
  }
  saving = true;
  document.body.classList.add('is-busy');
  showStatus('Saving…', { stay: true });
  try {
    const version = doc.version;
    const bytes = await buildPdf(doc);
    const info = as || !doc.filePath ? await api.saveAs(doc.id, bytes) : await api.save(doc.id, bytes);
    if (!info) {
      showStatus('');
      return false;
    }
    if (info.filePath !== doc.filePath) summaryMoves(doc, info.filePath);
    doc.filePath = info.filePath;
    doc.name = info.name;
    doc.savedVersion = version;
    doc.missing = false;
    nameTab(doc);
    labelPanel(); // its new name
    updateDirty(doc);
    api.setDirty(doc.id, doc.dirty); // the main process took it for saved, even if it was changed meanwhile
    showPath();
    showStatus(`Saved ${doc.name}.`);
    return true;
  } catch (err) {
    showStatus('');
    await api.message({ type: 'error', message: 'The PDF could not be saved.', detail: err?.message ?? String(err) });
    return false;
  } finally {
    saving = false;
    document.body.classList.remove('is-busy');
  }
}

// Pages to a PDF of their own; the document stays as it is.
async function extractPages(doc) {
  const keys = doc.targetKeys();
  if (!keys.length) return;
  viewer.commitEditing();
  const pages = doc.pages.filter((p) => keys.includes(p.key));
  const numbers = pages.map((p) => doc.pageIndex(p.key) + 1);
  const label = numbers.length === 1 ? `page ${numbers[0]}` : isRun(numbers) ? `pages ${numbers[0]}-${numbers.at(-1)}` : 'pages';
  try {
    const bytes = await buildPdf(doc, pages);
    const info = await api.saveCopy(doc.id, bytes, label);
    if (info) showStatus(`Saved ${plural(pages.length, 'page')} as ${info.name}.`);
  } catch (err) {
    await api.message({ type: 'error', message: 'The pages could not be saved.', detail: err?.message ?? String(err) });
  }
}

const isRun = (ns) => ns.every((n, i) => i === 0 || n === ns[i - 1] + 1);

/** True when it's fine to close the documents: one question covers every unsaved one. */
async function confirmClose(list) {
  viewer.commitEditing();
  const dirty = list.filter((d) => d.dirty);
  if (dirty.length) {
    if (dirty.length === 1) activate(dirty[0]); // show which one the question is about
    const answer = await api.confirmUnsaved(dirty.map((d) => d.id));
    if (answer === 'cancel') return false;
    if (answer === 'save') {
      for (const doc of dirty) {
        activate(doc);
        if (!(await saveDoc(doc))) return false;
      }
    }
  }
  return true;
}

// Closes tabs. If the one in front goes, keep (the tab the menu was opened on)
// comes to the front; the active one goes last, so no other is brought up on
// the way out.
async function closeDocs(list, keep = null) {
  if (!list.length || !(await confirmClose(list))) return;
  if (list.includes(active) && keep && !list.includes(keep)) activate(keep);
  for (const doc of [...list.filter((d) => d !== active), ...list.filter((d) => d === active)]) removeDoc(doc);
}

// ---------------------------------------------------------------------------
// Files changed or removed by other programs (the main process watches them)

// One question at a time; a file changed again while its question waits is
// asked about once, with what it is by then.
let asking = Promise.resolve();

api.onDiskChange((change) => {
  const doc = docs.find((d) => d.id === change?.id);
  if (!doc) return;
  const waiting = doc.diskChange;
  doc.diskChange = change;
  if (!waiting) asking = asking.then(() => fileChanged(doc)).catch((err) => console.error(err));
});

async function fileChanged(doc) {
  const change = doc.diskChange;
  doc.diskChange = null;
  if (!change || !docs.includes(doc)) return;
  viewer.commitEditing();
  activate(doc); // show which document the question is about
  const choice = await api.confirmReload(doc.id, change.digest);
  if (!docs.includes(doc) || (choice !== 'reload' && choice !== 'keep')) return; // a newer change or a save came first
  if (choice === 'keep') {
    doc.savedVersion = -1; // nothing here is what the file has
    updateDirty(doc);
    showStatus(`Kept your version of ${doc.name}. Saving it replaces the file on disk.`);
    return;
  }
  let id;
  try {
    id = await addSource(doc, change.bytes, doc.name);
  } catch (err) {
    doc.savedVersion = -1;
    updateDirty(doc);
    await report([err], 'The new version of the file could not be opened.');
    return;
  }
  const { dirty, scrollTop } = { dirty: doc.dirty, scrollTop: viewer.scroller.scrollTop };
  const at = doc.pageIndex(doc.current);
  if (reading?.doc === doc) stopReading();
  viewer.selectItem(null);
  doc.checkpoint(); // Undo goes back to the version before
  doc.primary = id;
  doc.pages = doc.pdfPages(id, doc.sources.get(id).pages);
  doc.selected.clear();
  doc.current = doc.pages[Math.min(Math.max(at, 0), doc.pages.length - 1)]?.key ?? null;
  doc.savedVersion = doc.version;
  refresh(doc);
  if (doc === active) viewer.scroller.scrollTop = scrollTop;
  showStatus(`Reloaded ${doc.name}.${dirty ? ' Undo (Ctrl+Z) brings your changes back.' : ''}`);
}

api.onDiskPresence((id, present) => {
  const doc = docs.find((d) => d.id === id);
  if (!doc) return;
  doc.missing = !present;
  updateDirty(doc);
  if (doc !== active) return;
  showPath();
  showStatus(present ? '' : `${doc.name} was deleted or moved by another program. Save it to keep it.`, { stay: true });
});

// ---------------------------------------------------------------------------
// Printing

let printing = false;
async function printActive() {
  const doc = active;
  if (printing || !doc?.pages.length) return;
  viewer.commitEditing();
  printing = true;
  document.body.classList.add('is-busy');
  try {
    await printDoc(doc, {
      build: () => buildPdf(doc),
      progress: (done, all) => showStatus(done ? `Preparing page ${done} of ${all}…` : '', { stay: true }),
    });
  } catch (err) {
    await api.message({ type: 'error', message: 'The PDF could not be printed.', detail: err?.message ?? String(err) });
  } finally {
    printing = false;
    showStatus('');
    document.body.classList.remove('is-busy');
  }
}

// ---------------------------------------------------------------------------
// The right-click menus (also the Menu key and Shift+F10): on the pages, a
// tab, the summary and text fields. The main process shows them and sends the
// commands back by name. (The thumbnails have their own, the Pages menu.)

// Where the menu was opened: { doc, page, point, readFrom, x, y }, { tab } or { summary, readFrom }.
let menuPlace = null;

// What the main process is sent: item ids in order ('-' between groups) and
// which of them are greyed out. An entry is an id, [id, enabled], or nothing.
function menuOf(entries) {
  const items = [];
  const disabled = [];
  for (const entry of entries) {
    if (!entry) continue;
    const [id, enabled = true] = Array.isArray(entry) ? entry : [entry];
    items.push(id);
    if (!enabled) disabled.push(id);
  }
  return { items, disabled };
}

const readingItems = (readFrom, selected) => [
  ['context:read-from-here', Boolean(readFrom)],
  selected && 'context:read-selection',
  reading && (reading.paused ? 'reading:resume' : 'reading:pause'),
  reading && 'reading:stop',
  'read-settings',
];

function pageMenu(event) {
  area.last = 'pages';
  const at = viewer.pageAt(event.clientX, event.clientY);
  const page = at && active.page(at.key);
  const itemId = event.target.closest('.item')?.dataset.id;
  const item = page?.items.find((i) => i.id === itemId);
  if (item) viewer.selectItem(item.id);
  const readFrom = page ? readingPlace(page, at.point) : null;
  menuPlace = { doc: active, page: page?.key, item: item?.id, point: at?.point, readFrom, x: event.clientX, y: event.clientY };
  const selected = hasSelection();
  return menuOf([
    item?.type === 'text' && 'item:edit',
    item && 'item:delete',
    !item && ['context:edit-line', Boolean(page && lineAt(page, at.point))],
    '-',
    ...readingItems(readFrom, selected),
    '-',
    [selected ? 'context:summarize-selection' : 'context:summarize-document', active.pages.length > 0],
    '-',
    ['context:copy', selected],
    ['context:select-text', active.pages.length > 0],
  ]);
}

function summaryMenu(event) {
  area.last = 'summary';
  const caret = document.caretPositionFromPoint(event.clientX, event.clientY);
  const readFrom = summaryReady() && caret ? summaryFrom({ node: caret.offsetNode, offset: caret.offset }) : null;
  const selected = Boolean(summarySelectionBlocks());
  menuPlace = { summary: true, readFrom };
  return menuOf([...readingItems(readFrom, summaryReady() && selected), '-', ['copy', selected], ['context:select-summary', summaryReady()]]);
}

// On a tab: what wouldn't close anything is greyed out.
function tabMenu(doc) {
  const index = docs.indexOf(doc);
  menuPlace = { tab: doc };
  return menuOf([
    'tab:close',
    ['tab:close-others', docs.length > 1],
    ['tab:close-left', index > 0],
    ['tab:close-right', index < docs.length - 1],
    '-',
    ['tab:close-saved', docs.some((d) => !d.dirty)],
    'tab:close-all',
  ]);
}

const menuTab = () => (docs.includes(menuPlace?.tab) ? menuPlace.tab : null);

function closeAround(which) {
  const doc = menuTab();
  if (!doc) return undefined;
  const index = docs.indexOf(doc);
  return closeDocs({ others: docs.filter((d) => d !== doc), left: docs.slice(0, index), right: docs.slice(index + 1) }[which], doc);
}

// A text field, or a text being typed on a page. A key isn't copied out of its field.
function fieldMenu(field) {
  const selected = field.isContentEditable ? !window.getSelection().isCollapsed : field.selectionStart !== field.selectionEnd && field.type !== 'password';
  return menuOf(['undo', 'redo', '-', ['cut', selected], ['copy', selected], 'paste', 'select-all']);
}

document.addEventListener('contextmenu', (event) => {
  const { target } = event;
  if (els.thumbs.contains(target)) return;
  event.preventDefault();
  menuPlace = null;
  const tab = docs.find((d) => d.tab.contains(target));
  let menu = null;
  if (target.isContentEditable || (target.matches?.('input, textarea') && typeof target.selectionStart === 'number')) menu = fieldMenu(target);
  else if (tab) menu = tabMenu(tab);
  else if (active && els.viewer.contains(target)) menu = pageMenu(event);
  else if (byId('summary-body').contains(target)) menu = summaryMenu(event);
  if (menu) api.showContextMenu(Math.round(event.clientX), Math.round(event.clientY), menu);
});

// The place of a page's menu, if its document is still in front.
const menuPage = () => (menuPlace?.doc && menuPlace.doc === active ? active.page(menuPlace.page) : null);

function readFromHere() {
  if (menuPlace?.summary) {
    if (menuPlace.readFrom && summaryReady()) readSummary(menuPlace.readFrom);
  } else if (menuPage() && menuPlace.readFrom) startReading({ from: menuPlace.readFrom });
}

async function copySelection() {
  const text = selectionText();
  if (text) await navigator.clipboard.writeText(text);
}

// Ctrl+C and Edit > Copy: the text selected on the pages, when nothing else is
// (beforecopy says there is something to copy).
for (const name of ['beforecopy', 'copy']) {
  document.addEventListener(name, (event) => {
    if (isTyping(event.target) || !window.getSelection().isCollapsed) return;
    const text = selectionText();
    if (!text) return;
    event.preventDefault();
    if (name === 'copy') event.clipboardData.setData('text/plain', text);
  });
}

// ---------------------------------------------------------------------------
// Commands (menu, toolbar, keys)

function changePages(doc, fn) {
  if (!doc?.pages.length) return;
  viewer.commitEditing();
  doc.checkpoint();
  fn();
  refresh(doc);
}

const commands = {
  new: () => newDocument(),
  open: async () => openInfos(await api.openDialog()),
  save: () => saveDoc(active),
  'save-as': () => saveDoc(active, { as: true }),
  'close-tab': () => active && closeDocs([active]),
  'close-all': () => closeDocs([...docs]),
  'tab:close': () => menuTab() && closeDocs([menuTab()]),
  'tab:close-others': () => closeAround('others'),
  'tab:close-left': () => closeAround('left'),
  'tab:close-right': () => closeAround('right'),
  'tab:close-saved': () => closeDocs(docs.filter((d) => !d.dirty), menuTab()),
  'tab:close-all': () => closeDocs([...docs]),
  'tab:next': () => cycleTab(1),
  'tab:previous': () => cycleTab(-1),

  print: () => printActive(),
  find: () => openFind(),
  replace: () => openFind({ replace: true }),
  'find:next': () => findAgain(1),
  'find:previous': () => findAgain(-1),

  'read-aloud': () => (isReading() ? stopReading() : startReading()),
  'read-settings': () => showReadSettings(),
  'reading:pause': () => reading && !reading.paused && togglePause(),
  'reading:resume': () => reading?.paused && togglePause(),
  'reading:stop': () => stopReading(),
  'context:read-from-here': () => readFromHere(),
  'context:read-selection': () => (menuPlace?.summary ? readSummary() : startReading()),

  summarize: () => toggleSummary(),
  'summary-instructions': () => editSummaryInstructions(),
  'summary-settings': () => showSummarySettings(),
  'context:summarize-document': async () => summarize(await summarySource({ whole: true })),
  'context:summarize-selection': async () => summarize(await summarySource()),

  'context:copy': () => copySelection(),
  'context:select-text': () => selectAllText(),
  'context:select-summary': () => window.getSelection().selectAllChildren(byId('summary-text')),
  'context:edit-line': () => {
    const page = menuPage();
    if (page) viewer.editPdfLineAt(page, menuPlace.point, { x: menuPlace.x, y: menuPlace.y });
  },
  'item:edit': () => {
    const found = menuPage() && active.findItem(menuPlace.item);
    if (found) viewer.editText(found.page, found.item);
  },
  'item:delete': () => viewer.deleteSelectedItem(),

  undo: () => {
    if (viewer.isEditing) return document.execCommand('undo');
    if (active?.undo()) {
      viewer.selectItem(null);
      refresh(active);
    }
  },
  redo: () => {
    if (viewer.isEditing) return document.execCommand('redo');
    if (active?.redo()) {
      viewer.selectItem(null);
      refresh(active);
    }
  },
  // The Delete key and Edit > Delete: the selected item; pages only from the
  // thumbnails (the trash button and Pages > Delete are for pages).
  delete: () => {
    if (!active || viewer.isEditing) return;
    if (viewer.deleteSelectedItem()) return;
    if (document.activeElement === els.thumbs) commands['pages:delete']();
  },

  'tool:select': () => setTool('select'),
  'tool:text': () => setTool('text'),
  'tool:edit': () => setTool('edit'),
  'tool:highlight': () => setTool('highlight'),
  'tool:cover': () => setTool('cover'),
  'tool:pen': () => setTool('pen'),

  'insert:picture': async () => {
    if (!active?.pages.length) return;
    const doc = active;
    const files = await api.pickFiles('image');
    if (files?.length) await placePictures(doc, files, doc.current ?? doc.pages[0].key);
  },
  'insert:pdf': async () => {
    if (!active) return;
    const doc = active;
    const index = doc.insertIndex();
    const files = await api.pickFiles('pdf');
    if (files?.length) await insertPdfFiles(doc, files, index);
  },
  'insert:pictures': async () => {
    if (!active) return;
    const doc = active;
    const index = doc.insertIndex();
    const files = await api.pickFiles('image');
    if (files?.length) await insertPicturePages(doc, files, index);
  },
  'insert:blank': () => {
    if (!active) return;
    viewer.commitEditing();
    const doc = active;
    const page = doc.blankPage();
    doc.checkpoint();
    doc.insertPages(doc.insertIndex(), [page]);
    refresh(doc);
    viewer.scrollToPage(page.key);
  },

  'pages:select-all': () => active && selectPages(active.pages.map((p) => p.key), active.current),
  'pages:rotate-left': () => changePages(active, () => active.rotate(active.targetKeys(), -90)),
  'pages:rotate-right': () => changePages(active, () => active.rotate(active.targetKeys(), 90)),
  'pages:duplicate': () => changePages(active, () => active.duplicate(active.targetKeys())),
  'pages:delete': () => {
    const doc = active;
    const keys = doc?.targetKeys() ?? [];
    if (!keys.length) return;
    changePages(doc, () => doc.remove(keys));
    showStatus(`Deleted ${plural(keys.length, 'page')}. Undo (Ctrl+Z) brings ${keys.length === 1 ? 'it' : 'them'} back.`);
  },
  'pages:move-up': () => movePages(-1),
  'pages:move-down': () => movePages(1),
  'pages:extract': () => active && extractPages(active),

  'view:thumbs': () => showThumbs(els.workspace.classList.contains('no-thumbs')),
  'zoom:in': () => zoomed(() => viewer.zoomStep(1)),
  'zoom:out': () => zoomed(() => viewer.zoomStep(-1)),
  'zoom:reset': () => zoomed(() => viewer.setZoom(1)),
  'zoom:fit': () => zoomed(() => viewer.fitWidth(), 'fit'),
};

// A new zoom, also for the documents opened from now on.
function zoomed(change, kept = null) {
  if (!active) return;
  change();
  remember('zoom', kept ?? active.zoom);
  showZoom();
}

function movePages(step) {
  const doc = active;
  const keys = doc?.targetKeys() ?? [];
  if (!keys.length) return;
  const indexes = keys.map((k) => doc.pageIndex(k));
  const target = step < 0 ? Math.min(...indexes) - 1 : Math.max(...indexes) + 2;
  if (target < 0 || target > doc.pages.length) return;
  changePages(doc, () => {
    doc.move(keys, target);
    doc.selected = new Set(keys);
  });
  viewer.scrollToPage(keys[0]);
}

function run(name) {
  const command = commands[name];
  if (!command) return;
  Promise.resolve(command()).catch((err) => {
    console.error(err);
    api.message({ type: 'error', message: 'Something went wrong.', detail: err?.message ?? String(err) });
  });
}

api.onMenu((name) => run(name));

document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (button && !button.disabled) run(button.dataset.action);
});

// Toolbar buttons don't take the caret out of text being typed.
for (const button of document.querySelectorAll('.toolstrip .icon-button, .toolstrip .tool')) {
  button.addEventListener('mousedown', (e) => e.preventDefault());
}

// ---------------------------------------------------------------------------
// Keys

// The letter a shortcut is on: the key's own, or by its place on the keyboard
// when the layout types another script (Cyrillic, Greek…).
function shortcutLetter(event) {
  const key = event.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  return /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : key;
}

const isTyping = (target) => target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName);

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || dialogOpen()) return;
  const typing = isTyping(e.target);
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key;

  if (ctrl && !e.altKey) {
    let step = 0;
    if (key === 'Tab') step = e.shiftKey ? -1 : 1;
    else if (key === 'PageDown') step = 1;
    else if (key === 'PageUp') step = -1;
    if (step) {
      e.preventDefault();
      cycleTab(step);
      return;
    }
    const zoom = { '+': 'zoom:in', '=': 'zoom:in', '-': 'zoom:out', _: 'zoom:out', 0: 'zoom:reset', 9: 'zoom:fit' }[key];
    if (zoom) {
      e.preventDefault();
      run(zoom);
      return;
    }
    const lower = shortcutLetter(e);
    if ((lower === 'f' || lower === 'h') && !e.shiftKey) {
      e.preventDefault();
      run(lower === 'f' ? 'find' : 'replace');
      return;
    }
    if (typing) return; // the text's own undo, select all, ...
    if (lower === 'a' && byId('summary-panel').contains(e.target)) {
      e.preventDefault();
      if (summaryReady()) run('context:select-summary');
      return;
    }
    const command = { z: e.shiftKey ? 'redo' : 'undo', y: 'redo', a: 'pages:select-all', l: 'pages:rotate-left', r: 'pages:rotate-right' }[lower];
    if (command) {
      e.preventDefault();
      run(command);
    }
    return;
  }
  if (e.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
    e.preventDefault();
    run(key === 'ArrowUp' ? 'pages:move-up' : 'pages:move-down');
    return;
  }
  if (key === 'F4') {
    e.preventDefault();
    run('view:thumbs');
    return;
  }
  if (key === 'F3' && !e.altKey) {
    e.preventDefault();
    run(e.shiftKey ? 'find:previous' : 'find:next');
    return;
  }
  if (typing || e.altKey) return;

  if (key === 'Escape') {
    if (viewer.selectedItem) viewer.selectItem(null);
    else if (viewer.tool !== 'select') setTool('select');
    else if (findOpen()) closeFind();
    else clearSelection();
    return;
  }
  if ((key === 'Delete' || key === 'Backspace') && e.target !== els.thumbs) {
    e.preventDefault();
    run('delete');
    return;
  }
  if (viewer.selectedItem && key.startsWith('Arrow') && e.target !== els.thumbs) {
    e.preventDefault();
    const d = e.shiftKey ? 10 : 1;
    viewer.nudge(key === 'ArrowLeft' ? -d : key === 'ArrowRight' ? d : 0, key === 'ArrowUp' ? -d : key === 'ArrowDown' ? d : 0);
    return;
  }
  const tool = { v: 'select', e: 'edit', t: 'text', h: 'highlight', b: 'cover', d: 'pen' }[shortcutLetter(e)];
  if (tool && active && !e.shiftKey) {
    e.preventDefault();
    setTool(tool);
  }
});

// A picture pasted (Ctrl+V): on the page in view.
window.addEventListener('paste', async (e) => {
  if (!active?.pages.length || isTyping(e.target)) return;
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  const doc = active;
  const read = await Promise.all(files.map(async (f) => ({ name: f.name || 'Pasted picture', bytes: new Uint8Array(await f.arrayBuffer()) })));
  await placePictures(doc, read, doc.current ?? doc.pages[0].key);
});

// ---------------------------------------------------------------------------
// Files dropped onto the window (the thumbnails handle their own)

function droppedPaths(e) {
  return [...(e.dataTransfer?.files ?? [])].map((f) => api.pathForFile(f)).filter(Boolean);
}

window.addEventListener('dragover', (e) => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const paths = droppedPaths(e);
  if (!paths.length) return;
  const pdfs = paths.filter(isPdfName);
  const pictures = paths.filter(isPictureName);
  const onPage = active && viewer.pageAt(e.clientX, e.clientY);
  if (onPage) {
    // On a page: pictures go on it where dropped, PDFs' pages after it.
    const doc = active;
    if (pictures.length) await placePictures(doc, await api.readPaths(pictures, 'image'), onPage.key, onPage.point);
    if (pdfs.length) await insertPdfFiles(doc, await api.readPaths(pdfs, 'pdf'), doc.pageIndex(onPage.key) + 1);
    return;
  }
  if (active && !active.pages.length) {
    // An empty document: everything becomes its pages.
    const doc = active;
    if (pdfs.length) await insertPdfFiles(doc, await api.readPaths(pdfs, 'pdf'), doc.pages.length);
    if (pictures.length) await insertPicturePages(doc, await api.readPaths(pictures, 'image'), doc.pages.length);
    return;
  }
  if (pdfs.length) await openInfos(await api.openPaths(pdfs));
  if (pictures.length) {
    // Pictures elsewhere: pages at the end of this document, or a new one.
    const doc = active ?? (await newDocument());
    if (doc) await insertPicturePages(doc, await api.readPaths(pictures, 'image'), doc.pages.length);
  }
});

// ---------------------------------------------------------------------------
// Thumbnails, zoom, theme

function showThumbs(shown) {
  els.workspace.classList.toggle('no-thumbs', !shown);
  els.thumbsButton.setAttribute('aria-pressed', String(shown));
  api.setThumbsShown(shown);
  remember('thumbs', shown ? '1' : '0');
}

function showZoom() {
  const z = active?.zoom ?? 1;
  els.zoomLevel.textContent = `${Math.round(z * 100)}%`;
  els.zoomOut.disabled = !active || z <= 0.25 + 1e-6;
  els.zoomIn.disabled = !active || z >= 4 - 1e-6;
  els.zoomLevel.disabled = !active;
  els.zoomFit.disabled = !active;
}

els.thumbsButton.addEventListener('click', () => run('view:thumbs'));
els.zoomIn.addEventListener('click', () => run('zoom:in'));
els.zoomOut.addEventListener('click', () => run('zoom:out'));
els.zoomLevel.addEventListener('click', () => run('zoom:reset'));
els.zoomFit.addEventListener('click', () => run('zoom:fit'));
for (const b of [els.zoomIn, els.zoomOut, els.zoomLevel, els.zoomFit, els.thumbsButton, els.themeButton]) {
  b.addEventListener('mousedown', (e) => e.preventDefault());
}
new ResizeObserver(() => showZoom()).observe(els.viewer);

const systemDark = matchMedia('(prefers-color-scheme: dark)');
function showTheme() {
  const dark = systemDark.matches;
  const label = dark ? 'Light theme' : 'Dark theme';
  els.themeButton.classList.toggle('is-dark', dark);
  els.themeButton.title = label;
  els.themeButton.setAttribute('aria-label', label);
}
systemDark.addEventListener('change', showTheme);
els.themeButton.addEventListener('click', async () => {
  await api.toggleTheme();
  showTheme();
});
showTheme();

// ---------------------------------------------------------------------------
// Start

api.onOpenPaths(async (paths) => openInfos(await api.openPaths(paths)));
let closing = false;
api.onRequestClose(async () => {
  if (closing) return;
  closing = true;
  try {
    if (await confirmClose([...docs])) api.closeWindow(); // the tabs stay: they are the session for next time
  } finally {
    closing = false;
  }
});

showThumbs(recall('thumbs') !== '0');
viewer.setTool('select');
showEmpty();
showZoom();
showOptions();
updateTitles();

// A newer version of PDF++, in the status bar.
const updateBar = document.getElementById('status-update');
let updateVersion = null;
function showUpdate(version) {
  updateVersion = version;
  updateBar.hidden = !version;
  document.getElementById('update-text').textContent = version ? `PDF++ ${version} is available` : '';
}
api.onUpdate(showUpdate);
document.getElementById('update-get').addEventListener('click', () => {
  api.getUpdate();
  showUpdate(null); // until the next start
});
document.getElementById('update-skip').addEventListener('click', () => {
  api.skipUpdate(updateVersion);
  showUpdate(null);
});
showUpdate(await api.updateNotice());

// The files open last time come back first, the one on screen then on screen
// again; then those given on the command line.
const waiting = await api.ready();
const session = await api.restoreSession();
const missing = [...(session?.missing ?? [])];
if (session?.opened.length) missing.push(...(await openInfos(session.opened, { first: true, activeId: session.active })));
if (waiting?.length) await openInfos(await api.openPaths(waiting));
if (missing.length === 1) {
  showStatus(`Couldn't open ${missing[0]} again: it was moved or deleted, or its drive isn't there. It's in File › Recently Closed.`, { stay: true });
} else if (missing.length > 1) {
  showStatus(`Couldn't open ${missing.length} files again: they were moved or deleted, or their drive isn't there. They're in File › Recently Closed.`, { stay: true });
}
