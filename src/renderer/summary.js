// Summaries (File > Summarize, Ctrl+Shift+M, or the toolbar's lines-and-spark
// button). The text selected on the pages, or else all of the document's, goes
// to the model chosen in Summary Settings (src/summarize.js), and the summary
// shows in a panel beside the document as it is written.
//
// The panel is about the active tab: another tab shows its own last summary
// (or none yet) and its own instructions. pdf++ keeps each document's
// instructions and last summary by its file's path (src/summary-store.js); a
// new document's stay with its tab until it is saved. Summarize shows the kept
// summary when asking again would ask the same (the same text, settings and
// instructions); Summarize again always asks. Each tab can have a summary on
// its way.
import { app, area, byId, fillSelect, focusActive, patchFor, recall, remember, renderMarkdown } from './ui.js';
import { blocksText, plainText } from './text.js';
import { hasSelection, selectionBlocks } from './selection.js';
import { reading, readSummary, stopReading, summaryReading, summarySelectionBlocks, updateReadTitle } from './reading.js';

/* global api */
const els = {
  chatgptAccount: byId('sum-chatgpt-account'),
  chatgptAnother: byId('sum-chatgpt-another'),
  chatgptCancel: byId('sum-chatgpt-cancel'),
  chatgptSignIn: byId('sum-chatgpt-sign-in'),
  chatgptSignOut: byId('sum-chatgpt-sign-out'),
  chatgptWelcome: byId('chatgpt-welcome'),
  claudeAccount: byId('sum-claude-account'),
  claudeSignIn: byId('sum-claude-sign-in'),
  sumAuths: [...document.querySelectorAll('#summary-settings [data-summary-auth]')],
  sumCheck: byId('sum-check'),
  sumDialog: byId('summary-settings'),
  sumFields: [...document.querySelectorAll('#summary-settings [data-summary]')],
  sumPromptDefault: byId('sum-prompt-default'),
  sumPromptExample: byId('sum-prompt-example'),
  sumProviders: [...document.querySelectorAll('#summary-settings [data-summary-provider]')],
  sumStatus: byId('sum-status'),
  summarizeButton: byId('btn-summarize'),
  summaryAgain: byId('summary-again'),
  summaryBody: byId('summary-body'),
  summaryClose: byId('summary-close'),
  summaryCopy: byId('summary-copy'),
  summaryInstructions: byId('summary-instructions'),
  summaryInstructionsPreview: byId('summary-instructions-preview'),
  summaryInstructionsText: byId('summary-instructions-text'),
  summaryOpen: byId('summary-open'),
  summaryPanel: byId('summary-panel'),
  summaryPlan: byId('summary-plan'),
  summaryRead: byId('summary-read'),
  summaryResizer: byId('summary-resizer'),
  summarySettingsButton: byId('summary-settings-button'),
  summarySource: byId('summary-source'),
  summaryStatus: byId('summary-status'),
  summaryText: byId('summary-text'),
};

let summaryRun = 0; // the latest run's number
const summaryRuns = new Map(); // run number -> the run on its way: { id, doc, source, text, instructions }
let panelDoc = null; // the document the panel shows
let summaryShown = null; // the summary on show: the kept one, or what came before Stop
let summaryFrame = 0;
// What Summary Settings shows (src/summarize.js, describe).
let summarySetup = null;

async function loadSummarySettings() {
  summarySetup = (await api.summarySettings()) ?? summarySetup;
}

const usingChatgptPlan = () => summarySetup?.settings.provider === 'chatgpt' && summarySetup.settings.chatgpt.auth === 'account';

/**
 * A document's summaries: { loaded, ready (a promise: the kept ones are in),
 * instructions, summary (the last one made: { markdown, label, at, part,
 * passage, stamp, textStamp, instructions, plan, note }), run (on its way),
 * outcome (the last run's, if it made no summary: { source, stopped (what
 * came before Stop, as a summary) } or { source, error, action }), stale
 * (a word on the summary: the document changed since…) }.
 */
function sumOf(doc) {
  if (doc.sum) return doc.sum;
  const sum = { loaded: false, ready: null, instructions: '', summary: null, run: null, outcome: null, stale: '' };
  doc.sum = sum;
  const fromFile = doc.filePath ? api.keptSummary(doc.filePath) : Promise.resolve(null);
  sum.ready = fromFile
    .catch(() => null)
    .then((kept) => {
      if (kept && !sum.edited) sum.instructions = kept.instructions ?? '';
      if (kept?.summary && !sum.summary && !sum.run) sum.summary = kept.summary;
      sum.loaded = true;
    });
  return sum;
}

