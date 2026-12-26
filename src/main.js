'use strict';

const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeTheme, protocol, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const tts = require('./tts');
const summary = require('./summarize');
const summaryStore = require('./summary-store');
const { createUpdates, DOWNLOAD_PAGE } = require('./update');

const APP_NAME = 'PDF++';
const APP_ID = 'pdf-plus-plus.editor'; // also in package.json (build.appId)
const PDF_FILE = /\.pdf$/i;
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const PDF_FILTERS = [
  { name: 'PDF', extensions: ['pdf'] },
  { name: 'All Files', extensions: ['*'] },
];
const IMAGE_FILTERS = [
  { name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] },
  { name: 'All Files', extensions: ['*'] },
];
const MAX_FILE_BYTES = 500 * 1024 * 1024;
const isMac = process.platform === 'darwin';
const caseInsensitivePaths = isMac || process.platform === 'win32';

// The page and everything it loads come from app://pdfpp/, mapped onto the
// app's folder: pdf.js needs a real origin for its worker, fonts and maps.
const APP_ROOT = path.join(__dirname, '..');
const APP_ORIGIN = 'app://pdfpp';
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.icc': 'application/octet-stream',
};

let win = null;
let rendererReady = false; // the page has asked for its files (app:ready)
const pendingOpenPaths = []; // files to open once it has
let allowClose = false; // set after the renderer has resolved unsaved changes
let quitting = false;
let quitAfterClose = false;

// Open documents, one per tab. The renderer keeps the pages and edits; the
// main process knows which file each tab belongs to and does all disk access.
// disk: what PDF++ last read from or wrote to the file (see checkFiles).
const docs = new Map(); // id -> { id, filePath, dirty, untitled, disk, ... }
let tabOrder = []; // their ids as the tabs are ordered (doc:tab-order)
let activeId = null;
let nextDocId = 1;

// ---------------------------------------------------------------------------
// Documents

function createDoc(fields) {
  const doc = { id: nextDocId++, filePath: null, dirty: false, untitled: null, disk: null, missing: 0, ...fields };
  docs.set(doc.id, doc);
  return doc;
}

function getDoc(id) {
  const doc = docs.get(id);
  if (!doc) throw new Error('This document is no longer open.');
  return doc;
}

const pathKey = (p) => (caseInsensitivePaths ? path.resolve(p).toLowerCase() : path.resolve(p));

function findOpenDoc(filePath) {
  const key = pathKey(filePath);
  for (const doc of docs.values()) if (doc.filePath && pathKey(doc.filePath) === key) return doc;
  return null;
}

function docName(doc) {
  if (doc.filePath) return path.basename(doc.filePath);
  return doc.untitled > 1 ? `Untitled ${doc.untitled}` : 'Untitled';
}

function nextUntitledNumber() {
  const taken = new Set([...docs.values()].map((doc) => doc.untitled));
  let n = 1;
  while (taken.has(n)) n += 1;
  return n;
}

const docInfo = (doc) => ({ id: doc.id, filePath: doc.filePath, name: docName(doc) });

function updateTitle() {
  if (!win) return;
  const doc = docs.get(activeId);
  win.setTitle(doc ? `${doc.dirty ? '• ' : ''}${docName(doc)} - ${APP_NAME}` : APP_NAME);
}

async function readFile(filePath, kind) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error(`${filePath} is not a file.`);
  if (stat.size > MAX_FILE_BYTES) throw new Error(`"${path.basename(filePath)}" is larger than 500 MB.`);
  const bytes = await fs.readFile(filePath);
  if (kind === 'pdf' && !looksLikePdf(bytes)) throw new Error(`"${path.basename(filePath)}" is not a PDF file.`);
  return bytes;
}

// "%PDF-" near the start (some files have a few bytes of junk before it).
const looksLikePdf = (bytes) => bytes.subarray(0, 1024).includes('%PDF-');

async function loadDocument(filePath) {
  const open = findOpenDoc(filePath);
  if (open) return { ...docInfo(open), alreadyOpen: true };
  const stat = await fs.stat(filePath); // before reading: a change meanwhile is then noticed
  const bytes = await readFile(filePath, 'pdf');
  const doc = createDoc({ filePath, disk: diskState(stat, bytes) });
  app.addRecentDocument(filePath);
  return { ...docInfo(doc), bytes };
}

// The file's size and time, to notice a change cheaply, and a digest of its
// bytes, to tell a real change from a touch or from PDF++'s own save.
function diskState(stat, data) {
  return { mtimeMs: stat.mtimeMs, size: stat.size, digest: crypto.createHash('sha1').update(data).digest('hex') };
}

// Opens each file in its own tab; one error box covers any that fail. A file
// that fails is taken off Recently Closed.
async function openPaths(filePaths) {
  const opened = [];
  const failures = [];
  for (const filePath of filePaths) {
    try {
      opened.push(await loadDocument(filePath));
    } catch (err) {
      failures.push(err);
      forgetClosed(filePath);
    }
  }
  await reportFailures(failures, 'The file could not be opened.', 'files could not be opened.');
  return opened;
}

async function reportFailures(failures, one, many) {
  if (!failures.length) return;
  await dialog.showMessageBox(win, {
    type: 'error',
    message: failures.length === 1 ? one : `${failures.length} ${many}`,
    detail: failures.map(describeError).join('\n'),
  });
}

