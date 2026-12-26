// The text of a page (src/shared/pagetext.js), from PDFs made with pdf-lib and
// read with pdf.js: lines in any turn, paragraphs, edits, and what is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);
const TextEdit = require('../src/shared/textedit.js');
const T = require('../src/shared/pagetext.js');

async function read(draw, { pages = 1 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) draw(doc.addPage([400, 600]), font, i);
  const task = getDocument({ data: await doc.save(), verbosity: 0 });
  const pdf = await task.promise;
  const out = [];
  for (let i = 1; i <= pages; i++) out.push(TextEdit.allLinesFromTextContent(await (await pdf.getPage(i)).getTextContent()));
  await task.destroy();
  return out;
}
const view = [0, 0, 400, 600];
const page = (items = []) => ({ view, items });

test('paragraphs: wrapped lines join, cut words too; headings, lists and rows stand alone', async () => {
  const [lines] = await read((p, font) => {
    p.drawText('A heading', { x: 40, y: 540, size: 20, font });
    p.drawText('The first paragraph has some-', { x: 40, y: 500, size: 11, font });
    p.drawText('thing on two lines of text.', { x: 40, y: 486, size: 11, font });
    p.drawText('A second one after a gap.', { x: 40, y: 455, size: 11, font });
    p.drawText('1. An item', { x: 40, y: 441, size: 11, font });
    p.drawText('2. Another', { x: 40, y: 427, size: 11, font });
    p.drawText('Name', { x: 40, y: 390, size: 11, font });
    p.drawText('Price', { x: 200, y: 390, size: 11, font });
    p.drawText('Bread', { x: 40, y: 376, size: 11, font });
    p.drawText('2.40', { x: 200, y: 376, size: 11, font });
  });
  const blocks = T.blocksOf(lines);
  assert.deepEqual(blocks.map((b) => b.text), [
    'A heading',
    'The first paragraph has something on two lines of text.',
    'A second one after a gap.',
    '1. An item',
    '2. Another',
    'Name\tPrice',
    'Bread\t2.40',
  ]);
  assert.deepEqual(blocks.map((b) => b.heading), [true, false, false, false, false, false, false]);
  // "something" is on both lines: "some" at the end of one, "thing" at the start of the next.
  const at = blocks[1].text.indexOf('something');
  const parts = T.slices(blocks[1], at, at + 9);
  assert.deepEqual(parts.map((s) => s.line.text.slice(s.from, s.to)), ['some', 'thing']);
  assert.ok(T.boxOf(parts[1].line, parts[1].from, parts[1].to, view).x < 42);
});

test('columns are read one after the other, as the page draws them', async () => {
  const [lines] = await read((p, font) => {
    ['Left one', 'left two.'].forEach((t, i) => p.drawText(t, { x: 40, y: 500 - i * 14, size: 11, font }));
    ['Right one', 'right two.'].forEach((t, i) => p.drawText(t, { x: 220, y: 500 - i * 14, size: 11, font }));
  });
  assert.deepEqual(T.blocksOf(lines).map((b) => b.text), ['Left one left two.', 'Right one right two.']);
});

test('text that runs up, down or upside down has its place too', async () => {
  const [lines] = await read((p, font) => {
    p.drawText('upwards', { x: 100, y: 300, size: 12, font, rotate: degrees(90) });
    p.drawText('downwards', { x: 200, y: 300, size: 12, font, rotate: degrees(-90) });
    p.drawText('over', { x: 300, y: 300, size: 12, font, rotate: degrees(180) });
  });
  const by = Object.fromEntries(lines.map((l) => [l.text, l]));
  assert.deepEqual([by.upwards.turn, by.downwards.turn, by.over.turn], [90, 270, 180]);
  const up = T.boxOf(by.upwards, 0, 7, view);
  assert.ok(up.x > 85 && up.x + up.w < 105 && Math.abs(up.y + up.h - 300) < 1 && up.h > 35, JSON.stringify(up));
  const down = T.boxOf(by.downwards, 0, 9, view);
  assert.ok(down.x > 195 && Math.abs(down.y - 300) < 1, JSON.stringify(down));
  const over = T.boxOf(by.over, 0, 4, view);
  assert.ok(Math.abs(over.x + over.w - 300) < 1 && over.y > 295, JSON.stringify(over));
  assert.equal(T.indexAt(by.upwards, { x: 96, y: 299 }, view), 0);
  assert.equal(T.indexAt(by.upwards, { x: 96, y: up.y }, view), 7);
});

