'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// The only bridge between the page and the system. The page holds each
// document's pages and edits and builds the PDF bytes; the main process owns
// dialogs, paths and disk access. Tabs are referred to by the id it gave them.
contextBridge.exposeInMainWorld('api', {
  // Call once on load: resets the tab list and returns files waiting to open.
  ready: () => ipcRenderer.invoke('app:ready'),

  // Then: the files open last time, opened again: { opened, active (id),
  // missing (names of those that couldn't be) }.
  restoreSession: () => ipcRenderer.invoke('session:restore'),
  // The tabs' order (document ids), to open them in next time.
  setTabOrder: (ids) => ipcRenderer.send('doc:tab-order', ids),

  // Each returns [{ id, name, filePath, bytes }] (alreadyOpen instead of bytes
  // for a file open in a tab).
  openDialog: () => ipcRenderer.invoke('file:open-dialog'),
  openPaths: (pathsOrFileUrls) => ipcRenderer.invoke('file:open-paths', pathsOrFileUrls),
  newDocument: () => ipcRenderer.invoke('doc:new'),
  // Files to add to a document: kind 'pdf' or 'image' -> [{ name, filePath, bytes }].
  pickFiles: (kind) => ipcRenderer.invoke('file:pick', kind),
  readPaths: (paths, kind) => ipcRenderer.invoke('file:read-paths', paths, kind),

  // Saving: the finished PDF's bytes. null if cancelled or failed (the main
  // process has shown why).
  save: (id, bytes) => ipcRenderer.invoke('file:save', id, bytes),
  saveAs: (id, bytes) => ipcRenderer.invoke('file:save-as', id, bytes),
  saveCopy: (id, bytes, suffix) => ipcRenderer.invoke('file:save-copy', id, bytes, suffix),

  confirmUnsaved: (ids) => ipcRenderer.invoke('doc:confirm-unsaved', ids),
  // A file changed by another program: 'reload', 'keep', or 'stale' (changed again, or saved over).
  confirmReload: (id, digest) => ipcRenderer.invoke('doc:confirm-reload', id, digest),
  print: () => ipcRenderer.invoke('doc:print'),
  // Read aloud: MP3 for a piece of text ({ audio, speed it was made at }), or
  // null. options: { speed, script (the piece's alphabet, which picks the
  // language or voice) }.
  speak: (text, options) => ipcRenderer.invoke('tts:speak', text, options),
  stopSpeaking: () => ipcRenderer.send('tts:stop'),
  // Read Aloud Settings: { settings, providers, languages, models, defaults }.
  readAloudSettings: () => ipcRenderer.invoke('tts:settings'),
  updateReadAloudSettings: (patch) => ipcRenderer.invoke('tts:update-settings', patch),
  // { provider, good, text, lists }: can the chosen service be reached?
  checkReadingService: () => ipcRenderer.invoke('tts:check'),
  // Summaries. summarize(runId, text, { name, part, instructions }) resolves
  // to { ok, text, model, label, note, plan, stamp, textStamp } or
  // { ok: false, error, action, cancelled };
  // on the way, the pieces come through onSummaryDelta(runId, text), and
  // onSummaryRestart(runId) says to forget those so far.
  summarize: (runId, text, options) => ipcRenderer.invoke('summary:run', runId, text, options),
  stopSummary: (runId) => ipcRenderer.send('summary:stop', runId), // no number: every run
  // A document's kept instructions and last summary, by its path:
  // keptSummary(path) -> { instructions, summary }; keepSummary(path, patch).
  keptSummary: (filePath) => ipcRenderer.invoke('summary:kept', filePath),
  keepSummary: (filePath, patch) => ipcRenderer.invoke('summary:keep', filePath, patch),
  // { stamp, textStamp } of a summary of text made now, to compare with a kept one's.
  summaryStamp: (text, options) => ipcRenderer.invoke('summary:stamp', text, options),
  onSummaryDelta: (callback) => subscribe('summary:delta', callback),
  onSummaryRestart: (callback) => subscribe('summary:restart', callback),
  // Summary Settings: { settings, providers, auths, lengths, chatgpt (the
  // sign-in), claude (the Console sign-in), usageUrl }.
  summarySettings: () => ipcRenderer.invoke('summary:settings'),
  updateSummarySettings: (patch) => ipcRenderer.invoke('summary:update-settings', patch),
  // { provider, good, text, lists }: can the chosen model be reached?
  checkSummaryService: () => ipcRenderer.invoke('summary:check'),
  // 'chatgpt' (the browser; resolves when done) or 'claude' (a console window).
  summarySignIn: (provider, options) => ipcRenderer.invoke('summary:sign-in', provider, options),
  cancelSummarySignIn: () => ipcRenderer.send('summary:cancel-sign-in'),
  summarySignOut: (provider) => ipcRenderer.invoke('summary:sign-out', provider),
  // "You're using your ChatGPT plan" has been shown.
  summaryWelcomed: () => ipcRenderer.send('summary:welcomed'),
  message: (options) => ipcRenderer.invoke('dialog:message', options),
  // Windows' Times New Roman ('serif') or Courier New ('mono'), for text saved in them.
  systemFont: (family, bold, italic) => ipcRenderer.invoke('font:system', family, Boolean(bold), Boolean(italic)),
  toggleTheme: () => ipcRenderer.invoke('theme:toggle'),
  showPagesMenu: (x, y, state) => ipcRenderer.send('pages:menu', x, y, state),
  // The right-click menu at (x, y): { items, disabled } (app.js,
  // menuOf). Its commands come back through onMenu.
  showContextMenu: (x, y, menu) => ipcRenderer.send('context:menu', x, y, menu),
  showFile: (filePath) => ipcRenderer.send('shell:show-file', filePath),
  setThumbsShown: (shown) => ipcRenderer.send('view:thumbs', Boolean(shown)),

  activateDocument: (id) => ipcRenderer.send('doc:activate', id),
  // failed: the file turned out not to be readable as a PDF.
  closeDocument: (id, failed) => ipcRenderer.send('doc:close', id, Boolean(failed)),
  setDirty: (id, dirty) => ipcRenderer.send('doc:set-dirty', id, Boolean(dirty)),
  closeWindow: () => ipcRenderer.send('window:close'),
  openExternal: (url) => ipcRenderer.send('shell:open-external', url),

  // Real path of a file dropped onto the window.
  pathForFile: (file) => webUtils.getPathForFile(file),

  // Updates: the newer version to tell about, or null; and when that changes.
  updateNotice: () => ipcRenderer.invoke('update:notice'),
  onUpdate: (callback) => subscribe('update:available', callback),
  getUpdate: () => ipcRenderer.send('update:get'), // its download page, in the browser
  skipUpdate: (version) => ipcRenderer.send('update:skip', version),

  onMenu: (callback) => subscribe('menu', callback),
  onOpenPaths: (callback) => subscribe('app:open-paths', callback),
  onRequestClose: (callback) => subscribe('app:request-close', callback),
  // An open file changed on disk: { id, name, filePath, bytes, digest }.
  onDiskChange: (callback) => subscribe('doc:changed-on-disk', callback),
  // An open file went missing (false) or came back (true).
  onDiskPresence: (callback) => subscribe('doc:disk-presence', callback),
});
