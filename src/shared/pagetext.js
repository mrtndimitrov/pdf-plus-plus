/* The text of a page as it is now, for finding, selecting, reading aloud and
   summarizing: the PDF's own lines (src/shared/textedit.js), but for those
   edited or deleted here, and the text added to the page.

   A line: { text, turn, x0, x1, baseline, size, ascent, descent, pieces,
   order } as allLinesFromTextContent gives it; for added text also item (its
   id), row (which of its rows) and font (its CSS font at size 1px).
   A block is a paragraph, a heading or a table row: { text, heading, aside,
   parts: [{ line, at, from, length }] }: length characters of the line's
   text, from `from`, stand at `at` in the block's.
   A box is { x, y, w, h } in points of the unturned page, from its top left.

   measure(text, font) gives a width in any unit; without it, each letter
   counts the same. Where placeLetters has put the PDF's own widths on a
   line, they are used instead. Runs in the page (window.pdfPageText) and in Node (tests). */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./assemble.js'));
  else root.pdfPageText = factory(root.pdfAssemble);
})(typeof self !== 'undefined' ? self : this, function (A) {
  'use strict';

  const FAMILIES = { sans: '"pdfpp Sans", Arial, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };
  // Ascent and descent as shares of the font size: the fonts PDF++ writes with.
  const SHAPES = { sans: [0.905, -0.212], serif: [0.891, -0.216], mono: [0.833, -0.3] };
  const evenly = (text) => text.length;

  /** An added text's CSS font for a size in pixels. */
  const itemFont = (item, px) => `${item.italic ? 'italic ' : ''}${item.bold ? '700' : '400'} ${px}px ${FAMILIES[item.font] ?? FAMILIES.sans}`;

  // ------------------------------------------------------------ geometry

  // A point along and across a line, in PDF user space.
  function toUser(turn, along, across) {
    if (turn === 90) return [-across, along];
    if (turn === 180) return [-along, -across];
    if (turn === 270) return [across, -along];
    return [along, across];
  }

  function fromUser(turn, x, y) {
    if (turn === 90) return [y, -x];
    if (turn === 180) return [-x, -y];
    if (turn === 270) return [-y, x];
    return [x, y];
  }

  /**
   * The widths of a page's letters in the PDF's own fonts, in thousandths of
   * the font size, from pdf.js's operator list: Map(font -> Map(letters -> width)).
   */
  function letterWidths({ fnArray, argsArray }, OPS) {
    const fonts = new Map();
    const kept = [];
    let widths = null;
    fnArray.forEach((fn, i) => {
      if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) kept.push(widths);
      else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) widths = kept.length ? kept.pop() : widths;
      else if (fn === OPS.setFont) {
        const [name] = argsArray[i];
        if (!fonts.has(name)) fonts.set(name, new Map());
        widths = fonts.get(name);
      } else if (fn === OPS.showText && widths) {
        for (const glyph of argsArray[i][0]) {
          // A ligature is one glyph for more letters, as the text has them.
          if (glyph?.unicode && glyph.width >= 0) widths.set(glyph.unicode.normalize('NFKC'), glyph.width);
        }
      }
    });
    return fonts;
  }

  // Where each letter of a piece starts, as shares of its width; null when a
  // letter's width isn't known.
  function stopsOf({ str, x0, x1, em }, widths) {
    const wide = [];
    let spaces = 0;
    for (let i = 0; i < str.length; ) {
      let n = Math.min(3, str.length - i);
      while (n > 1 && !widths.has(str.slice(i, i + n))) n--;
      let width = widths.get(str.slice(i, i + n));
      if (str[i] === ' ') {
        spaces++;
        width ??= 0; // a gap pdf.js reads as a space
      }
      if (width === undefined) return null;
      for (let k = 0; k < n; k++) wide.push(((width / n) * em) / 1000);
      i += n;
    }
    // Lines set to a width are stretched (or tightened) at their spaces.
    const extra = spaces ? (x1 - x0 - wide.reduce((sum, w) => sum + w, 0)) / spaces : 0;
    if (extra > -0.25 * em && extra < 1.5 * em) for (let i = 0; i < wide.length; i++) if (str[i] === ' ') wide[i] = Math.max(0, wide[i] + extra);
    const all = wide.reduce((sum, w) => sum + w, 0);
    if (!(all > 0)) return null;
    let sum = 0;
    return [0, ...wide.map((w) => (sum += w) / all)];
  }

  /** Puts the PDF's own letter widths on its lines. */
  function placeLetters(lines, fonts) {
    for (const line of lines) {
      for (const piece of line.pieces) {
        const widths = fonts.get(piece.font);
        if (widths) piece.stops = stopsOf(piece, widths);
      }
    }
  }

  // How far along the line the character at index starts.
  function alongAt(line, index, measure = evenly) {
    let piece = line.pieces[0];
    for (const p of line.pieces) if (p.at <= index) piece = p;
    const inside = Math.min(Math.max(index - piece.at, 0), piece.str.length);
    if (piece.stops) {
      const share = piece.stops[inside];
      return piece.rtl ? piece.x1 - share * (piece.x1 - piece.x0) : piece.x0 + share * (piece.x1 - piece.x0);
    }
    const all = measure(piece.str, line.font ?? line.generic);
    const share = all > 0 ? measure(piece.str.slice(0, inside), line.font ?? line.generic) / all : 0;
    return piece.rtl ? piece.x1 - share * (piece.x1 - piece.x0) : piece.x0 + share * (piece.x1 - piece.x0);
  }

  /** The box of a line's characters from..to. */
  function boxOf(line, from, to, view, measure = evenly) {
    // A run of characters may cross pieces: the end of the last one, not the start of the next.
    const xs = [];
    for (const p of line.pieces) {
      const a = Math.max(from, p.at);
      const b = Math.min(to, p.at + p.str.length);
      if (a < b || (from === to && a === b)) xs.push(alongIn(line, p, a, measure), alongIn(line, p, b, measure));
    }
    if (!xs.length) xs.push(alongAt(line, from, measure), alongAt(line, to, measure));
    const ascent = Math.min(1, Math.max(0.7, line.ascent));
    const descent = Math.max(-0.35, Math.min(-0.15, line.descent));
    const [ax, ay] = toUser(line.turn, Math.min(...xs), line.baseline + descent * line.size);
    const [bx, by] = toUser(line.turn, Math.max(...xs), line.baseline + ascent * line.size);
    return { x: Math.min(ax, bx) - view[0], y: view[3] - Math.max(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
  }

  function alongIn(line, piece, index, measure) {
    return alongAt({ pieces: [piece], font: line.font, generic: line.generic }, index, measure);
  }

  /** The character boundary of a line nearest to a point of the unturned page. */
  function indexAt(line, point, view, measure = evenly) {
    const [along] = fromUser(line.turn, view[0] + point.x, view[3] - point.y);
    let low = 0;
    let best = 0;
    let least = Infinity;
    for (; low <= line.text.length; low++) {
      const far = Math.abs(alongAt(line, low, measure) - along);
      if (far < least) [best, least] = [low, far];
    }
    return best;
  }

  /** How far a point is from a line's box: 0 inside. Up and down counts more. */
  function distance(line, point, view) {
    const box = boxOf(line, 0, line.text.length, view);
    const dx = Math.max(box.x - point.x, 0, point.x - box.x - box.w);
    const dy = Math.max(box.y - point.y, 0, point.y - box.y - box.h);
    return line.turn % 180 ? dx * 4 + dy : dy * 4 + dx;
  }

  // --------------------------------------------------------------- lines

  const near = (a, b, size) => Math.abs(a - b) < 0.3 * size;

  // The rows of a text added to the page, as lines.
  function itemLines(item, view, order, measure) {
    const W = view[2] - view[0];
    const H = view[3] - view[1];
    const [ascent, descent] = SHAPES[item.font] ?? SHAPES.sans;
    const share = A.baselineShare(ascent, descent, 1);
    const font = itemFont(item, 100);
    return String(item.text ?? '')
      .split('\n')
      .map((text, row) => {
        const [px, py] = A.frameToPage(item.x + A.TEXT_PAD, item.y + A.TEXT_PAD + (row * A.LINE_HEIGHT + share) * item.size, W, H, item.turn ?? 0);
        const [x0, baseline] = fromUser(item.turn ?? 0, view[0] + px, view[3] - py);
        const width = measure === evenly ? text.length * 0.5 * item.size : (measure(text, font) / 100) * item.size;
        return {
          text,
          turn: item.turn ?? 0,
          x0,
          x1: x0 + width,
          baseline,
          size: item.size,
          ascent,
          descent,
          font,
          pieces: [{ at: 0, str: text, x0, x1: x0 + width, rtl: false }],
          order: order + row * 1e-4,
          item: item.id,
          row,
        };
      })
      .filter((line) => line.text.trim());
  }

  /** The page's lines as it is now, in reading order. */
  function pageLines(own, page, measure = evenly) {
    let lines = own;
    const places = new Map(); // the cover of an edited line -> the line's order
    for (const item of page.items) {
      if (item.role !== 'erase' || !item.line) continue;
      const old = lines.find((l) => l.turn === 0 && near(l.baseline, item.line.baseline, item.line.size) && near(l.x0, item.line.x0, item.line.size));
      if (!old) continue;
      places.set(item.id, old.order);
      lines = lines.filter((l) => l !== old);
    }
    const added = page.items.filter((item) => item.type === 'text');
    if (!added.length) return lines;
    return [...lines, ...added.flatMap((item, i) => itemLines(item, page.view, places.get(item.edits) ?? 1e9 + i, measure))].sort((p, q) => p.order - q.order);
  }

  // -------------------------------------------------------------- blocks

  const ENDS_SENTENCE = /[.!?…:;]["'»“”’)\]]*$/;
  const LIST_ITEM = /^(?:[•◦▪■●○‣⁃·*–—-]\s|\(?(?:\d{1,3}|\p{L})[.)]\s)/u;

  /** Lines (in reading order) as paragraphs, headings and table rows. */
  function blocksOf(lines) {
    const sizes = new Map();
    for (const line of lines) {
      const size = Math.round(line.size * 2) / 2;
      sizes.set(size, (sizes.get(size) ?? 0) + line.text.length);
    }
    const body = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;

    const blocks = [];
    const asides = []; // footnote marks and the like, set above or below a line
    let block = null;
    const begin = (line) => {
      block = { text: '', parts: [], heading: false, aside: false, lead: null, row: false, right: line.x1, left: line.x0 };
      blocks.push(block);
      add(line, '');
    };
    const add = (line, between) => {
      block.text += between;
      block.parts.push({ line, at: block.text.length, from: 0, length: line.text.length });
      block.text += line.text;
      block.right = Math.max(block.right, line.x1);
      block.left = Math.min(block.left, line.x0);
    };

    for (const line of lines) {
      const last = block?.parts.at(-1).line;
      if (!last || last.turn !== line.turn) {
        begin(line);
        continue;
      }
      const drop = last.baseline - line.baseline;
      if (line.size < 0.8 * last.size && Math.abs(drop) < 0.7 * last.size && line.text.length <= 4 && line.x0 >= last.x0 && line.x0 <= last.x1 + last.size) {
        asides.push({ text: line.text, parts: [{ line, at: 0, from: 0, length: line.text.length }], heading: false, aside: true });
        continue;
      }
      const single = block.parts.every(({ line: l }) => near(l.baseline, last.baseline, last.size));
      if (near(drop, 0, last.size) && line.x0 >= last.x1 && single) {
        add(line, '\t'); // the next cell of a table's row
        block.row = true;
        continue;
      }
      const ratio = line.size / last.size;
      const ended = ENDS_SENTENCE.test(last.text);
      const goesOn =
        !block.row &&
        ratio > 0.88 &&
        ratio < 1.14 &&
        drop > 0.5 * last.size &&
        drop < 1.9 * last.size &&
        (block.lead === null || drop < 1.25 * block.lead) &&
        line.x0 < block.right &&
        line.x1 > block.left &&
        !LIST_ITEM.test(line.text) &&
        !(ended && line.x0 > last.x0 + 0.8 * line.size) && // the next paragraph's indent
        !(ended && last.x1 < block.right - 0.2 * (block.right - block.left)); // its last line was short
      if (!goesOn) {
        begin(line);
        continue;
      }
      block.lead ??= drop;
      // A word cut at the end of the line goes back together.
      const cut = /\p{L}[-\u00ad\u2010]$/u.test(block.text) && /^\p{Ll}/u.test(line.text);
      if (cut) {
        block.text = block.text.slice(0, -1);
        block.parts.at(-1).length -= 1;
      }
      add(line, cut ? '' : ' ');
    }
    for (const b of blocks) {
      const size = b.parts[0].line.size;
      b.heading = size > 1.15 * body && b.text.length < 200;
    }
    return [...blocks, ...asides].map(({ text, parts, heading, aside }) => ({ text, parts, heading, aside }));
  }

  /** What of a block's characters from..to each line has: [{ line, from, to }]. */
  function slices(block, from, to) {
    const out = [];
    for (const part of block.parts) {
      const a = Math.max(from, part.at);
      const b = Math.min(to, part.at + part.length);
      if (a < b) out.push({ line: part.line, from: part.from + a - part.at, to: part.from + b - part.at });
    }
    return out;
  }

  // ------------------------------------------------- reading a document

  const PAGE_NUMBER = /^[\s–—|-]*(?:(?:page|стр\.?|страница|seite|p\.)\s*)?\d{1,4}(?:\s*(?:\/|of|от|из|von)\s*\d{1,4})?[\s–—|-]*$/iu;

  /**
   * The document's blocks to read or summarize, in order: without footnote
   * marks, page numbers, and headers and footers (the same words at the top
   * or bottom of three pages or more). pages: [{ key, view, blocks }].
   * [{ text, heading, size, key (the page it ends on), parts: [{ key, index, at }] }]: a paragraph that runs
   * onto the next page is one, its parts the pages' blocks (at: where in text).
   */
  function reading(pages) {
    const margins = new Map(); // what stands in the margins -> on how many pages
    const placeOf = ({ view }, block) => {
      const { line } = block.parts[0];
      if (line.turn !== 0) return null;
      const share = (line.baseline - view[1]) / (view[3] - view[1]);
      return share > 0.9 ? 'top' : share < 0.1 ? 'bottom' : null;
    };
    const tagOf = (page, block) => {
      const place = placeOf(page, block);
      return place && block.text.length < 200 ? `${place}:${block.text.replace(/\d+/g, '#').toLowerCase()}` : null;
    };
    for (const page of pages) {
      for (const tag of new Set(page.blocks.map((block) => tagOf(page, block)))) if (tag) margins.set(tag, (margins.get(tag) ?? 0) + 1);
    }
    const out = [];
    pages.forEach((page) => {
      let first = true;
      page.blocks.forEach((block, index) => {
        if (block.aside) return;
        const tag = tagOf(page, block);
        if (tag && (PAGE_NUMBER.test(block.text) || margins.get(tag) >= 3)) return;
        const before = out.at(-1);
        const { size } = block.parts[0].line;
        const joins = first && before && before.key !== page.key && Math.abs(before.size / size - 1) < 0.12 && !ENDS_SENTENCE.test(before.text) && /^\p{Ll}/u.test(block.text);
        first = false;
        if (joins) {
          const cut = /\p{L}[-\u00ad\u2010]$/u.test(before.text);
          before.text = cut ? before.text.slice(0, -1) + block.text : `${before.text} ${block.text}`;
          before.parts.push({ key: page.key, index, at: before.text.length - block.text.length });
          before.key = page.key;
        } else out.push({ text: block.text, heading: block.heading, size, key: page.key, parts: [{ key: page.key, index, at: 0 }] });
      });
    });
    return out;
  }

  return { toUser, fromUser, letterWidths, placeLetters, boxOf, indexAt, distance, pageLines, blocksOf, slices, reading, itemFont, ENDS_SENTENCE };
});
