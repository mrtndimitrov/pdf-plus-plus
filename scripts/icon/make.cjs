// Draws the PDF++ icon (draw.html) and writes build/icon.ico (16-256 px, PNG
// entries), build/icon.png (512 px, the window icon when run with npm start)
// and build/icon-sheet.png, every size on light and dark, to look at.
// Run: npm run icon
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const appDir = path.resolve(__dirname, '..', '..');
const sheetDir = path.join(appDir, 'build');
app.setPath('userData', path.join(require('node:os').tmpdir(), 'pdf-plus-plus-icon')); // not a profile of its own in AppData
const font = (rel) => pathToFileURL(path.join(appDir, 'node_modules', rel)).href;
const FONTS = {
  sans: font('pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf'),
};
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

process.on('unhandledRejection', (err) => {
  console.error(err);
  app.exit(1);
});

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { webSecurity: false } });
  await win.loadFile(path.join(__dirname, 'draw.html'));
  await win.webContents.executeJavaScript(`globalThis.FONTS = ${JSON.stringify(FONTS)};`);
  const out = await win.webContents.executeJavaScript(`render(${JSON.stringify([...ICO_SIZES, 512])})`);
  const png = (key) => Buffer.from(out[key].split(',')[1], 'base64');
  const buildDir = path.join(appDir, 'build');
  fs.mkdirSync(buildDir, { recursive: true });
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico(ICO_SIZES.map((size) => ({ size, data: png(size) }))));
  fs.writeFileSync(path.join(buildDir, 'icon.png'), png(512));
  fs.writeFileSync(path.join(sheetDir, 'icon-sheet.png'), png('sheet'));
  console.log('written', buildDir);
  app.quit();
});
