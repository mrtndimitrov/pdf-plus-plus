// Changing a PDF's own text: finding its lines, deciding which can be taken
// out, taking them out (the rest of the page staying exactly where it was),
// and the saved file. Read back with pdf.js. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const lib = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const TextEdit = require('../src/shared/textedit.js');
const { assemble } = require('../src/shared/assemble.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const ROOT = path.join(import.meta.dirname, '..');
const STANDARD_FONTS = path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts') + '/';
const SANS = fs.readFileSync(path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'));
const FONTS = { sans: SANS, 'sans-bold': fs.readFileSync(path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf')) };

// A page drawn by hand, every way text gets drawn.
async function handMade() {
  const doc = await lib.PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  page.node.setFontDictionary(lib.PDFName.of('F1'), font.ref);
  const form = doc.context.stream('BT /F1 12 Tf 0 10 Td (Inside a form) Tj ET', {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, 300, 40],
    Resources: { Font: { F1: font.ref } },
  });
  page.node.setXObject(lib.PDFName.of('Fm1'), doc.context.register(form));
  const content = [
    'BT /F1 12 Tf 72 760 Td (First line here) Tj ET',
    '0.8 0 0 rg BT /F1 12 Tf 72 740 Td (Two ) Tj (pieces) Tj (, one line) Tj ET 0 g',
    'BT /F1 12 Tf 14 TL 72 720 Td [(Kern)-30(ed TJ)] TJ T* (Next by T-star) Tj (Third by quote) \' 2 0.5 (Fourth by dquote) " ET',
    'BT /F1 12 Tf 150 Tz 0.3 Tc 72 640 Td (Wide spaced) Tj 100 Tz 0 Tc ( after) Tj ET',
    'q BT 3 Tr /F1 12 Tf 72 600 Td (Invisible scan text) Tj ET Q',
    'q 1 0 0 1 72 560 cm /Fm1 Do Q',
    'BT /F1 12 Tf 72 520 Td (Left column) Tj 250 0 Td (Right column) Tj ET',
    'q 2 0 0 2 0 0 cm BT /F1 9 Tf 36 230 Td (Scaled by cm) Tj ET Q',
  ].join('\n');
  page.node.set(lib.PDFName.of('Contents'), doc.context.register(doc.context.stream(content)));
  return doc.save();
}

// A PDF with an embedded TrueType font (Type0, Identity-H), Cyrillic.
async function embedded() {
  const doc = await lib.PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(SANS, { subset: true });
  const page = doc.addPage([595, 842]);
  page.drawText('Първи ред на кирилица', { x: 72, y: 760, size: 14, font });
  page.drawText('Втори ред, който ще сменим', { x: 72, y: 740, size: 14, font, color: lib.rgb(0, 0.2, 0.6) });
  page.drawText('Трети ред', { x: 72, y: 720, size: 14, font });
  return doc.save();
}

async function pdfLines(bytes) {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: STANDARD_FONTS, verbosity: 0 });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();
  const lines = TextEdit.linesFromTextContent(content);
  const view = page.view;
  await task.destroy();
  return { lines, view };
}

const byText = (lines, text) => lines.find((l) => l.text === text);
const close = (a, b, d = 0.02) => Math.abs(a - b) < d;

const handBytes = await handMade();
const embeddedBytes = await embedded();

test('lines of the page, as pdf.js reads them', async () => {
  const { lines } = await pdfLines(handBytes);
  const texts = lines.map((l) => l.text);
  for (const t of ['First line here', 'Two pieces, one line', 'Kerned TJ', 'Next by T-star', 'Third by quote', 'Fourth by dquote', 'Wide spaced after', 'Left column', 'Right column', 'Inside a form', 'Scaled by cm']) {
    assert.ok(texts.includes(t), `"${t}" in ${JSON.stringify(texts)}`);
  }
});

test('which lines can be taken out, and why not', async () => {
  const { lines } = await pdfLines(handBytes);
  const doc = await lib.PDFDocument.load(handBytes);
  const read = TextEdit.readPage(lib, doc.getPage(0));
  const verdict = (t) => TextEdit.matchLine(read, byText(lines, t));
  for (const t of ['First line here', 'Two pieces, one line', 'Kerned TJ', 'Next by T-star', 'Third by quote', 'Fourth by dquote', 'Wide spaced after', 'Left column', 'Right column', 'Scaled by cm']) {
    assert.equal(verdict(t).ok, true, `${t}: ${verdict(t).reason}`);
  }
  assert.equal(verdict('Invisible scan text').reason, 'hidden');
  assert.equal(verdict('Inside a form').reason, 'missing');
  // The colour and font come along.
  const two = verdict('Two pieces, one line').runs[0];
  assert.equal(two.fill, '#cc0000');
  assert.equal(two.baseFont, 'Helvetica');
  assert.ok(close(verdict('Scaled by cm').runs[0].size, 18), 'size through cm');
});

test('taking lines out leaves everything else where it was', async () => {
  const before = await pdfLines(handBytes);
  for (const target of ['Two pieces, one line', 'Third by quote', 'Left column', 'Kerned TJ', 'Wide spaced after']) {
    const doc = await lib.PDFDocument.load(handBytes);
    assert.equal(TextEdit.eraseLine(lib, doc.getPage(0), byText(before.lines, target)), true, target);
    const after = await pdfLines(await doc.save());
    assert.ok(!after.lines.some((l) => l.text === target), `${target} is gone`);
    for (const line of before.lines) {
      if (line.text === target) continue;
      const still = byText(after.lines, line.text);
      assert.ok(still, `${line.text} still there after taking out ${target}`);
      assert.ok(close(still.x0, line.x0) && close(still.baseline, line.baseline), `${line.text} kept its place: ${still.x0},${still.baseline} vs ${line.x0},${line.baseline}`);
    }
  }
});

test('an embedded font (Type0, Cyrillic): replaced and saved', async () => {
  const { lines, view } = await pdfLines(embeddedBytes);
  const line = byText(lines, 'Втори ред, който ще сменим');
  assert.ok(line, JSON.stringify(lines.map((l) => l.text)));
  const doc = await lib.PDFDocument.load(embeddedBytes);
  const match = TextEdit.matchLine(TextEdit.readPage(lib, doc.getPage(0)), line);
  assert.equal(match.ok, true, match.reason);
  assert.equal(match.runs[0].fill, '#003399');
  assert.deepEqual(TextEdit.fontLook(match.runs[0].baseFont), { font: 'sans', bold: false, italic: false });

  // As PDF++ saves it: the old line erased, the new words written there.
  const out = await assemble(lib, fontkit, {
    primary: 'e',
    sources: { e: { bytes: embeddedBytes, name: 'cyrillic.pdf' } },
    images: {},
    fonts: FONTS,
    pages: [
      {
        kind: 'pdf',
        source: 'e',
        index: 0,
        rotation: 0,
        view,
        items: [
          { id: 'x', type: 'rect', role: 'erase', turn: 0, x: 70, y: 842 - 755, w: 300, h: 20, fill: '#ffffff', opacity: 1, erase: { x0: line.x0, x1: line.x1, baseline: line.baseline, size: line.size } },
          { id: 'y', type: 'text', turn: 0, x: 70, y: 842 - 740 - 2 - 14 * 0.9473, w: 300, h: 20, text: 'Втори ред, сменен', size: 14, font: 'sans', color: '#003399' },
        ],
      },
    ],
  });
  const after = await pdfLines(out);
  const texts = after.lines.map((l) => l.text);
  assert.ok(!texts.includes('Втори ред, който ще сменим'), JSON.stringify(texts));
  const replaced = byText(after.lines, 'Втори ред, сменен');
  assert.ok(replaced && close(replaced.baseline, 740, 0.3), `new words on the old baseline: ${replaced?.baseline}`);
  assert.ok(byText(after.lines, 'Първи ред на кирилица') && byText(after.lines, 'Трети ред'));

  // The line was taken out, so its cover box wasn't drawn: the page has no shapes.
  const task = pdfjs.getDocument({ data: new Uint8Array(out), verbosity: 0 });
  const ops = await (await (await task.promise).getPage(1)).getOperatorList();
  assert.ok(!ops.fnArray.includes(pdfjs.OPS.constructPath), 'no cover box');
  await task.destroy();
});

test('a line that can only be covered is covered when saved', async () => {
  const { lines, view } = await pdfLines(handBytes);
  const line = byText(lines, 'Inside a form');
  const out = await assemble(lib, fontkit, {
    primary: 'h',
    sources: { h: { bytes: handBytes, name: 'hand.pdf' } },
    images: {},
    fonts: FONTS,
    pages: [{ kind: 'pdf', source: 'h', index: 0, rotation: 0, view, items: [{ id: 'c', type: 'rect', role: 'erase', turn: 0, x: 70, y: 842 - 585, w: 120, h: 20, fill: '#ffffff', opacity: 1, erase: { x0: line.x0, x1: line.x1, baseline: line.baseline, size: line.size } }] }],
  });
  const task = pdfjs.getDocument({ data: new Uint8Array(out), verbosity: 0, standardFontDataUrl: STANDARD_FONTS });
  const page = await (await task.promise).getPage(1);
  const ops = await page.getOperatorList();
  const text = (await page.getTextContent()).items.map((i) => i.str).join('');
  await task.destroy();
  // The page had no shapes: a path now is the white box.
  assert.ok(ops.fnArray.includes(pdfjs.OPS.constructPath), 'a white box drawn over it');
  assert.ok(text.includes('Inside a form'), 'the words are still in the file, under the box');
});