// What pdf++ keeps for doc's file (nothing yet, if it has none).
function keepSum(doc, patch) {
  if (doc.filePath) api.keepSummary(doc.filePath, patch);
}

export function updateSummarizeTitle() {
  let title = 'Summarize';
  if (app.active?.sum?.run) title = 'Stop the summary';
  else if (hasSelection()) title = 'Summarize the selection';
  els.summarizeButton.title = `${title} (Ctrl+Shift+M)`;
}

function setSummaryStatus(stateName, text, action = null) {
  els.summaryStatus.dataset.state = stateName;
  els.summaryStatus.textContent = text;
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = action.label;
    button.addEventListener('click', () => (action.url ? api.openExternal(action.url) : action.run()));
    els.summaryStatus.append(' ', button);
  }
}

function updateSummaryControls() {
  const sum = panelDoc?.sum;
  const running = Boolean(sum?.run);
  const readingIt = Boolean(reading?.summary) && reading.summary === summaryShown;
  els.summarizeButton.setAttribute('aria-pressed', String(Boolean(app.active?.sum?.run)));
  els.summaryAgain.textContent = running ? 'Stop' : sum?.summary || sum?.outcome ? 'Summarize again' : 'Summarize';
  els.summaryAgain.disabled = !running && !(sum?.loaded && app.docs.includes(panelDoc));
  els.summaryRead.textContent = readingIt ? 'Stop reading' : 'Read aloud';
  els.summaryRead.setAttribute('aria-pressed', String(readingIt));
  els.summaryRead.disabled = !readingIt && !summaryShown?.markdown;
  els.summaryCopy.disabled = !summaryShown?.markdown;
  els.summaryOpen.disabled = !summaryShown?.markdown;
  els.summaryText.setAttribute('aria-busy', String(running));
  updateSummarizeTitle();
  updateSummaryReadTitle();
}

// The panel's Read aloud says what it will do, as the toolbar's does.
export function updateSummaryReadTitle() {
  let title = 'Read the summary aloud';
  if (reading?.summary && reading.summary === summaryShown) title = 'Stop reading';
  else if (summarySelectionBlocks()) title = 'Read the selected part of the summary aloud';
  els.summaryRead.title = title;
}

// The panel's Read aloud: the summary (or the part selected in it), or stop.
function toggleSummaryReading() {
  if (reading?.summary && reading.summary === summaryShown) stopReading();
  else readSummary();
}

// The summary as the preview would show it. While it is being written
// (follow), the panel follows it down, unless the reader has scrolled up.
function showSummaryText(markdown, { follow = false } = {}) {
  const body = els.summaryBody;
  const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 32;
  els.summaryText.replaceChildren(renderMarkdown(markdown));
  if (follow && atEnd) body.scrollTop = body.scrollHeight;
}

function queueSummaryText() {
  if (summaryFrame) return;
  summaryFrame = requestAnimationFrame(() => {
    summaryFrame = 0;
    const run = panelDoc?.sum?.run;
    if (run && !els.summaryPanel.hidden) showSummaryText(run.text, { follow: true });
  });
}

// When a summary was made: "14:02" today, "7 Dec, 14:02" this year, else with the year.
function summaryTime(at) {
  const date = new Date(at);
  const now = new Date();
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return `${day}, ${time}`;
}

// The status line under a summary: who wrote it and when, and whether it
// still is what asking again would give.
function showSummaryLine() {
  const sum = panelDoc?.sum;
  const s = summaryShown;
  if (!sum || !s || s !== sum.summary) return;
  const words = [s.label, summaryTime(s.at), s.instructions && "with this document's instructions", s.note, sum.stale];
  setSummaryStatus(s.note ? 'bad' : sum.stale ? '' : 'good', words.filter(Boolean).join(' · '));
}

/**
 * Shows panelDoc's state in the panel: a summary on its way, the last one
 * (kept), what came before Stop, a failure, or none yet. A new document in
 * the panel starts at the top.
 */
