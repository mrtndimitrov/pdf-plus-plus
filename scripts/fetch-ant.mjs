// Puts Anthropic's command-line tool, ant, in vendor\ant for the Windows
// build (npm run dist runs this first; npm run ant on its own). pdf++ runs it
// for the Claude Console sign-in (`ant auth login`) when the person has no ant
// of their own. A pinned release, checked against its SHA-256, so a build
// never takes whatever happens to be newest.
//
// To move to a newer ant: take the version and the SHA-256 of its
// ant_<version>_windows_amd64.zip from
// https://github.com/anthropics/anthropic-cli/releases (each file lists its
// sha256), put them below, and build. ant is Apache-2.0: its LICENSE goes
// along with it.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '2.16.0';
const SHA256 = 'bb99acb711b5f5b71d551b99c3a0b48a9305c0aef36ea71396eec1a111ed6da8';
const ZIP = `ant_${VERSION}_windows_amd64.zip`;
const URL_ = `https://github.com/anthropics/anthropic-cli/releases/download/v${VERSION}/${ZIP}`;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'vendor', 'ant');
const stamp = path.join(dir, 'VERSION');

if (fs.existsSync(path.join(dir, 'ant.exe')) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === VERSION) {
  console.log(`ant ${VERSION} is in vendor\\ant already.`);
  process.exit(0);
}

console.log(`Downloading ant ${VERSION}…`);
const response = await fetch(URL_, { headers: { 'User-Agent': 'pdf-plus-plus-build' } });
if (!response.ok) throw new Error(`${URL_} answered ${response.status}.`);
const zip = Buffer.from(await response.arrayBuffer());
const got = createHash('sha256').update(zip).digest('hex');
if (got !== SHA256) throw new Error(`${ZIP} isn't the expected file (SHA-256 ${got}, expected ${SHA256}). Nothing was changed.`);

// Unpacked in a new, empty folder, then only ant.exe and its licence kept.
const work = path.join(root, 'vendor', `ant-${process.pid}`);
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });
try {
  fs.writeFileSync(path.join(work, ZIP), zip);
  // Windows' own tar reads zip files (Git's tar doesn't).
  execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', ZIP], { cwd: work, stdio: 'inherit' });
  const files = fs.readdirSync(work, { recursive: true }).map(String);
  const find = (pattern) => files.find((f) => pattern.test(path.basename(f)));
  const exe = find(/^ant\.exe$/i);
  const license = find(/^LICENSE(\.md|\.txt)?$/i);
  if (!exe) throw new Error(`${ZIP} has no ant.exe.`);
  if (!license) throw new Error(`${ZIP} has no LICENSE; ant may not be passed on without it.`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(work, exe), path.join(dir, 'ant.exe'));
  fs.copyFileSync(path.join(work, license), path.join(dir, 'LICENSE'));
  const notice = find(/^NOTICE(\.md|\.txt)?$/i);
  if (notice) fs.copyFileSync(path.join(work, notice), path.join(dir, 'NOTICE'));
  fs.writeFileSync(stamp, `${VERSION}\n`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`ant ${VERSION} is in vendor\\ant.`);