// Written next to the file first, then moved over it: a failed save never
// leaves half a PDF behind.
async function writeFileSafely(filePath, bytes) {
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.pdfpp-tmp`);
  await fs.writeFile(temp, bytes);
  try {
    await fs.rename(temp, filePath);
  } catch (err) {
    await fs.rm(temp, { force: true });
    err.path = filePath;
    throw err;
  }
}

async function writeDocument(doc, filePath, bytes) {
  const other = findOpenDoc(filePath);
  if (other && other !== doc) {
    throw new Error(`"${path.basename(filePath)}" is open in another tab. Close that tab first, or save under a different name.`);
  }
  doc.writing = true; // checkFiles looks away until the new state is known
  try {
    await writeFileSafely(filePath, bytes);
    doc.disk = diskState(await fs.stat(filePath), bytes);
  } finally {
    doc.writing = false;
  }
  doc.missing = 0;
  doc.change = null; // saving replaced whatever another program had written
  doc.filePath = filePath;
  doc.untitled = null;
  doc.dirty = false;
  updateTitle();
  sessionChanged();
  app.addRecentDocument(filePath);
  return docInfo(doc);
}

async function askSavePath(title, defaultPath) {
  const { canceled, filePath } = await dialog.showSaveDialog(win, { title, defaultPath, filters: PDF_FILTERS });
  if (canceled || !filePath) return null;
  return PDF_FILE.test(filePath) ? filePath : `${filePath}.pdf`;
}

async function saveAs(doc, bytes) {
  const filePath = await askSavePath(
    'Save PDF',
    doc.filePath ?? path.join(app.getPath('documents'), `${docName(doc)}.pdf`),
  );
  return filePath ? writeDocument(doc, filePath, bytes) : null;
}

const toBuffer = (bytes) => (bytes instanceof Uint8Array ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null);

function isSafeExternalUrl(url) {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function filesFromArgs(argv, cwd) {
  // Packaged: [exe, ...args]. Development (`electron .`): [electron, appPath, ...args].
  const args = argv.slice(app.isPackaged ? 1 : 2);
  return args.filter((arg) => !arg.startsWith('-') && PDF_FILE.test(arg)).map((arg) => path.resolve(cwd, arg));
}

function openInWindow(filePaths) {
  if (win && rendererReady) {
    if (win.isMinimized()) win.restore();
    win.focus();
    win.webContents.send('app:open-paths', filePaths);
  } else {
    pendingOpenPaths.push(...filePaths);
    if (!win && app.isReady()) createWindow();
  }
}

// ---------------------------------------------------------------------------
// IPC: every handler only answers our own window.

function describeError(err) {
  const target = err?.path ? `"${path.basename(err.path)}"` : 'The file';
  switch (err?.code) {
    case 'EBUSY':
    case 'EPERM':
      return `${target} is open in another program or is read-only. Close it there and try again.`;
    case 'EACCES':
      return `You don't have permission to use ${target}.`;
    case 'ENOENT':
      return `${target} doesn't exist any more.`;
    default:
      return err?.message ?? String(err);
  }
}

const isFromWindow = (event) => Boolean(win) && event.sender === win.webContents;

function handle(channel, fn, failMessage) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isFromWindow(event)) return null;
    try {
      return await fn(...args);
    } catch (err) {
      await dialog.showMessageBox(win, { type: 'error', message: failMessage ?? 'Something went wrong.', detail: describeError(err) });
      return null;
    }
  });
}

function on(channel, fn) {
  ipcMain.on(channel, (event, ...args) => {
    if (isFromWindow(event)) fn(...args);
  });
}

// The page has loaded: it starts with no tabs, then opens whatever is waiting.
// The files open last time (or before a reload) stay the session's until it
// has opened them again (session:restore).
handle('app:ready', async () => {
  docs.clear();
  tabOrder = [];
  activeId = null;
  restoring = true;
  rendererReady = true;
  updateTitle();
  return pendingOpenPaths.splice(0);
});

// The files that were open, opened again, without an error box for those that
// can't be: they go to Recently Closed instead, to try again later (a drive
// not there yet). { opened (as openPaths), active (the id of the tab that was
// on screen), missing (their names) }.
handle('session:restore', async () => {
  const opened = [];
  const missing = [];
  try {
    for (const filePath of session.open) {
      try {
        opened.push(await loadDocument(filePath));
      } catch {
        missing.push(filePath);
      }
    }
  } finally {
    restoring = false;
  }
  const active = session.active ? findOpenDoc(session.active) : null;
  session.closed = [...missing, ...session.closed];
  sessionChanged();
  return { opened, active: active?.id ?? null, missing: missing.map((filePath) => path.basename(filePath)) };
});

// The tabs' order (the page's tabs, by id): the order they open in next time.
on('doc:tab-order', (ids) => {
  if (!Array.isArray(ids)) return;
  tabOrder = ids.filter((id) => docs.has(id));
  sessionChanged();
});

const activeFolder = () => {
  const active = docs.get(activeId);
  return active?.filePath ? path.dirname(active.filePath) : undefined;
};

handle('file:open-dialog', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Open PDF files',
    defaultPath: activeFolder(),
    filters: PDF_FILTERS,
    properties: ['openFile', 'multiSelections'],
  });
  if (canceled || filePaths.length === 0) return [];
  return openPaths(filePaths);
});

const toPaths = (targets) => {
  if (!Array.isArray(targets)) return [];
  const filePaths = targets
    .filter((target) => typeof target === 'string' && target !== '')
    .map((target) => (target.startsWith('file:') ? fileURLToPath(target) : target));
  const relative = filePaths.find((filePath) => !path.isAbsolute(filePath));
  if (relative) throw new Error(`Expected an absolute path, got "${relative}".`);
  return filePaths;
};

handle('file:open-paths', async (targets) => openPaths(toPaths(targets)), 'The file could not be opened.');

