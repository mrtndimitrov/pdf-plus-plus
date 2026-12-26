// A summary (Markdown) laid out as pages of a new PDF: headings, paragraphs,
// lists and tables as texts added to blank A4 pages, so they can be edited.
import { newId } from './doc.js';
import { measure } from './text.js';

/* global marked */
const A = window.pdfAssemble;
const T = window.pdfPageText;

const WIDTH = 595.28;
const HEIGHT = 841.89;
const MARGIN = 64;
const LOOKS = {
  1: { size: 20, bold: true, before: 0, after: 12 },
  2: { size: 15, bold: true, before: 12, after: 6 },
  3: { size: 12.5, bold: true, before: 10, after: 5 },
  text: { size: 11, before: 0, after: 8 },
  item: { size: 11, before: 0, after: 4 },
  code: { size: 9.5, font: 'mono', before: 2, after: 10 },
};

const entities = document.createElement('textarea');
const decode = (text) => {
  entities.innerHTML = text;
  return entities.value;
};

// The words of inline tokens, without their marks; a link with its address.
function plain(tokens = []) {
  return tokens
    .map((t) => {
      if (t.type === 'br') return '\n';
      if (t.type === 'link') {
        const label = plain(t.tokens);
        return label === t.href || /^mailto:/.test(t.href) ? label : `${label} (${t.href})`;
      }
      if (t.type === 'image' || t.type === 'html') return '';
      return t.tokens ? plain(t.tokens) : decode(t.text ?? '');
    })
    .join('')
    .replace(/[^\S\n]+/g, ' ');
}

// Markdown's blocks as { text, look, indent, mark (before the first line) }.
function blocksIn(tokens, indent = 0, out = []) {
  for (const t of tokens) {
    if (t.type === 'heading') out.push({ text: plain(t.tokens), look: LOOKS[Math.min(t.depth, 3)], indent });
    else if (t.type === 'paragraph' || t.type === 'text') out.push({ text: t.tokens ? plain(t.tokens) : decode(t.text), look: LOOKS.text, indent });
    else if (t.type === 'code') out.push({ text: t.text, look: LOOKS.code, indent });
    else if (t.type === 'blockquote') blocksIn(t.tokens, indent + 16, out);
    else if (t.type === 'table') for (const row of [t.header, ...t.rows]) out.push({ text: row.map((cell) => plain(cell.tokens)).join(' | '), look: { ...LOOKS.item, bold: row === t.header }, indent });
    else if (t.type === 'list') {
      t.items.forEach((item, i) => {
        const at = out.length;
        blocksIn(item.tokens, indent + 18, out);
        if (!out[at]) return;
        out[at].mark = t.ordered ? `${(Number(t.start) || 1) + i}.` : '•';
        for (const block of out.slice(at)) if (block.look === LOOKS.text) block.look = LOOKS.item;
      });
    }
  }
  return out;
}

function wrap(text, look, width) {
  const wide = (line) => (measure(line, T.itemFont(look, 100)) / 100) * look.size > width;
  const lines = [];
  for (const row of text.split('\n')) {
    let line = '';
    for (const word of row.split(' ')) {
      let rest = word;
      if (line && wide(`${line} ${rest}`)) {
        lines.push(line);
        line = '';
      }
      while (!line && wide(rest) && rest.length > 1) {
        let n = rest.length - 1; // a word wider than the page: cut
        while (n > 1 && wide(rest.slice(0, n))) n--;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = line ? `${line} ${rest}` : rest;
    }
    lines.push(line);
  }
  return lines;
}

/** Pages (doc.js) with the Markdown's text on them. The fonts must be loaded. */
export function layOut(markdown) {
  const pages = [];
  let page;
  let y;
  const nextPage = () => {
    page = { key: newId('p'), kind: 'blank', view: [0, 0, WIDTH, HEIGHT], baseRotate: 0, rotate: 0, items: [] };
    pages.push(page);
    y = MARGIN;
  };
  const put = (text, look, x) => {
    const rows = text.split('\n');
    const w = (Math.max(...rows.map((row) => measure(row, T.itemFont(look, 100)))) / 100) * look.size;
    page.items.push({
      id: newId('i'),
      type: 'text',
      turn: 0,
      x: x - A.TEXT_PAD,
      y: y - A.TEXT_PAD,
      w: w + 2 * A.TEXT_PAD,
      h: rows.length * look.size * A.LINE_HEIGHT + 2 * A.TEXT_PAD,
      text,
      font: look.font ?? 'sans',
      size: look.size,
      bold: Boolean(look.bold),
      italic: false,
      color: '#1c2230',
    });
  };
  nextPage();
  for (const { text, look, indent, mark } of blocksIn(marked.lexer(markdown, { gfm: true }))) {
    if (!text.trim()) continue;
    const step = look.size * A.LINE_HEIGHT;
    const x = MARGIN + indent;
    let lines = wrap(text, look, WIDTH - MARGIN - x);
    if (page.items.length) y += look.before;
    if (y + step * (look.bold ? 3 : 1) > HEIGHT - MARGIN) nextPage(); // a heading stays with what follows
    if (mark) put(mark, { ...look, bold: false }, x - 14);
    while (lines.length) {
      const room = Math.floor((HEIGHT - MARGIN - y) / step);
      if (room < 1) {
        nextPage();
        continue;
      }
      const some = lines.slice(0, room);
      lines = lines.slice(room);
      if (some.some((line) => line.trim())) put(some.join('\n'), look, x);
      y += some.length * step;
    }
    y += look.after;
  }
  return pages;
}