test('edited lines read as they are now, in their place; added text comes last', async () => {
  const [lines] = await read((p, font) => {
    ['One.', 'Two.', 'Three.'].forEach((t, i) => p.drawText(t, { x: 40, y: 500 - i * 40, size: 11, font }));
  });
  const { x0, x1, baseline, size } = lines[1];
  const items = [
    { id: 'n', type: 'text', turn: 0, x: 40, y: 20, w: 1, h: 1, text: 'A note', font: 'sans', size: 11 },
    { id: 'c', type: 'rect', role: 'erase', turn: 0, x: 0, y: 0, w: 1, h: 1, line: { x0, x1, baseline, size } },
    { id: 't', type: 'text', edits: 'c', turn: 0, x: 38, y: 130, w: 1, h: 1, text: 'Second.', font: 'sans', size: 11 },
  ];
  const now = T.pageLines(lines, page(items));
  assert.deepEqual(now.map((l) => l.text), ['One.', 'Second.', 'Three.', 'A note']);
  assert.equal(now[1].item, 't');
  // Turned: the text lies where the item is drawn.
  const [turned] = T.pageLines([], page([{ id: 'r', type: 'text', turn: 90, x: 100, y: 50, w: 1, h: 1, text: 'Turned', font: 'sans', size: 10 }]));
  const box = T.boxOf(turned, 0, 6, view);
  assert.equal(turned.turn, 90);
  assert.ok(Math.abs(box.x - 52) < 3 && Math.abs(box.y + box.h - (600 - 102)) < 1, JSON.stringify(box));
});

test('reading leaves out page numbers and running headers, and joins over the page', async () => {
  const pages = await read(
    (p, font, i) => {
      p.drawText('Annual report', { x: 40, y: 575, size: 9, font });
      p.drawText(['It was a long', 'road to the end.', 'The last page.'][i], { x: 40, y: 400, size: 11, font });
      p.drawText(`Page ${i + 1} of 3`, { x: 180, y: 20, size: 9, font });
    },
    { pages: 3 },
  );
  const blocks = T.reading(pages.map((lines, i) => ({ key: `p${i}`, view, blocks: T.blocksOf(lines) })));
  assert.deepEqual(blocks.map((b) => b.text), ['It was a long road to the end.', 'The last page.']);
  assert.deepEqual(blocks[0].parts.map((p) => p.key), ['p0', 'p1']);
});

test('letters stand where the PDF\'s own font puts them, in stretched lines too', async () => {
  const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const sheet = doc.addPage([400, 600]);
  const text = 'William Harbour will illuminate it';
  sheet.drawText(text, { x: 40, y: 500, size: 20, font });
  const { PDFOperator, PDFNumber } = await import('pdf-lib');
  sheet.pushOperators(PDFOperator.of('Tw', [PDFNumber.of(6)]));
  sheet.drawText(text, { x: 40, y: 400, size: 20, font });
  const task = getDocument({ data: await doc.save(), verbosity: 0 });
  const p = await (await task.promise).getPage(1);
  const lines = TextEdit.allLinesFromTextContent(await p.getTextContent());
  T.placeLetters(lines, T.letterWidths(await p.getOperatorList(), OPS));
  assert.equal(lines.length, 2);
  const from = text.indexOf('Harbour');
  // pdf-lib adds no kerning to what it draws: a word is as wide as its letters.
  const wide = (s) => [...s].reduce((sum, c) => sum + font.widthOfTextAtSize(c, 20), 0);
  lines.forEach((line, i) => {
    assert.equal(line.text, text);
    const box = T.boxOf(line, from, from + 7, view);
    assert.ok(Math.abs(box.x - (40 + wide('William ') + i * 6)) < 0.1, `line ${i}: x ${box.x}`);
    assert.ok(Math.abs(box.w - wide('Harbour')) < 0.1, `line ${i}: w ${box.w}`);
  });
  await task.destroy();
});