// Files to add to a document (PDFs to combine, pictures): their bytes, not new tabs.
async function readForAdding(filePaths, kind) {
  const files = [];
  const failures = [];
  for (const filePath of filePaths) {
    try {
      if (kind === 'image' && !IMAGE_FILE.test(filePath)) throw new Error(`"${path.basename(filePath)}" is not a picture PDF++ can add.`);
      files.push({ name: path.basename(filePath), filePath, bytes: await readFile(filePath, kind) });
    } catch (err) {
      failures.push(err);
    }
  }
  await reportFailures(failures, 'The file could not be added.', 'files could not be added.');
  return files;
}

handle('file:pick', async (kind) => {
  if (kind !== 'pdf' && kind !== 'image') return [];
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: kind === 'pdf' ? 'Add PDF files' : 'Add pictures',
    defaultPath: activeFolder(),
    filters: kind === 'pdf' ? PDF_FILTERS : IMAGE_FILTERS,
    properties: ['openFile', 'multiSelections'],
  });
  if (canceled || filePaths.length === 0) return [];
  return readForAdding(filePaths, kind);
});

// Files dropped onto the sidebar or a page.
handle('file:read-paths', async (targets, kind) => {
  if (kind !== 'pdf' && kind !== 'image') return [];
  return readForAdding(toPaths(targets), kind);
});

handle('file:save', async (id, bytes) => {
  const data = toBuffer(bytes);
  if (!data) return null;
  const doc = getDoc(id);
  return doc.filePath ? writeDocument(doc, doc.filePath, data) : saveAs(doc, data);
}, 'The file could not be saved.');

handle('file:save-as', async (id, bytes) => {
  const data = toBuffer(bytes);
  return data ? saveAs(getDoc(id), data) : null;
}, 'The file could not be saved.');

// Some pages saved as a PDF of their own; the tab stays as it is.
handle('file:save-copy', async (id, bytes, suffix) => {
  const data = toBuffer(bytes);
  if (!data) return null;
  const doc = getDoc(id);
  const base = doc.filePath ? path.basename(doc.filePath, path.extname(doc.filePath)) : docName(doc);
  const folder = doc.filePath ? path.dirname(doc.filePath) : app.getPath('documents');
  const filePath = await askSavePath('Save pages as PDF', path.join(folder, `${base} ${String(suffix ?? 'pages').slice(0, 60)}.pdf`));
  if (!filePath) return null;
  if (findOpenDoc(filePath)) throw new Error(`"${path.basename(filePath)}" is open in a tab. Choose another name.`);
  await writeFileSafely(filePath, data);
  return { filePath, name: path.basename(filePath) };
}, 'The pages could not be saved.');

handle('doc:new', async () => docInfo(createDoc({ untitled: nextUntitledNumber() })));

handle('doc:confirm-unsaved', async (ids) => {
  const names = (Array.isArray(ids) ? ids : []).map((id) => docName(getDoc(id)));
  if (names.length === 0) return 'discard';
  const several = names.length > 1;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [several ? 'Save All' : 'Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    message: several ? `Save changes to ${names.length} documents?` : `Save changes to ${names[0]}?`,
    detail: several
      ? `${names.join('\n')}\n\nYour changes will be lost if you don't save them.`
      : "Your changes will be lost if you don't save them.",
  });
  return ['save', 'discard', 'cancel'][response];
});

// A file open here was changed by another program (checkFiles). digest says
// which version the question is about: if the file has changed again since,
// or PDF++ has saved over it, there's nothing to ask ('stale').
handle('doc:confirm-reload', async (id, digest) => {
  const doc = getDoc(id);
  if (doc.disk?.digest !== digest) return 'stale';
  const { response } = await dialog.showMessageBox(win, {
    type: doc.dirty ? 'warning' : 'question',
    buttons: ['Reload', doc.dirty ? 'Keep My Changes' : "Don't Reload"],
    defaultId: doc.dirty ? 1 : 0,
    cancelId: 1,
    noLink: true,
    message: `${docName(doc)} was changed by another program. Reload it?`,
    detail: doc.dirty
      ? 'Reloading replaces your unsaved changes with the new version of the file.'
      : 'PDF++ will show the new version of the file.',
  });
  return response === 0 ? 'reload' : 'keep';
});

// A message box for the page: { type, message, detail, buttons } -> index.
handle('dialog:message', async (options) => {
  const { type = 'info', message = '', detail, buttons = ['OK'] } = options ?? {};
  const { response } = await dialog.showMessageBox(win, { type, message: String(message), detail, buttons, noLink: true });
  return response;
});

// failed: the page couldn't read the file as a PDF, so it never got a tab.
on('doc:close', (id, failed) => {
  const doc = docs.get(id);
  docs.delete(id);
  if (activeId === id) activeId = null;
  if (doc?.filePath && !failed) session.closed.unshift(doc.filePath);
  else if (doc?.filePath) forgetClosed(doc.filePath);
  updateTitle();
  sessionChanged();
});

on('doc:activate', (id) => {
  if (!docs.has(id)) return;
  activeId = id;
  updateTitle();
  sessionChanged();
});

on('doc:set-dirty', (id, dirty) => {
  const doc = docs.get(id);
  if (!doc) return;
  doc.dirty = Boolean(dirty);
  updateTitle();
});

on('window:close', () => {
  allowClose = true;
  win?.close();
});

on('shell:open-external', (url) => {
  if (isSafeExternalUrl(url)) shell.openExternal(url);
});

on('shell:show-file', (filePath) => {
  if (typeof filePath === 'string' && path.isAbsolute(filePath)) shell.showItemInFolder(filePath);
});