let panelShowing = null; // the document the panel showed last
function renderPanel() {
  const doc = panelDoc;
  if (!doc) return;
  const sum = sumOf(doc);
  if (panelShowing !== doc) {
    panelShowing = doc;
    els.summaryBody.scrollTop = 0;
  }
  if (els.summaryInstructionsText.value !== sum.instructions) els.summaryInstructionsText.value = sum.instructions; // else its undo stays
  els.summaryInstructionsText.readOnly = !sum.loaded;
  showInstructionsPreview();

  const { run, outcome } = sum;
  summaryShown = run ? null : outcome ? outcome.stopped ?? null : sum.summary;
  labelPanel();
  els.summaryPlan.hidden = true;
  if (run) {
    showSummaryText(run.text, { follow: true });
    setSummaryStatus('busy', 'Writing the summary…');
    els.summaryPlan.hidden = !usingChatgptPlan();
  } else if (outcome?.stopped) {
    showSummaryText(outcome.stopped.markdown);
    setSummaryStatus('', outcome.stopped.markdown ? 'Stopped before the end.' : 'Stopped.');
  } else if (outcome) {
    els.summaryText.replaceChildren(); // a refusal part way: nothing of it is kept
    setSummaryStatus('bad', outcome.error, outcome.action);
  } else if (sum.summary) {
    showSummaryText(sum.summary.markdown);
    els.summaryPlan.hidden = !sum.summary.plan;
    showSummaryLine();
    checkSummaryFresh(doc);
  } else {
    els.summaryText.replaceChildren();
    setSummaryStatus('', sum.loaded ? 'Not summarized yet.' : '');
  }
  updateSummaryControls();
}

// The panel's title: "of name.pdf", or "of a passage in name.pdf".
export function labelPanel() {
  const doc = panelDoc;
  const sum = doc?.sum;
  if (!sum) return;
  const part = sum.run ? sum.run.source.part : sum.outcome ? sum.outcome.source.part : Boolean(sum.summary?.part);
  els.summarySource.textContent = part ? `of a passage in ${doc.name}` : `of ${doc.name}`;
  els.summarySource.title = els.summarySource.textContent;
}

// The panel, open, about doc (once what pdf++ keeps for it is in).
async function showPanelFor(doc) {
  if (!doc) return;
  const sum = sumOf(doc);
  if (panelDoc !== doc) keepPendingInstructions();
  panelDoc = doc;
  els.summaryPanel.hidden = false;
  renderPanel();
  if (sum.loaded) return;
  await sum.ready;
  if (panelDoc === doc && !els.summaryPanel.hidden) renderPanel();
}

// Another tab in front: the panel, if open, shows that one's.
export function panelFollows(doc) {
  if (!doc && !els.summaryPanel.hidden) {
    // The last tab closed: nothing left to be about.
    if (reading?.summary) stopReading();
    keepPendingInstructions();
    els.summaryPanel.hidden = true;
  }
  if (els.summaryPanel.hidden) updateSummaryControls();
  else showPanelFor(doc);
}

// Is the kept summary on show still what asking again would give? Says so
// on its status line if not.
async function checkSummaryFresh(doc) {
  const sum = sumOf(doc);
  const s = sum.summary;
  if (!s || sum.run || sum.outcome || (s.part && !s.passage)) return;
  const text = s.part ? s.passage : await plainText(doc);
  if (!app.docs.includes(doc)) return;
  const now = await api.summaryStamp(text, { part: s.part, instructions: sum.instructions.trim() });
  if (!now || sum.summary !== s) return;
  let stale = '';
  if (!s.part && now.textStamp !== s.textStamp) stale = 'The document has changed since.';
  else if (now.stamp !== s.stamp) stale = 'Made with other settings or instructions.';
  if (stale === sum.stale) return;
  sum.stale = stale;
  if (panelDoc === doc && summaryShown === s) showSummaryLine();
}

let freshTimer = 0;
export function queueSummaryFresh() {
  clearTimeout(freshTimer);
  freshTimer = setTimeout(() => {
    if (panelDoc && !els.summaryPanel.hidden) checkSummaryFresh(panelDoc);
  }, 600);
}

/** What to summarize: { doc, name, part (a selection), text }, or null. */
export async function summarySource({ whole = false } = {}) {
  const doc = app.active;
  if (!doc) return null;
  app.viewer.commitEditing();
  const selected = whole ? null : selectionBlocks();
  return { doc, name: doc.name, part: Boolean(selected), text: selected ? blocksText(selected) : await plainText(doc) };
}

