'use strict';

// What PDF++ keeps for each document's summaries, by the file's path: the
// reader's instructions for it ("Instructions for this document" in the
// summary panel) and its last summary. In summaries.json in the app's data
// folder, never in the document; the files changed most recently, up to
// MAX_FILES. The page asks for a document's when it shows it, and sends
// changes as they happen; writes wait a moment, and quitting writes them.

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const MAX_FILES = 200;
const MAX_INSTRUCTIONS = 2_000; // characters (src/summarize.js sends no more)
const MAX_SUMMARY = 200_000;
const MAX_PASSAGE = 50_000; // a passage summarized is kept to summarize again, up to this
const WRITE_DELAY_MS = 300;

const storeFile = () => path.join(app.getPath('userData'), 'summaries.json');

let files = null; // Map: key -> { path, instructions, summary, changed }, the latest changed last
let timer = null;

// Windows paths: one file, however it's spelled.
const keyOf = (filePath) => {
  const full = path.resolve(filePath);
  return process.platform === 'win32' ? full.toLowerCase() : full;
};
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

// A summary as the page sends it, tidied; null if there's none.
function cleanSummary(s) {
  if (!s || typeof s !== 'object' || typeof s.markdown !== 'string' || !s.markdown.trim()) return null;
  const part = Boolean(s.part);
  return {
    markdown: s.markdown.slice(0, MAX_SUMMARY),
    label: text(s.label, 200), // the model's name
    at: Number.isFinite(s.at) ? s.at : Date.now(),
    part, // of a passage, not the whole document
    passage: part && typeof s.passage === 'string' && s.passage.length <= MAX_PASSAGE ? s.passage : '',
    stamp: text(s.stamp, 100), // what it was made from (src/summarize.js, stamp)
    textStamp: text(s.textStamp, 100), // the document's text alone
    instructions: Boolean(s.instructions), // the document's instructions were followed
    plan: Boolean(s.plan), // the ChatGPT plan paid for it
    note: text(s.note, 300),
  };
}

function cleanEntry(filePath, entry) {
  if (!entry || typeof entry !== 'object') return null;
  const instructions = text(entry.instructions, MAX_INSTRUCTIONS);
  const summary = cleanSummary(entry.summary);
  if (!instructions.trim() && !summary) return null;
  return { path: filePath, instructions: instructions.trim() ? instructions : '', summary, changed: Number.isFinite(entry.changed) ? entry.changed : 0 };
}

function load() {
  if (files) return files;
  files = new Map();
  let saved = null;
  try {
    saved = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
  } catch {
    /* none yet, or unreadable: start again */
  }
  const list = Array.isArray(saved?.files) ? saved.files : [];
  const entries = list
    .filter((e) => e && typeof e.path === 'string' && path.isAbsolute(e.path))
    .map((e) => cleanEntry(e.path, e))
    .filter(Boolean)
    .sort((a, b) => a.changed - b.changed);
  for (const entry of entries) files.set(keyOf(entry.path), entry);
  trim();
  return files;
}

function trim() {
  for (const key of files.keys()) {
    if (files.size <= MAX_FILES) break;
    files.delete(key); // the oldest come first
  }
}

function write() {
  clearTimeout(timer);
  timer = null;
  if (!files) return;
  const file = storeFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, files: [...files.values()] }), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error('summaries.json:', err);
  }
}

function queueWrite() {
  clearTimeout(timer);
  timer = setTimeout(write, WRITE_DELAY_MS);
}

/** filePath's { instructions, summary (or null) }. */
function get(filePath) {
  const entry = load().get(keyOf(filePath));
  return { instructions: entry?.instructions ?? '', summary: entry?.summary ? structuredClone(entry.summary) : null };
}

/**
 * Changes filePath's: patch has instructions (a string, '' forgets them)
 * and/or summary (an object, null forgets it). Nothing left: forgotten.
 */
function set(filePath, patch) {
  const all = load();
  const key = keyOf(filePath);
  const was = all.get(key) ?? { instructions: '', summary: null };
  const next = { ...was, changed: Date.now() };
  if (patch && typeof patch === 'object') {
    if (Object.hasOwn(patch, 'instructions')) next.instructions = patch.instructions;
    if (Object.hasOwn(patch, 'summary')) next.summary = patch.summary;
  }
  const entry = cleanEntry(path.resolve(filePath), next);
  all.delete(key); // back in at the end: the latest changed
  if (entry) all.set(key, entry);
  trim();
  queueWrite();
  return get(filePath);
}

// Writes what waits to be written (on quitting).
function flush() {
  if (timer) write();
}

module.exports = { get, set, flush, MAX_INSTRUCTIONS, MAX_PASSAGE };