// Text added to pages is set in one of these, embedded in the saved PDF. Sans
// comes with the app (Liberation Sans, from pdf.js); serif and mono are
// Windows' own Times New Roman and Courier New.
const SYSTEM_FONTS = {
  // regular, bold, italic, bold italic
  serif: ['times.ttf', 'timesbd.ttf', 'timesi.ttf', 'timesbi.ttf'],
  mono: ['cour.ttf', 'courbd.ttf', 'couri.ttf', 'courbi.ttf'],
};

// null if missing: saving then says which font (one message, not two).
handle('font:system', async (family, bold, italic) => {
  const files = SYSTEM_FONTS[family];
  if (!files) return null;
  const folder = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts');
  return fs.readFile(path.join(folder, files[(bold ? 1 : 0) + (italic ? 2 : 0)])).catch(() => null);
});

// The thumbnails' right-click menu: the page decides what applies.
on('pages:menu', (x, y, state) => {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !state) return;
  const send = menuAction;
  const count = Number(state.count) || 0;
  const pages = count > 1 ? `${count} Pages` : 'Page';
  const items = [
    { label: 'Rotate &Left', click: send('pages:rotate-left'), enabled: count > 0 },
    { label: 'Rotate &Right', click: send('pages:rotate-right'), enabled: count > 0 },
    { type: 'separator' },
    { label: `&Duplicate ${pages}`, click: send('pages:duplicate'), enabled: count > 0 },
    { label: `&Save ${pages} As…`, click: send('pages:extract'), enabled: count > 0 },
    { label: `D&elete ${pages}`, click: send('pages:delete'), enabled: count > 0 },
    { type: 'separator' },
    { label: 'Add &PDF After…', click: send('insert:pdf') },
    { label: 'Add P&ictures After…', click: send('insert:pictures') },
    { label: 'Add &Blank Page After', click: send('insert:blank') },
  ];
  const zoom = win.webContents.getZoomFactor();
  Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(x * zoom), y: Math.round(y * zoom) });
});

// Print: the page has put the document's pages in its print sheets (print.js;
// styles.css shows only those); the system dialog picks the printer.
handle('doc:print', () =>
  new Promise((resolve, reject) => {
    win.webContents.print({ printBackground: true }, (success, failureReason) => {
      if (success || failureReason === 'Print job canceled') resolve(success);
      else reject(new Error(failureReason));
    });
  }),
'The document could not be printed.');

// Read aloud: the renderer sends the text a piece at a time (src/tts.js asks
// the chosen service) and plays the MP3s it gets back.
handle('tts:speak', async (text, options) => {
  if (typeof text !== 'string' || !text.trim()) return null;
  const { speed, script } = options && typeof options === 'object' ? options : {};
  return tts.speak(text, { speed: Number(speed), script: typeof script === 'string' ? script : null });
}, "The document couldn't be read aloud.");

on('tts:stop', () => tts.stop());

// Read Aloud Settings: the dialog is in the page; the values are kept here.
handle('tts:settings', () => tts.describe());
handle('tts:update-settings', (patch) => tts.update(patch), "The settings couldn't be saved.");
handle('tts:check', () => tts.check());

// Summaries: the page sends the text and a number of its own for the run;
// src/summarize.js asks the chosen model, and the summary comes back a piece
// at a time (summary:delta, or summary:restart to begin again). Failures
// come back as { ok: false, error } for the page to show beside the summary.
ipcMain.handle('summary:run', async (event, runId, text, options) => {
  if (!isFromWindow(event) || !Number.isInteger(runId) || typeof text !== 'string') return null;
  const page = event.sender;
  const send = (...args) => {
    if (!page.isDestroyed()) page.send(...args);
  };
  const { name, part, instructions } = options && typeof options === 'object' ? options : {};
  try {
    const result = await summary.summarize(
      text,
      {
        id: runId,
        name: typeof name === 'string' ? name : 'Untitled',
        part: Boolean(part),
        instructions: typeof instructions === 'string' ? instructions : '',
      },
      (delta) => send('summary:delta', runId, delta),
      () => send('summary:restart', runId),
    );
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, cancelled: Boolean(err.cancelled), error: err.message ?? String(err), action: err.action ?? null };
  }
});

// Stops one run (its number), or every run.
on('summary:stop', (runId) => summary.stop(Number.isInteger(runId) ? runId : undefined));

// Would a summary of text now be made as the one kept was? (stamps to compare)
handle('summary:stamp', (text, options) =>
  typeof text === 'string' ? summary.stamp(text, { part: Boolean(options?.part), instructions: typeof options?.instructions === 'string' ? options.instructions : '' }) : null,
);

// Each document's instructions and last summary, by its path (src/summary-store.js).
const storablePath = (filePath) => typeof filePath === 'string' && filePath.length < 4096 && path.isAbsolute(filePath);
handle('summary:kept', (filePath) => (storablePath(filePath) ? summaryStore.get(filePath) : null));
handle('summary:keep', (filePath, patch) => (storablePath(filePath) ? summaryStore.set(filePath, patch) : null), "The summary couldn't be kept.");

