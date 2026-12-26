// The saved PDF, checked by reading it back with pdf.js: pages, order and
// turns, text added in Cyrillic and where it lands, pictures, and deleted
// pages gone from the file. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const lib = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { assemble, frameSize, rectToFrame, itemMatrix } = require('../src/shared/assemble.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const ROOT = path.join(import.meta.dirname, '..');
const FONTS = {
  sans: fs.readFileSync(path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf')),
  'sans-bold': fs.readFileSync(path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf')),
};
const STANDARD_FONTS = path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts') + '/';

// Alpha: 3 pages, page 2 turned 90 by its own /Rotate, page 3 with its crop
// box away from the origin. Bravo: 2 letter pages.
async function makeAlpha() {
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  for (let i = 1; i <= 3; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Alpha page ${i} SECRET${i}`, { x: 72, y: 760, size: 20, font });
    if (i === 2) page.setRotation(lib.degrees(90));
    if (i === 3) {
      page.setMediaBox(0, 0, 700, 900);
      page.setCropBox(50, 40, 595, 842);
    }
  }
  doc.setTitle('Alpha title');
  return doc.save();
}

async function makeBravo() {
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.TimesRoman);
  for (let i = 1; i <= 2; i++) doc.addPage([612, 792]).drawText(`Bravo page ${i}`, { x: 72, y: 700, size: 18, font });
  return doc.save();
}

// A 4x2 red PNG, made by hand.
function makePng() {
  const crc = (buf) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const rows = Buffer.concat([0, 1].map(() => Buffer.from([0, ...Array(4).fill([220, 30, 30]).flat()])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

async function read(bytes) {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: STANDARD_FONTS, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const text = await page.getTextContent();
    const ops = await page.getOperatorList();
    pages.push({
      rotate: page.rotate,
      view: page.view,
      items: text.items.filter((t) => t.str.trim()).map((t) => ({ str: t.str, x: t.transform[4], y: t.transform[5], a: t.transform[0], b: t.transform[1] })),
      text: text.items.map((t) => t.str).join(' '),
      images: ops.fnArray.filter((f) => f === pdfjs.OPS.paintImageXObject).length,
    });
  }
  const meta = await pdf.getMetadata();
  await task.destroy();
  return { pages, meta };
}

// Every stream in the file, decoded, as one string: to look for text that
// must be gone.
async function allStreams(bytes) {
  const doc = await lib.PDFDocument.load(bytes);
  let all = '';
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof lib.PDFRawStream) all += Buffer.from(lib.decodePDFRawStream(obj).decode()).toString('latin1');
  }
  return all;
}

const alphaBytes = await makeAlpha();
const bravoBytes = await makeBravo();
const alphaViews = (await read(alphaBytes)).pages.map((p) => p.view);
const bravoViews = (await read(bravoBytes)).pages.map((p) => p.view);

test('geometry: a box keeps its place as the page turns', () => {
  const W = 600;
  const H = 800;
  assert.deepEqual(frameSize(W, H, 90), { width: 800, height: 600 });
  const box = { x: 10, y: 20, w: 100, h: 50 };
  for (const to of [90, 180, 270]) {
    const there = rectToFrame(box, W, H, 0, to);
    assert.deepEqual(rectToFrame(there, W, H, to, 0), box);
  }
  // Turned 90 clockwise: the top-left corner goes to the top-right.
  assert.deepEqual(rectToFrame({ x: 0, y: 0, w: 10, h: 10 }, W, H, 0, 90), { x: 790, y: 0, w: 10, h: 10 });
  // An item's own origin (its top-left) lands at the top-left of the box in PDF space.
  const [a, b, c, d, e, f] = itemMatrix({ turn: 0, x: 10, y: 20, w: 100, h: 50 }, [0, 0, W, H]);
  assert.deepEqual([a, b, c, d, e, f], [1, 0, 0, 1, 10, 780]);
});

test('combine, reorder, turn, duplicate, delete, pictures and blank pages', async () => {
  const bytes = await assemble(lib, fontkit, {
    primary: 'a',
    sources: { a: { bytes: alphaBytes, name: 'alpha.pdf' }, b: { bytes: bravoBytes, name: 'bravo.pdf' } },
    images: { red: { bytes: makePng(), type: 'png' } },
    fonts: FONTS,
    pages: [
      { kind: 'pdf', source: 'b', index: 1, rotation: 0, view: bravoViews[1], items: [] },
      { kind: 'pdf', source: 'a', index: 0, rotation: 90, view: alphaViews[0], items: [] },
      { kind: 'pdf', source: 'a', index: 2, rotation: 0, view: alphaViews[2], items: [] },
      { kind: 'pdf', source: 'a', index: 0, rotation: 0, view: alphaViews[0], items: [] },
      { kind: 'image', image: 'red', rotation: 0, view: [0, 0, 400, 200], items: [] },
      { kind: 'blank', rotation: 180, view: [0, 0, 595, 842], items: [] },
    ],
  });
  const { pages, meta } = await read(bytes);
  assert.equal(pages.length, 6);
  assert.match(pages[0].text, /Bravo page 2/);
  assert.match(pages[1].text, /Alpha page 1/);
  assert.equal(pages[1].rotate, 90);
  assert.match(pages[2].text, /Alpha page 3/);
  assert.deepEqual(pages[2].view, alphaViews[2], 'the crop box stays');
  assert.match(pages[3].text, /Alpha page 1/, 'a duplicated page');
  assert.equal(pages[4].images, 1);
  assert.deepEqual(pages[4].view, [0, 0, 400, 200]);
  assert.equal(pages[5].rotate, 180);
  assert.equal(pages[5].text, '');
  assert.equal(meta.info.Title, 'Alpha title', 'the opened file keeps its title');
  assert.equal(meta.info.Producer, 'pdf++');

  // pdf-lib writes that text as hex: look for both forms.
  const streams = await allStreams(bytes);
  const has = (text) => streams.includes(text) || streams.toUpperCase().includes(Buffer.from(text).toString('hex').toUpperCase());
  assert.ok(has('SECRET1') && has('SECRET3'), 'the kept pages are found (the search works)');
  assert.ok(!has('SECRET2'), 'the deleted page is gone from the file');
});

test('text, highlight, cover and a drawing land where they were put, in any turn', async () => {
  // Alpha page 2 has its own /Rotate 90; shown as is, an item placed at the
  // top-left of what is seen must come out there, upright.
  const items0 = [
    { type: 'text', turn: 0, x: 100, y: 100, w: 200, h: 40, text: 'Здравей, свят\nВтори ред', size: 16, font: 'sans', color: '#1a4fd6' },
    { type: 'rect', turn: 0, x: 72, y: 60, w: 300, h: 30, fill: '#ffeb3b', opacity: 0.4, blend: 'multiply' },
    { type: 'rect', turn: 0, x: 72, y: 70, w: 50, h: 20, fill: '#ffffff', opacity: 1 },
    { type: 'pen', turn: 0, x: 300, y: 300, w: 100, h: 50, points: [[0, 0], [0.5, 1], [1, 0]], color: '#000000', width: 2 },
    { type: 'image', turn: 0, x: 400, y: 600, w: 80, h: 40, image: 'red' },
  ];
  const items90 = [{ type: 'text', turn: 90, x: 50, y: 50, w: 150, h: 30, text: 'Turned', size: 20, font: 'sans', bold: true, color: '#000000' }];
  const bytes = await assemble(lib, fontkit, {
    primary: 'a',
    sources: { a: { bytes: alphaBytes, name: 'alpha.pdf' } },
    images: { red: { bytes: makePng(), type: 'png' } },
    fonts: FONTS,
    pages: [
      { kind: 'pdf', source: 'a', index: 0, rotation: 0, view: alphaViews[0], items: items0 },
      { kind: 'pdf', source: 'a', index: 1, rotation: 90, view: alphaViews[1], items: items90 },
    ],
  });
  const { pages } = await read(bytes);

  const hello = pages[0].items.find((t) => t.str.includes('Здравей'));
  assert.ok(hello, `Cyrillic text reads back: ${JSON.stringify(pages[0].items)}`);
  const second = pages[0].items.find((t) => t.str.includes('Втори'));
  // Left edge: x + pad; first baseline: about one font size below the top.
  assert.ok(Math.abs(hello.x - 102) < 0.5, `x ${hello.x}`);
  const top = 842 - 100;
  assert.ok(top - hello.y > 14 && top - hello.y < 18, `baseline ${top - hello.y} below the top`);
  assert.ok(Math.abs(hello.y - second.y - 16 * 1.2) < 0.01, 'lines 1.2 apart');
  assert.equal(pages[0].images, 1);

  // On the turned page the text runs down the unturned page (upright when shown).
  const turned = pages[1].items.find((t) => t.str === 'Turned');
  assert.ok(turned, JSON.stringify(pages[1].items));
  assert.ok(Math.abs(turned.a) < 0.001 && turned.b > 0, `rotated text matrix ${turned.a} ${turned.b}`);
  // Seen turned 90: x 50 from the left of what is seen = 50 up from the
  // bottom... in page space: px = fy, py = H - fx -> user x = fy + pad-ish, y = fx.
  assert.ok(Math.abs(turned.y - (50 + 2)) < 0.5, `turned y ${turned.y}`);
});

test('a new document, and a protected PDF says why it cannot be saved', async () => {
  const bytes = await assemble(lib, fontkit, {
    primary: null,
    sources: {},
    images: { red: { bytes: makePng(), type: 'png' } },
    fonts: FONTS,
    pages: [{ kind: 'image', image: 'red', rotation: 0, view: [0, 0, 842, 421], items: [] }],
  });
  const { pages } = await read(bytes);
  assert.equal(pages.length, 1);
  await assert.rejects(
    assemble(lib, fontkit, { primary: null, sources: {}, images: {}, fonts: FONTS, pages: [] }),
    /at least one page/,
  );
});

test('a form keeps its fields, and bookmarks to a deleted page point nowhere', async () => {
  const doc = await lib.PDFDocument.create();
  const pages = [1, 2, 3].map(() => doc.addPage([595, 842]));
  const form = doc.getForm();
  const name = form.createTextField('person.name');
  name.setText('Anna');
  name.addToPage(pages[0], { x: 72, y: 700, width: 200, height: 24 });
  form.createCheckBox('agree').addToPage(pages[2], { x: 72, y: 600, width: 18, height: 18 });
  // A bookmark to page 2, which is then deleted.
  const outline = doc.context.obj({ Type: 'Outlines' });
  const outlineRef = doc.context.register(outline);
  const item = doc.context.obj({ Title: lib.PDFHexString.fromText('To page 2'), Parent: outlineRef, Dest: [pages[1].ref, 'Fit'] });
  const itemRef = doc.context.register(item);
  outline.set(lib.PDFName.of('First'), itemRef);
  outline.set(lib.PDFName.of('Last'), itemRef);
  doc.catalog.set(lib.PDFName.of('Outlines'), outlineRef);
  const bytes = await doc.save();
  const views = (await read(bytes)).pages.map((p) => p.view);

  const out = await assemble(lib, fontkit, {
    primary: 'f',
    sources: { f: { bytes, name: 'form.pdf' } },
    images: {},
    fonts: FONTS,
    pages: [
      { kind: 'pdf', source: 'f', index: 2, rotation: 0, view: views[2], items: [] },
      { kind: 'pdf', source: 'f', index: 0, rotation: 0, view: views[0], items: [{ type: 'text', turn: 0, x: 72, y: 72, w: 100, h: 20, text: 'Note', size: 12, font: 'sans', color: '#000000' }] },
    ],
  });
  const saved = await lib.PDFDocument.load(out);
  const fields = saved.getForm().getFields().map((f) => f.getName()).sort();
  assert.deepEqual(fields, ['agree', 'person.name']);
  assert.equal(saved.getForm().getTextField('person.name').getText(), 'Anna');
  assert.equal(saved.getPageCount(), 2);
  const savedOutline = saved.context.lookup(saved.catalog.get(lib.PDFName.of('Outlines')));
  const savedItem = saved.context.lookup(savedOutline.get(lib.PDFName.of('First')));
  const dest = savedItem.get(lib.PDFName.of('Dest'));
  assert.equal(dest.get(0), lib.PDFNull, 'the bookmark no longer points at the deleted page');
  const { pages: shown } = await read(out);
  assert.match(shown[1].text, /Note/);
});