/**
 * Summarizes source (summarySource()) in the panel. The whole document,
 * summarized before from the same text, settings and instructions: that
 * summary again, unless fresh. A summary of the document already on its way
 * is stopped first.
 */
export async function summarize(source, { fresh = false } = {}) {
  if (!source) return;
  if (!source.text.trim()) {
    app.showStatus(source.part ? 'The selection has no text to summarize.' : "This PDF has no text to summarize. Its pages may be scans: pictures of the words.");
    return;
  }
  const { doc } = source;
  const sum = sumOf(doc);
  await sum.ready;
  keepPendingInstructions();
  const instructions = sum.instructions.trim();

  const kept = sum.summary;
  if (!fresh && !source.part && kept && !kept.part && !sum.run) {
    const now = await api.summaryStamp(source.text, { part: false, instructions });
    if (now?.stamp === kept.stamp && sum.summary === kept && !sum.run) {
      const already = !els.summaryPanel.hidden && panelDoc === doc && summaryShown === kept;
      sum.outcome = null;
      sum.stale = '';
      if (already) app.showStatus('This summary is up to date. Summarize again asks for a new one.');
      if (app.active === doc) showPanelFor(doc);
      return;
    }
  }

  if (sum.run) api.stopSummary(sum.run.id); // replaced: its end is dropped
  if (reading?.summary && (reading.summary === sum.summary || reading.summary === sum.outcome?.stopped)) stopReading();
  const run = { id: ++summaryRun, doc, source, text: '', instructions: Boolean(instructions) };
  summaryRuns.set(run.id, run);
  sum.run = run;
  sum.outcome = null;
  sum.stale = '';
  if (app.active === doc) showPanelFor(doc);
  else updateSummaryControls();

  const result = await api.summarize(run.id, source.text, { name: source.name, part: source.part, instructions });
  summaryRuns.delete(run.id);
  if (sum.run !== run) return; // replaced, or dropped (the panel closed)
  sum.run = null;
  const basis = { part: source.part, text: source.text };
  if (result?.ok) {
    sum.summary = {
      markdown: result.text,
      label: result.label,
      at: Date.now(),
      part: source.part,
      passage: source.part ? source.text : '',
      stamp: result.stamp,
      textStamp: result.textStamp,
      instructions: run.instructions,
      plan: Boolean(result.plan),
      note: result.note ?? '',
    };
    keepSum(doc, { summary: sum.summary });
  } else if (result?.cancelled) {
    sum.outcome = { source: basis, stopped: { markdown: run.text.trim(), part: source.part, passage: basis.part ? basis.text : '' } };
  } else {
    const settingsAction = /Summary Settings/.test(result?.error ?? '') ? { label: 'Summary Settings…', run: showSummarySettings } : null;
    sum.outcome = { source: basis, error: result?.error ?? "The summary couldn't be made.", action: result?.action ?? settingsAction };
  }
  if (panelDoc === doc && !els.summaryPanel.hidden) renderPanel();
  else updateSummaryControls();
}

// The toolbar button and the menu's Summarize: start, or stop the active tab's on its way.
export async function toggleSummary() {
  const run = app.active?.sum?.run;
  if (run) api.stopSummary(run.id); // it then ends as stopped
  else summarize(await summarySource());
}

// The panel's button: Stop; or again: a passage as it was, else the
// document as it is now; or the first summary.
async function summarizeAgain() {
  const doc = panelDoc;
  if (!doc) return;
  const sum = sumOf(doc);
  if (sum.run) {
    api.stopSummary(sum.run.id);
    return;
  }
  if (!app.docs.includes(doc)) return;
  const basis = sum.outcome?.source ?? (sum.summary ? { part: sum.summary.part, text: sum.summary.passage } : null);
  const passage = basis?.part && basis.text ? basis.text : null;
  summarize({ doc, name: doc.name, part: Boolean(passage), text: passage ?? (await plainText(doc)) }, { fresh: true });
}