// Summary Settings: the dialog is in the page; the values are kept here.
handle('summary:settings', () => summary.describe());
handle('summary:update-settings', (patch) => summary.update(patch), "The settings couldn't be saved.");
handle('summary:check', () => summary.check());
// ChatGPT: waits for the browser (up to 5 minutes), then brings PDF++ back.
handle('summary:sign-in', async (provider, options) => {
  const result = await summary.signIn(provider, { another: Boolean(options?.another) });
  if (provider === 'chatgpt' && result.good && win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  return result;
});
on('summary:cancel-sign-in', () => summary.cancelSignIn());
handle('summary:sign-out', (provider) => summary.signOut(provider), "Couldn't sign out.");
on('summary:welcomed', () => summary.markWelcomed());

// The page's right-click menus. app.js says which of these items, in what
// order ('-' between groups), and which are greyed out. The editing ones act
// where the focus is, as in the Edit menu; the others go back to the page as
// commands.
const CONTEXT_ITEMS = {
  undo: { role: 'undo', label: '&Undo' },
  redo: { role: 'redo', label: '&Redo' },
  cut: { role: 'cut', label: 'Cu&t' },
  copy: { role: 'copy', label: '&Copy' },
  paste: { role: 'paste', label: '&Paste' },
  'select-all': { role: 'selectAll', label: 'Select &All' },
  'context:copy': { label: '&Copy' }, // the text selected on the pages, which only the page knows
  'context:select-text': { label: 'Select &All Text' }, // the document's
  'context:select-summary': { label: 'Select &All' }, // the summary's
  'context:edit-line': { label: '&Edit This Line' }, // of the PDF's own text
  'item:edit': { label: '&Edit Text' },
  'item:delete': { label: '&Delete' }, // something added to the page
  'context:read-from-here': { label: 'Read &from Here' },
  'context:read-selection': { label: 'Read &Selection Aloud' },
  'reading:pause': { label: 'Pause Rea&ding' },
  'reading:resume': { label: 'Resume Rea&ding' },
  'reading:stop': { label: 'St&op Reading' },
  'read-settings': { label: 'Read Aloud Setti&ngs…' },
  'context:summarize-document': { label: 'Summari&ze Document' },
  'context:summarize-selection': { label: 'Summari&ze Selection' },
  // On a tab.
  'tab:close': { label: '&Close' },
  'tab:close-others': { label: 'Close &Others' },
  'tab:close-left': { label: 'Close Tabs to the &Left' },
  'tab:close-right': { label: 'Close Tabs to the &Right' },
  'tab:close-saved': { label: 'Close All &Saved' },
  'tab:close-all': { label: 'Close &All' },
};

on('context:menu', async (x, y, menu) => {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(menu?.items)) return;
  const disabled = new Set(Array.isArray(menu.disabled) ? menu.disabled : []);
  // Paste is greyed out with no text to paste (if the clipboard can be read).
  const canPaste = !menu.items.includes('paste') || (await clipboard.readText().catch(() => 'unknown')) !== '';
  if (!win) return;
  const template = [];
  for (const id of menu.items) {
    if (id === '-') {
      if (template.length && template.at(-1).type !== 'separator') template.push({ type: 'separator' });
      continue;
    }
    const item = Object.hasOwn(CONTEXT_ITEMS, id) ? CONTEXT_ITEMS[id] : null;
    if (!item) continue;
    const enabled = !disabled.has(id) && (id !== 'paste' || canPaste);
    template.push(item.role ? { ...item, enabled } : { ...item, enabled, click: menuAction(id) });
  }
  if (template.at(-1)?.type === 'separator') template.pop();
  if (!template.length) return;
  const zoom = win.webContents.getZoomFactor(); // page px -> window px
  Menu.buildFromTemplate(template).popup({ window: win, x: Math.round(x * zoom), y: Math.round(y * zoom) });
});

// ---------------------------------------------------------------------------
// Open files changed by other programs
//
// Every second, and whenever the window gets the focus, each open file's size
// and time are compared with what PDF++ last read or wrote. If they differ, the
// file is read again, and new contents go to the page, which asks whether to
// reload: only while the window has the focus, never over another program.
// A file gone for two checks in a row (not just replaced by a program saving
// it) is reported as missing; the page then treats the tab as unsaved.

const CHECK_INTERVAL = 1000; // ms
let checking = false;

async function checkFile(doc) {
  if (!doc.filePath || doc.writing) return;
  const { filePath } = doc;
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') return; // out of reach for now: try again later
    doc.missing += 1;
    if (doc.missing === 2) win?.webContents.send('doc:disk-presence', doc.id, false);
    return;
  }
  const wasMissing = doc.missing >= 2;
  doc.missing = 0;
  const known = doc.disk;
  if (!wasMissing && known && stat.mtimeMs === known.mtimeMs && stat.size === known.size) return;
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return;
  let data;
  try {
    data = await fs.readFile(filePath);
  } catch {
    return; // being written, or locked: the next check reads it
  }
  if (doc.writing || doc.filePath !== filePath || !docs.has(doc.id)) return;
  doc.disk = diskState(stat, data);
  if (wasMissing) win?.webContents.send('doc:disk-presence', doc.id, true);
  if (doc.disk.digest === known?.digest) return; // only touched, or PDF++'s own save
  if (!looksLikePdf(data)) return; // half written; the rest is another change
  doc.change = { ...docInfo(doc), bytes: data, digest: doc.disk.digest };
}

async function checkFiles() {
  if (checking || !win || !rendererReady) return;
  checking = true;
  try {
    for (const doc of [...docs.values()]) await checkFile(doc);
    if (!win?.isFocused()) return;
    for (const doc of docs.values()) {
      if (!doc.change) continue;
      win.webContents.send('doc:changed-on-disk', doc.change);
      doc.change = null;
    }
  } finally {
    checking = false;
  }
}

// ---------------------------------------------------------------------------
// Session: the files open when PDF++ closes open again at the next start, the
// tab that was on screen on screen again. The files whose tabs were closed
// are in File > Recently Closed, the last closed first (Ctrl+Shift+T reopens
// it). Kept in session.json in the app's data folder.

