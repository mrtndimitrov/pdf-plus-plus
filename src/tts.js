'use strict';

// Read aloud on the desktop: the shared core (src/shared/read-aloud.js) with
// the settings in read-aloud.json in the app's data folder, the keys
// encrypted for this Windows user (Electron's safeStorage), and the requests
// made from the main process.

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { createReadAloud, SECTIONS } = require('./shared/read-aloud');

const storeFile = () => path.join(app.getPath('userData'), 'read-aloud.json');

// The keys go to the file encrypted, when the system can do it.
function sealed(values) {
  const out = structuredClone(values);
  if (!safeStorage.isEncryptionAvailable()) return out;
  for (const section of SECTIONS) {
    const { key } = out[section];
    if (key) out[section].key = { encrypted: safeStorage.encryptString(key).toString('base64') };
  }
  return out;
}

function unsealed(saved) {
  for (const section of SECTIONS) {
    const key = saved[section]?.key;
    if (!key || typeof key !== 'object') continue;
    try {
      saved[section].key = safeStorage.decryptString(Buffer.from(String(key.encrypted), 'base64'));
    } catch {
      saved[section].key = ''; // encrypted for another user or machine
    }
  }
  return saved;
}

module.exports = createReadAloud({
  settingsName: 'File > Read Aloud Settings',

  async load() {
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
    } catch {
      /* first run, or an unreadable file */
    }
    return { values: saved && typeof saved === 'object' ? unsealed(saved) : {}, migrated: false };
  },

  async save(values) {
    fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
    fs.writeFileSync(storeFile(), JSON.stringify(sealed(values), null, 2), 'utf8');
  },

  fetch: (url, init) => fetch(url, init),
});