// × (or Escape): the panel goes, and so do the summaries on their way.
function closeSummary() {
  for (const run of summaryRuns.values()) {
    if (run.doc.sum?.run === run) run.doc.sum.run = null; // its end is dropped
  }
  summaryRuns.clear();
  api.stopSummary();
  if (reading?.summary) stopReading();
  keepPendingInstructions();
  els.summaryPanel.hidden = true;
  updateSummaryControls();
  focusActive();
}

async function copySummary() {
  if (!summaryShown?.markdown) return;
  try {
    await navigator.clipboard.writeText(summaryShown.markdown);
    app.showStatus('Copied the summary as Markdown.');
  } catch {
    app.showStatus("The summary couldn't be copied.");
  }
}

// A new PDF with the summary, under a heading that says what it summarizes.
function openSummary() {
  const shown = summaryShown;
  const of = panelDoc;
  if (!shown?.markdown || !of) return;
  app.newPdf(`# Summary of ${shown.part ? `a passage in ${of.name}` : of.name}\n\n${shown.markdown}\n`);
}

els.summaryAgain.addEventListener('click', summarizeAgain);
els.summaryRead.addEventListener('mousedown', (event) => event.preventDefault()); // a selection in the summary stays
els.summaryRead.addEventListener('click', toggleSummaryReading);
els.summaryCopy.addEventListener('click', copySummary);
els.summaryOpen.addEventListener('click', openSummary);
els.summaryClose.addEventListener('click', closeSummary);
els.summarySettingsButton.addEventListener('click', () => showSummarySettings());
els.summaryPanel.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeSummary();
});
// Selecting in the summary: the read buttons then read that part.
els.summaryText.addEventListener('pointerdown', () => {
  area.last = 'summary';
  updateReadTitle();
});
// Links in a summary: web links open in the browser; nothing else is followed.
els.summaryText.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link) return;
  event.preventDefault();
  try {
    const url = new URL(link.getAttribute('href'));
    if (['http:', 'https:', 'mailto:'].includes(url.protocol)) api.openExternal(url.href);
  } catch {
    /* not a full address */
  }
});
api.onSummaryDelta?.((id, delta) => {
  const run = summaryRuns.get(id);
  if (!run || typeof delta !== 'string') return;
  run.text += delta;
  if (run.doc === panelDoc && run.doc.sum?.run === run) queueSummaryText();
});
api.onSummaryRestart?.((id) => {
  const run = summaryRuns.get(id);
  if (!run) return;
  run.text = '';
  if (run.doc === panelDoc && run.doc.sum?.run === run) queueSummaryText();
});
// "Manage usage" (ChatGPT's usage settings), wherever it is offered.
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-usage]')) api.openExternal(summarySetup?.usageUrl ?? 'https://chatgpt.com/settings/usage');
});

// A document's own instructions for its summaries: the panel's "Instructions
// for this document", sent with each summary of it or of a passage in it
// (src/summarize.js puts them in the prompt). Kept with its summary (above);
// Save As takes both to the new name.
let instructionsPending = null; // the document whose instructions wait to be kept
let instructionsTimer = 0;

function keepPendingInstructions() {
  clearTimeout(instructionsTimer);
  const doc = instructionsPending;
  instructionsPending = null;
  if (doc?.sum) keepSum(doc, { instructions: doc.sum.instructions });
}

// Folded away, the instructions show on their line, as far as they fit.
function showInstructionsPreview() {
  const text = els.summaryInstructionsText.value.trim().replace(/\s+/g, ' ');
  els.summaryInstructionsPreview.textContent = text || 'None';
  els.summaryInstructionsPreview.classList.toggle('is-none', !text);
}

// File > Summary Instructions…: the panel, open at the active tab's instructions.
export async function editSummaryInstructions() {
  const doc = app.active;
  if (!doc) return;
  els.summaryInstructions.open = true;
  await showPanelFor(doc);
  if (panelDoc === doc && !els.summaryPanel.hidden) els.summaryInstructionsText.focus();
}