const MAX_CLOSED = 10;
const sessionFile = () => path.join(app.getPath('userData'), 'session.json');
// open: paths in the tabs' order; active: the one on screen; closed: paths.
const session = { open: [], active: null, closed: [] };
let restoring = true; // from app:ready to session:restore: the open files stay as they were
let sessionTimer = 0;
let menuClosed = null; // the Recently Closed list the menu was built with
let menuTimer = 0;

function uniquePaths(paths) {
  const seen = new Set();
  return paths.filter((p) => !seen.has(pathKey(p)) && seen.add(pathKey(p)));
}

function loadSession() {
  let saved;
  try {
    saved = JSON.parse(fsSync.readFileSync(sessionFile(), 'utf8'));
  } catch {
    return; // none yet
  }
  const paths = (list) => (Array.isArray(list) ? uniquePaths(list.filter((p) => typeof p === 'string' && path.isAbsolute(p))) : []);
  session.open = paths(saved?.open);
  session.active = typeof saved?.active === 'string' ? saved.active : null;
  session.closed = paths(saved?.closed).slice(0, MAX_CLOSED);
}

// Whole or not at all: a crash while writing leaves the last one.
function writeSession() {
  clearTimeout(sessionTimer);
  sessionTimer = 0;
  const file = sessionFile();
  try {
    fsSync.mkdirSync(path.dirname(file), { recursive: true });
    fsSync.writeFileSync(`${file}.tmp`, JSON.stringify(session, null, 2));
    fsSync.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error('Could not save the session:', err);
  }
}

// Tabs opened, closed, moved, switched or saved under a new name: the session
// is brought up to date and written a moment later. The menu is built again
// when Recently Closed has changed.
function sessionChanged() {
  if (!restoring) {
    // The tabs in their order, then files just opened that aren't tabs yet.
    const ids = [...tabOrder, ...[...docs.keys()].filter((id) => !tabOrder.includes(id))];
    session.open = uniquePaths(ids.map((id) => docs.get(id)?.filePath).filter(Boolean));
    session.active = docs.get(activeId)?.filePath ?? null;
  }
  session.closed = uniquePaths(session.closed.filter((p) => !findOpenDoc(p))).slice(0, MAX_CLOSED);
  // Once for a run of changes (Close All Tabs closes them one by one).
  if (session.closed.join('\n') !== menuClosed && !menuTimer) {
    menuTimer = setTimeout(() => {
      menuTimer = 0;
      buildMenu();
    }, 30);
  }
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(writeSession, 500);
}

function forgetClosed(filePath) {
  const key = pathKey(filePath);
  if (!session.closed.some((p) => pathKey(p) === key)) return;
  session.closed = session.closed.filter((p) => pathKey(p) !== key);
  sessionChanged();
}

// File > Recently Closed: numbered, the last closed first. Two files of the
// same name show their folders, as their tabs did.
function recentlyClosedItems() {
  const { closed } = session;
  menuClosed = closed.join('\n');
  const names = closed.map((p) => path.basename(p));
  const files = closed.map((filePath, i) => {
    const shared = names.filter((name) => name.toLowerCase() === names[i].toLowerCase()).length > 1;
    const label = (shared ? `${names[i]} (${path.basename(path.dirname(filePath))})` : names[i]).replace(/&/g, '&&');
    return { label: i < 9 ? `&${i + 1}  ${label}` : label, click: () => openInWindow([filePath]) };
  });
  const reopen = {
    label: '&Reopen Closed Tab',
    accelerator: 'CmdOrCtrl+Shift+T',
    enabled: files.length > 0,
    click: () => session.closed[0] && openInWindow([session.closed[0]]),
  };
  if (!files.length) return [reopen, { type: 'separator' }, { label: 'No closed tabs yet', enabled: false }];
  const clear = {
    label: 'Clear &List',
    click: () => {
      session.closed = [];
      sessionChanged();
    },
  };
  return [reopen, { type: 'separator' }, ...files, { type: 'separator' }, clear];
}

// ---------------------------------------------------------------------------
// Theme: 'system' (as Windows), 'light' or 'dark', kept in theme.json.

const THEMES = ['system', 'light', 'dark'];
const DESK = { light: '#e9ebee', dark: '#14161a' }; // styles.css --desk
const themeFile = () => path.join(app.getPath('userData'), 'theme.json');
const windowColor = () => (nativeTheme.shouldUseDarkColors ? DESK.dark : DESK.light);

function loadTheme() {
  try {
    const { theme } = JSON.parse(fsSync.readFileSync(themeFile(), 'utf8'));
    if (THEMES.includes(theme)) nativeTheme.themeSource = theme;
  } catch {
    /* none chosen yet: as Windows */
  }
}

function setTheme(theme) {
  if (!THEMES.includes(theme)) return nativeTheme.themeSource;
  nativeTheme.themeSource = theme;
  const item = Menu.getApplicationMenu()?.getMenuItemById(`theme-${theme}`);
  if (item) item.checked = true;
  fs.writeFile(themeFile(), JSON.stringify({ theme })).catch((err) => console.error('Could not save the theme:', err));
  return theme;
}

// The toolbar's button: the other one of light and dark; back to following
// Windows if that is what Windows shows.
function toggleTheme() {
  const dark = !nativeTheme.shouldUseDarkColors;
  nativeTheme.themeSource = 'system';
  const windowsDark = nativeTheme.shouldUseDarkColors;
  return setTheme(dark === windowsDark ? 'system' : dark ? 'dark' : 'light');
}

handle('theme:toggle', toggleTheme);

// ---------------------------------------------------------------------------
// Updates: the status bar says when there is a newer PDF++ (update.js).

