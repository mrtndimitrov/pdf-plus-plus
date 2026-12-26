'use strict';

// Is there a newer PDF++? Asks GitHub for the latest release, at most once a
// day, and only says so: nothing is downloaded or installed. The request
// carries nothing about the person or the version they have.

const fs = require('node:fs/promises');
const fsSync = require('node:fs');

const REPO = 'mrtndimitrov/pdf-plus-plus';
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PAGE = `https://github.com/${REPO}/releases/latest`;
const DAY = 24 * 60 * 60 * 1000;

const VERSION = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

/** '1.2.3' from a release's tag ('v1.2.3'), or null if it isn't one. */
function versionOf(tag) {
  const m = VERSION.exec(String(tag ?? '').trim());
  return m ? `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}` : null;
}

/** Is version a newer than b? */
function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => versionOf(v)?.split('.').map(Number));
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * current: the running version; file(): where the choices are kept;
 * fetch, now: for tests.
 */
function createUpdates({ current, file, fetch, now = Date.now }) {
  // auto: look by itself; checked: when it last got an answer; latest: that
  // answer; skipped: the version the person doesn't want to hear about.
  let state = null;

  function load() {
    if (state) return state;
    let kept = {};
    try {
      kept = JSON.parse(fsSync.readFileSync(file(), 'utf8')) ?? {};
    } catch {
      /* the first time */
    }
    state = {
      auto: kept.auto !== false,
      checked: Number.isFinite(kept.checked) ? kept.checked : 0,
      latest: versionOf(kept.latest),
      skipped: versionOf(kept.skipped),
    };
    return state;
  }

  function change(patch) {
    state = { ...load(), ...patch };
    return fs.writeFile(file(), JSON.stringify(state)).catch((err) => console.error('Could not save the update settings:', err));
  }

  /** Asks GitHub now. Resolves to { latest, newer }; throws if it can't tell. */
  async function check() {
    const res = await fetch(LATEST_API, {
      headers: { 'User-Agent': 'pdf-plus-plus', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`GitHub answered with an error (${res.status}).`);
    const latest = versionOf((await res.json())?.tag_name);
    if (!latest) throw new Error("GitHub's answer has no version in it.");
    await change({ checked: now(), latest });
    return { latest, newer: isNewer(latest, current) };
  }

  /** The newer version to tell the person about, or null. Asks nobody. */
  function notice() {
    const { auto, latest, skipped } = load();
    return auto && latest !== skipped && isNewer(latest, current) ? latest : null;
  }

  /** By itself: asks if that was a day ago or more, and stays quiet if it can't. */
  async function look() {
    const { auto, checked } = load();
    const age = now() - checked;
    if (auto && (age >= DAY || age < 0)) await check().catch(() => {});
    return notice();
  }

  return {
    check,
    look,
    notice,
    skip: (version) => change({ skipped: versionOf(version) }),
    isAuto: () => load().auto,
    setAuto: (auto) => change({ auto: Boolean(auto) }),
  };
}

module.exports = { createUpdates, isNewer, versionOf, DOWNLOAD_PAGE };