els.summaryInstructionsText.addEventListener('input', () => {
  const doc = panelDoc;
  if (!doc) return;
  const sum = sumOf(doc);
  if (instructionsPending && instructionsPending !== doc) keepPendingInstructions();
  sum.instructions = els.summaryInstructionsText.value; // the next summary has them at once
  sum.edited = true;
  showInstructionsPreview();
  instructionsPending = doc;
  clearTimeout(instructionsTimer);
  instructionsTimer = setTimeout(keepPendingInstructions, 400);
  queueSummaryFresh();
});
els.summaryInstructionsText.addEventListener('change', keepPendingInstructions); // on leaving the field
els.summaryInstructionsText.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    keepPendingInstructions();
    summarizeAgain(); // or Summarize, or Stop: as the button below
  }
});
els.summaryInstructions.addEventListener('toggle', () => {
  remember('summaryInstructionsOpen', els.summaryInstructions.open); // for next time
});
window.addEventListener('pagehide', keepPendingInstructions);

// The panel's width: its left edge drags, or the arrow keys move it (Shift:
// further); a double-click or Enter goes back to the usual width. Kept for
// next time. styles.css keeps the same limits as the window changes size.
const SUMMARY_MIN_WIDTH = 260; // px
const DOCUMENT_MIN_WIDTH = 360; // what the panel leaves of the window, at least
let summaryWidth = null; // px, or null: the usual width

const usualSummaryWidth = () => Math.min(460, Math.max(300, window.innerWidth * 0.32));
const widestSummary = () => Math.max(SUMMARY_MIN_WIDTH, window.innerWidth - DOCUMENT_MIN_WIDTH);

function setSummaryWidth(width, { keep = true } = {}) {
  summaryWidth = Number.isFinite(width) ? Math.round(Math.min(widestSummary(), Math.max(SUMMARY_MIN_WIDTH, width))) : null;
  if (summaryWidth === null) els.summaryPanel.style.removeProperty('--summary-width');
  else els.summaryPanel.style.setProperty('--summary-width', `${summaryWidth}px`);
  els.summaryResizer.setAttribute('aria-valuemin', String(SUMMARY_MIN_WIDTH));
  els.summaryResizer.setAttribute('aria-valuemax', String(Math.round(widestSummary())));
  els.summaryResizer.setAttribute('aria-valuenow', String(Math.round(summaryWidth ?? usualSummaryWidth())));
  if (keep) remember('summaryWidth', summaryWidth);
}

els.summaryResizer.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  els.summaryResizer.setPointerCapture(event.pointerId);
  document.body.classList.add('resizing');
  const startX = event.clientX;
  const startWidth = els.summaryPanel.getBoundingClientRect().width;
  let width = startWidth;
  let frame = 0;

  const move = (e) => {
    width = startWidth + (startX - e.clientX); // leftwards: wider
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => setSummaryWidth(width, { keep: false }));
  };
  const end = () => {
    cancelAnimationFrame(frame);
    els.summaryResizer.removeEventListener('pointermove', move);
    els.summaryResizer.removeEventListener('pointerup', end);
    els.summaryResizer.removeEventListener('pointercancel', end);
    document.body.classList.remove('resizing');
    setSummaryWidth(width);
  };
  els.summaryResizer.addEventListener('pointermove', move);
  els.summaryResizer.addEventListener('pointerup', end);
  els.summaryResizer.addEventListener('pointercancel', end);
});

els.summaryResizer.addEventListener('dblclick', () => setSummaryWidth(null));

els.summaryResizer.addEventListener('keydown', (event) => {
  const step = event.shiftKey ? 64 : 16;
  const now = els.summaryPanel.getBoundingClientRect().width;
  const moves = { ArrowLeft: now + step, ArrowRight: now - step, Home: widestSummary(), End: SUMMARY_MIN_WIDTH, Enter: null };
  if (!Object.hasOwn(moves, event.key)) return;
  event.preventDefault();
  setSummaryWidth(moves[event.key]);
});

// ---------------------------------------------------------------------------
// Summary Settings (File > Summary Settings, or the panel's sliders icon).
// As Read Aloud Settings: each change is saved at once, the text fields when
// they lose the focus; data-summary says where a field's value is kept.

const summaryChecked = new Map(); // "provider:auth" -> the last check's lists
let sumCheckRun = 0;
let claudeSignInStarted = false; // look again when pdf++ gets the focus back

// A setting's value as its field shows it (the prompt: the default, if not changed).
function summaryValue(path) {
  const value = path.split('.').reduce((v, name) => v?.[name], summarySetup?.settings);
  return path === 'prompt' ? value || summarySetup?.prompt?.default || '' : value;
}