const updates = createUpdates({
  current: app.getVersion(),
  file: () => path.join(app.getPath('userData'), 'update.json'),
  fetch: (url, init) => fetch(url, init),
});
const UPDATE_FIRST = 5000; // after the start, so as not to slow it
const UPDATE_INTERVAL = 6 * 60 * 60 * 1000; // asks once a day at most

const showUpdate = (version) => win?.webContents.send('update:available', version);

async function lookForUpdate() {
  const version = await updates.look();
  if (version) showUpdate(version);
}

handle('update:notice', () => updates.notice());
on('update:get', () => shell.openExternal(DOWNLOAD_PAGE));
on('update:skip', (version) => updates.skip(version));

function setAutoUpdate(auto) {
  updates.setAuto(auto);
  if (auto) lookForUpdate();
  else showUpdate(null);
}

// Help > Check for Updates: always answers.
async function checkForUpdates() {
  const box = (options) => dialog.showMessageBox(win, { title: APP_NAME, noLink: true, ...options });
  let found;
  try {
    found = await updates.check();
  } catch (err) {
    console.error('Could not check for updates:', err);
    if (!win) return;
    await box({ type: 'warning', message: "Couldn't check for updates.", detail: 'Check the internet connection and try again.', buttons: ['OK'] });
    return;
  }
  if (!win) return;
  if (!found.newer) {
    await box({ type: 'info', message: `You have the latest version, ${app.getVersion()}.`, buttons: ['OK'] });
    return;
  }
  const { response } = await box({
    type: 'info',
    message: `${APP_NAME} ${found.latest} is available.`,
    detail: `You have ${app.getVersion()}. The download page opens in your browser. Close ${APP_NAME} before you install the new version.`,
    buttons: ['Open Download Page', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) shell.openExternal(DOWNLOAD_PAGE);
}

// ---------------------------------------------------------------------------
// Window and menu

async function serveAppFile(request) {
  const url = new URL(request.url);
  if (url.host !== 'pdfpp') return new Response('Not found', { status: 404 });
  const file = path.normalize(path.join(APP_ROOT, decodeURIComponent(url.pathname)));
  if (!file.startsWith(APP_ROOT + path.sep)) return new Response('Not found', { status: 404 });
  try {
    const data = await fs.readFile(file);
    return new Response(data, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: APP_NAME,
    icon: app.isPackaged ? undefined : path.join(__dirname, '..', 'build', 'icon.png'),
    show: false,
    backgroundColor: windowColor(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  updateTitle();
  win.on('page-title-updated', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.show());

  // Unsaved changes: the page asks, saves if needed, then calls window:close.
  win.on('close', (event) => {
    if (allowClose || ![...docs.values()].some((doc) => doc.dirty)) return;
    event.preventDefault();
    quitAfterClose = quitting;
    quitting = false;
    win.webContents.send('app:request-close');
  });

  win.on('query-session-end', (event) => {
    if (![...docs.values()].some((doc) => doc.dirty)) return;
    event.preventDefault();
    win.webContents.send('app:request-close');
  });

  // Back in the window: look at the files now, and ask about any changed.
  win.on('focus', () => checkFiles());

  // Ctrl+wheel: the page zooms the document in its own steps.
  let lastWheelZoom = 0;
  win.webContents.on('zoom-changed', (_event, direction) => {
    if (Date.now() - lastWheelZoom < 120) return;
    lastWheelZoom = Date.now();
    win.webContents.send('menu', direction === 'in' ? 'zoom:in' : 'zoom:out');
  });

  win.on('closed', () => {
    win = null;
    rendererReady = false;
    allowClose = false;
    if (quitAfterClose) app.quit();
  });

  // Links in documents and the page never navigate the window.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('did-start-loading', () => {
    rendererReady = false;
    tts.stop(); // a reload ends any reading aloud
    summary.stop(); // and any summary on its way
  });

  win.loadURL(`${APP_ORIGIN}/src/renderer/index.html`);
}

let thumbsShown = true;
const menuAction = (action) => () => win?.webContents.send('menu', action);

function buildMenu() {
  const send = menuAction;
  const systemName = process.platform === 'win32' ? 'Windows' : isMac ? 'macOS' : 'System';
  // Keys the page handles itself (it must decide whether text is being typed):
  // the menu only shows them.
  const shown = (accelerator) => ({ accelerator, registerAccelerator: false });

  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '&File',
      submenu: [
        { label: '&New', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: '&Open…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Recentl&y Closed', submenu: recentlyClosedItems() },
        { type: 'separator' },
        { label: '&Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save &As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { label: 'Save Selected &Pages As…', click: send('pages:extract') },
        { type: 'separator' },
        { label: 'P&rint…', accelerator: 'CmdOrCtrl+P', click: send('print') },
        // Starts reading the active tab aloud, or stops the reading.
        { label: 'Read Alou&d', accelerator: 'CmdOrCtrl+Shift+U', click: send('read-aloud') },
        { label: 'Read Aloud Se&ttings…', click: send('read-settings') },
        { type: 'separator' },
        // Summarizes the selection, or else the active tab, in a panel beside it.
        { label: 'Sum&marize', accelerator: 'CmdOrCtrl+Shift+M', click: send('summarize') },
        { label: 'Summary &Instructions…', click: send('summary-instructions') },
        { label: 'S&ummary Settings…', click: send('summary-settings') },
        { type: 'separator' },
        { label: '&Close Tab', accelerator: 'CmdOrCtrl+W', click: send('close-tab') },
        { label: 'Close A&ll Tabs', accelerator: 'CmdOrCtrl+Shift+W', click: send('close-all') },
        { type: 'separator' },
        isMac ? { role: 'close', accelerator: 'Cmd+Alt+W' } : { role: 'quit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { label: '&Undo', ...shown('CmdOrCtrl+Z'), click: send('undo') },
        { label: '&Redo', ...shown('CmdOrCtrl+Y'), click: send('redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { label: '&Delete', ...shown('Delete'), click: send('delete') },
        { type: 'separator' },
        { label: '&Find…', ...shown('CmdOrCtrl+F'), click: send('find') },
        { label: 'Rep&lace…', ...shown('CmdOrCtrl+H'), click: send('replace') },
        { label: 'Find &Next', ...shown('F3'), click: send('find:next') },
        { label: 'Find Pre&vious', ...shown('Shift+F3'), click: send('find:previous') },
        { type: 'separator' },
        { label: '&Edit Text of the PDF', ...shown('E'), click: send('tool:edit') },
        { type: 'separator' },
        { label: 'Select All &Pages', ...shown('CmdOrCtrl+A'), click: send('pages:select-all') },
      ],
    },
    {
      label: '&Insert',
      submenu: [
        { label: '&Text', ...shown('T'), click: send('tool:text') },
        { label: '&Picture…', click: send('insert:picture') },
        { label: '&Highlight', ...shown('H'), click: send('tool:highlight') },
        { label: '&Cover (White Box)', ...shown('B'), click: send('tool:cover') },
        { label: '&Drawing', ...shown('D'), click: send('tool:pen') },
        { type: 'separator' },
        { label: 'P&DF After This Page…', click: send('insert:pdf') },
        { label: 'Pictures as P&ages…', click: send('insert:pictures') },
        { label: '&Blank Page', click: send('insert:blank') },
      ],
    },
    {
      label: '&Pages',
      submenu: [
        { label: 'Rotate &Left', ...shown('CmdOrCtrl+L'), click: send('pages:rotate-left') },
        { label: 'Rotate &Right', ...shown('CmdOrCtrl+R'), click: send('pages:rotate-right') },
        { type: 'separator' },
        { label: '&Duplicate', click: send('pages:duplicate') },
        { label: 'Move &Up', ...shown('Alt+Up'), click: send('pages:move-up') },
        { label: 'Move Do&wn', ...shown('Alt+Down'), click: send('pages:move-down') },
        { type: 'separator' },
        { label: 'D&elete', click: send('pages:delete') },
      ],
    },
    {
      label: '&View',
      submenu: [
        { id: 'view-thumbs', label: '&Page Thumbnails', type: 'checkbox', checked: thumbsShown, ...shown('F4'), click: send('view:thumbs') },
        { type: 'separator' },
        { label: 'Ne&xt Tab', ...shown('Ctrl+Tab'), click: send('tab:next') },
        { label: 'Pre&vious Tab', ...shown('Ctrl+Shift+Tab'), click: send('tab:previous') },
        { type: 'separator' },
        { label: 'Zoom &In', ...shown('CmdOrCtrl+Plus'), click: send('zoom:in') },
        { label: 'Zoom &Out', ...shown('CmdOrCtrl+-'), click: send('zoom:out') },
        { label: '&Actual Size', ...shown('CmdOrCtrl+0'), click: send('zoom:reset') },
        { label: '&Fit Width', ...shown('CmdOrCtrl+9'), click: send('zoom:fit') },
        { type: 'separator' },
        {
          label: '&Theme',
          submenu: [
            { id: 'theme-system', label: `&Same as ${systemName}`, type: 'radio', click: () => setTheme('system') },
            { id: 'theme-light', label: '&Light', type: 'radio', click: () => setTheme('light') },
            { id: 'theme-dark', label: '&Dark', type: 'radio', click: () => setTheme('dark') },
          ].map((item) => ({ ...item, checked: item.id === `theme-${nativeTheme.themeSource}` })),
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: '&Check for Updates…', click: checkForUpdates },
        { label: 'Check &Automatically', type: 'checkbox', checked: updates.isAuto(), click: (item) => setAutoUpdate(item.checked) },
        { type: 'separator' },
        { label: `Version ${app.getVersion()}`, enabled: false },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

on('view:thumbs', (shownNow) => {
  thumbsShown = Boolean(shownNow); // for the menu, when it's built again
  const item = Menu.getApplicationMenu()?.getMenuItemById('view-thumbs');
  if (item) item.checked = Boolean(shownNow);
});

// ---------------------------------------------------------------------------
// App lifecycle

if (app.isPackaged) app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  pendingOpenPaths.push(...filesFromArgs(process.argv, process.cwd()));

  app.on('second-instance', (_event, argv, cwd) => {
    const filePaths = filesFromArgs(argv, cwd);
    if (filePaths.length) openInWindow(filePaths);
    else if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    openInWindow([filePath]);
  });

  app.on('before-quit', () => {
    quitting = true;
  });

  // The session as it is at the end, if it's still to be written.
  app.on('will-quit', () => {
    if (sessionTimer) writeSession();
    summaryStore.flush(); // instructions or a summary just changed
  });

  app.whenReady().then(() => {
    protocol.handle('app', serveAppFile);
    loadTheme();
    loadSession();
    nativeTheme.on('updated', () => win?.setBackgroundColor(windowColor()));
    buildMenu();
    createWindow();
    setInterval(checkFiles, CHECK_INTERVAL);
    setTimeout(lookForUpdate, UPDATE_FIRST);
    setInterval(lookForUpdate, UPDATE_INTERVAL);
    app.on('activate', () => {
      if (!win) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });
}