// Which check's lists a model field takes its choices from.
function modelListKey(path) {
  const [section, name] = path.split('.');
  if (section === 'chatgpt') return name === 'keyModel' ? 'chatgpt:key' : 'chatgpt:account';
  return `${section}:${summarySetup.settings[section].auth ?? ''}`;
}

function summaryChoices(path) {
  const { providers, auths, lengths } = summarySetup;
  if (path === 'provider') return providers;
  if (path === 'length') return lengths;
  const [section, name] = path.split('.');
  if (name === 'auth') return auths[section];
  const lists = summaryChecked.get(modelListKey(path))?.lists;
  const first = lists?.fallback;
  const fallback = {
    'chatgpt.model': first ? `ChatGPT's first choice (${first})` : "ChatGPT's first choice",
    'chatgpt.keyModel': first ? `The newest GPT model (${first})` : 'The newest GPT model',
    'claude.model': `${first || 'Claude Opus 5.5'} (default)`,
    'vllm.model': first ? `The server's model (${first})` : "The server's model",
  }[path];
  return [['', fallback], ...(lists?.models ?? []).map((m) => [m.id, m.label])];
}

function showAccounts() {
  const { chatgpt, claude } = summarySetup;
  const who = chatgpt.email || chatgpt.name;
  let text = 'Not signed in.';
  if (chatgpt.waiting) text = 'Waiting for you to sign in in the browser…';
  else if (chatgpt.signedIn) text = `${who ? `Signed in as ${who}` : 'Signed in'}${chatgpt.plan ? '.' : ', without plan use.'}`;
  els.chatgptAccount.textContent = text;
  els.chatgptSignIn.hidden = chatgpt.waiting || (chatgpt.signedIn && chatgpt.plan);
  els.chatgptCancel.hidden = !chatgpt.waiting;
  els.chatgptSignOut.hidden = chatgpt.waiting || !chatgpt.signedIn;
  els.chatgptAnother.hidden = chatgpt.waiting || !chatgpt.registered;

  els.claudeAccount.textContent = claude.signedIn
    ? `Signed in${claude.profile === 'default' ? '' : ` (profile ${claude.profile})`}.`
    : 'Not signed in.';
  els.claudeSignIn.textContent = claude.signedIn ? 'Sign in again…' : 'Sign in…';
}

// Shows the saved values (also after a save, which may tidy them up).
function showSummarySettingsValues() {
  const { settings } = summarySetup;
  for (const section of els.sumProviders) section.hidden = section.dataset.summaryProvider !== settings.provider;
  for (const block of els.sumAuths) {
    const section = block.closest('[data-summary-provider]').dataset.summaryProvider;
    block.hidden = block.dataset.summaryAuth !== settings[section].auth;
  }
  for (const field of els.sumFields) {
    if (field.tagName === 'SELECT') continue;
    const value = summaryValue(field.dataset.summary) ?? '';
    if (field.value !== value) field.value = value; // a textarea's undo stays
  }
  showPromptExample();
  fillSummaryChoices();
  showAccounts();
}

// The whole prompt as it would go out now: the system prompt, then the message.
function showPromptExample() {
  const example = summarySetup?.prompt?.example;
  els.sumPromptExample.textContent = example ? `System\n──────\n${example.system}\n\nMessage\n───────\n${example.user}` : '';
  els.sumPromptDefault.hidden = !summarySetup?.settings.prompt; // already the default
}

// The lists of what shows (the others wait until they're shown).
function fillSummaryChoices() {
  for (const field of els.sumFields) {
    if (field.tagName !== 'SELECT' || field.closest('[hidden]')) continue;
    fillSelect(field, summaryChoices(field.dataset.summary), summaryValue(field.dataset.summary) ?? '');
  }
}

function setSumStatus(stateName, text) {
  els.sumStatus.dataset.state = stateName;
  els.sumStatus.textContent = text;
}

async function checkSummaryService() {
  const run = ++sumCheckRun;
  setSumStatus('busy', 'Checking…');
  const result = await api.checkSummaryService();
  if (run !== sumCheckRun || !result) return;
  if (result.lists) summaryChecked.set(`${result.provider}:${result.auth}`, result);
  setSumStatus(result.good ? 'good' : 'bad', result.text);
  fillSummaryChoices();
}

async function saveSummaryField(field) {
  const path = field.dataset.summary;
  const value = field.value;
  if (value.trim() === String(summaryValue(path) ?? '').trim()) return;
  const next = await api.updateSummarySettings(patchFor(path, value));
  if (next) summarySetup = next;
  queueSummaryFresh(); // the summary on show: made with these settings?
  showSummarySettingsValues(); // a failed save puts the old value back
  if (next && els.sumDialog.open && /^(provider|\w+\.(auth|key|url))$/.test(path)) checkSummaryService();
}

export async function showSummarySettings() {
  if (els.sumDialog.open) return;
  await loadSummarySettings();
  if (!summarySetup) return;
  showSummarySettingsValues();
  setSumStatus('', '');
  els.sumDialog.showModal();
  checkSummaryService();
}

// Continue with ChatGPT: the browser opens; pdf++ waits for it (Cancel stops).
async function signInWithChatgpt({ another = false } = {}) {
  summarySetup.chatgpt.waiting = true;
  showAccounts();
  setSumStatus('busy', 'Sign in to ChatGPT in the browser, then come back here.');
  const result = await api.summarySignIn('chatgpt', { another });
  if (!result) return;
  summarySetup = result;
  showAccounts();
  if (result.good) {
    summaryChecked.delete('chatgpt:account');
    checkSummaryService();
    if (result.chatgpt.plan && !result.chatgpt.welcomed) {
      result.chatgpt.welcomed = true;
      els.chatgptWelcome.showModal();
    }
  } else {
    setSumStatus(result.cancelled ? '' : 'bad', result.cancelled ? '' : result.text);
  }
}

async function signOutOfChatgpt() {
  const result = await api.summarySignOut('chatgpt');
  if (!result) return;
  summarySetup = result;
  summaryChecked.delete('chatgpt:account');
  showSummarySettingsValues();
  setSumStatus('', result.text ?? '');
}

// Claude: Anthropic's `ant auth login` in a console window of its own.
async function signInToClaude() {
  const result = await api.summarySignIn('claude');
  if (!result) return;
  summarySetup = result;
  showAccounts();
  claudeSignInStarted = result.good;
  setSumStatus(result.good ? 'busy' : 'bad', result.text);
}

for (const field of els.sumFields) field.addEventListener('change', () => saveSummaryField(field));
els.sumCheck.addEventListener('click', checkSummaryService);
els.sumPromptDefault.addEventListener('click', async () => {
  const next = await api.updateSummarySettings({ prompt: '' });
  if (next) summarySetup = next;
  showSummarySettingsValues();
  queueSummaryFresh();
});
els.chatgptSignIn.addEventListener('click', () => signInWithChatgpt());
els.chatgptAnother.addEventListener('click', () => signInWithChatgpt({ another: true }));
els.chatgptCancel.addEventListener('click', () => api.cancelSummarySignIn());
els.chatgptSignOut.addEventListener('click', signOutOfChatgpt);
els.claudeSignIn.addEventListener('click', signInToClaude);
els.chatgptWelcome.addEventListener('close', () => api.summaryWelcomed());
els.sumDialog.addEventListener('close', () => {
  for (const field of els.sumFields) if (field.tagName !== 'SELECT') saveSummaryField(field); // typed in, then Done or Enter
  sumCheckRun += 1; // a check still running has nothing to show
  claudeSignInStarted = false;
  focusActive();
});
// Back from the console window where Claude's sign-in ran: look again.
window.addEventListener('focus', async () => {
  if (!claudeSignInStarted || !els.sumDialog.open) return;
  await loadSummarySettings();
  showAccounts();
  checkSummaryService();
});

/** Saved for the first time, or under another name: the document's summary and instructions go with it. */
export function summaryMoves(doc, filePath) {
  const sum = sumOf(doc); // read from the old name first, if not yet
  sum.ready.then(() => api.keepSummary(filePath, { instructions: sum.instructions, summary: sum.summary }));
}

/** The summary's Markdown is on show, for its right-click menu. */
export const summaryReady = () => Boolean(summaryShown?.markdown);

summaryReading.shown = () => summaryShown;
summaryReading.changed = () => updateSummaryControls();

els.summaryInstructions.open = recall('summaryInstructionsOpen') === 'true';
const savedWidth = parseFloat(recall('summaryWidth'));
setSummaryWidth(savedWidth > 0 ? savedWidth : null, { keep: false });
loadSummarySettings();
updateSummaryControls();
