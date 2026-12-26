/* Changing the text a PDF came with: finding a line of it, and taking it out
   of the page so new words can be written in its place.

   A PDF page is a list of drawing instructions ("operators"); its text is
   drawn by Tj / TJ / ' / " with the font, size and position set by the
   instructions before them. This reads those instructions, follows the text
   position (which needs each letter's width, from the font), and finds the
   ones that draw a given line. Taking the line out replaces each of them
   with an invisible move of the same length, so the text after it on the
   page stays exactly where it was.

   Runs in the page (window.pdfTextEdit) and in Node (tests, and saving).
   Works on pdf-lib objects; `lib` is pdf-lib. */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.pdfTextEdit = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------- reading

  const WS = new Set([0, 9, 10, 12, 13, 32]);
  const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
  const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

  /** The operators of a content stream: { op, args, start, end } (byte offsets of the whole instruction). */
  function parseOps(bytes) {
    const ops = [];
    const n = bytes.length;
    let i = 0;
    let args = [];
    let argsStart = -1;
    const stack = []; // open arrays and dictionaries
    const push = (value, start) => {
      if (stack.length) stack[stack.length - 1].items.push(value);
      else {
        if (argsStart < 0) argsStart = start;
        args.push(value);
      }
    };
    while (i < n) {
      const c = bytes[i];
      if (WS.has(c)) {
        i++;
        continue;
      }
      if (c === 0x25) {
        while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++;
        continue;
      }
      const start = i;
      if (c === 0x28) {
        const out = [];
        let depth = 1;
        i++;
        while (i < n) {
          const b = bytes[i];
          if (b === 0x5c) {
            const e = bytes[i + 1];
            i += 2;
            if (e === 0x6e) out.push(10);
            else if (e === 0x72) out.push(13);
            else if (e === 0x74) out.push(9);
            else if (e === 0x62) out.push(8);
            else if (e === 0x66) out.push(12);
            else if (e === 0x0d) {
              if (bytes[i] === 0x0a) i++;
            } else if (e === 0x0a) {
              /* a line break that continues the string */
            } else if (e >= 0x30 && e <= 0x37) {
              let v = e - 0x30;
              for (let k = 0; k < 2 && bytes[i] >= 0x30 && bytes[i] <= 0x37; k++) v = v * 8 + bytes[i++] - 0x30;
              out.push(v & 255);
            } else out.push(e);
            continue;
          }
          if (b === 0x28) depth++;
          else if (b === 0x29 && --depth === 0) {
            i++;
            break;
          }
          out.push(b);
          i++;
        }
        push({ str: Uint8Array.from(out) }, start);
        continue;
      }
      if (c === 0x3c) {
        if (bytes[i + 1] === 0x3c) {
          stack.push({ items: [], start });
          i += 2;
          continue;
        }
        i++;
        let hex = '';
        while (i < n && bytes[i] !== 0x3e) {
          if (!WS.has(bytes[i])) hex += String.fromCharCode(bytes[i]);
          i++;
        }
        i++;
        if (hex.length % 2) hex += '0';
        const out = new Uint8Array(hex.length / 2);
        for (let k = 0; k < out.length; k++) out[k] = parseInt(hex.substr(k * 2, 2), 16) || 0;
        push({ str: out }, start);
        continue;
      }
      if (c === 0x3e && bytes[i + 1] === 0x3e) {
        i += 2;
        const d = stack.pop();
        push({ dict: d?.items ?? [] }, d?.start ?? start);
        continue;
      }
      if (c === 0x5b) {
        stack.push({ items: [], start });
        i++;
        continue;
      }
      if (c === 0x5d) {
        i++;
        const a = stack.pop();
        push({ array: a?.items ?? [] }, a?.start ?? start);
        continue;
      }
      if (c === 0x2f) {
        i++;
        let s = '';
        while (i < n && !WS.has(bytes[i]) && !DELIM.has(bytes[i])) s += String.fromCharCode(bytes[i++]);
        push({ name: s.replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) }, start);
        continue;
      }
      let s = '';
      while (i < n && !WS.has(bytes[i]) && !DELIM.has(bytes[i])) s += String.fromCharCode(bytes[i++]);
      if (!s) {
        i++; // a stray ) } {
        continue;
      }
      if (NUMBER.test(s)) push(parseFloat(s), start);
      else if (s === 'true' || s === 'false') push(s === 'true', start);
      else if (s === 'null') push(null, start);
      else if (stack.length) stack[stack.length - 1].items.push({ op: s });
      else {
        ops.push({ op: s, args, start: argsStart >= 0 ? argsStart : start, end: i });
        args = [];
        argsStart = -1;
        if (s === 'ID') {
          // An inline image's data runs to "EI" between white space.
          let j = i + 1;
          while (j < n - 1 && !(bytes[j] === 0x45 && bytes[j + 1] === 0x49 && WS.has(bytes[j - 1]) && (j + 2 >= n || WS.has(bytes[j + 2]) || DELIM.has(bytes[j + 2])))) j++;
          ops.push({ op: 'EI', args: [], start: i, end: Math.min(n, j + 2) });
          i = j + 2;
        }
      }
    }
    return ops;
  }

  // ---------------------------------------------------------------- fonts

  const STANDARD_ALIASES = {
    Arial: 'Helvetica',
    ArialMT: 'Helvetica',
    'Arial,Bold': 'Helvetica-Bold',
    'Arial-BoldMT': 'Helvetica-Bold',
    'Arial,Italic': 'Helvetica-Oblique',
    'Arial-ItalicMT': 'Helvetica-Oblique',
    'Arial,BoldItalic': 'Helvetica-BoldOblique',
    'Arial-BoldItalicMT': 'Helvetica-BoldOblique',
    TimesNewRoman: 'Times-Roman',
    TimesNewRomanPSMT: 'Times-Roman',
    'TimesNewRoman,Bold': 'Times-Bold',
    'TimesNewRomanPS-BoldMT': 'Times-Bold',
    'TimesNewRoman,Italic': 'Times-Italic',
    'TimesNewRomanPS-ItalicMT': 'Times-Italic',
    CourierNew: 'Courier',
    CourierNewPSMT: 'Courier',
    'CourierNew,Bold': 'Courier-Bold',
    'CourierNewPS-BoldMT': 'Courier-Bold',
  };

  function helpers(lib, ctx) {
    const { PDFName, PDFNumber, PDFArray, PDFDict } = lib;
    const look = (v) => (v ? ctx.lookup(v) : undefined);
    const get = (dict, key) => look(dict?.get(PDFName.of(key)));
    const num = (v, fallback = null) => (v instanceof PDFNumber ? v.asNumber() : fallback);
    const name = (v) => (v instanceof PDFName ? v.decodeText() : null);
    const arr = (v) => (v instanceof PDFArray ? v.asArray().map(look) : null);
    const dict = (v) => (v instanceof PDFDict ? v : null);
    return { get, num, name, arr, dict, look };
  }

  /**
   * How to read a font's text: { bytes per code, width(code) as a share of
   * the font size, baseFont } or null when pdf++ can't tell the widths.
   */
  function fontInfo(lib, ctx, font) {
    const h = helpers(lib, ctx);
    if (!h.dict(font)) return null;
    const subtype = h.name(h.get(font, 'Subtype'));
    const baseFont = h.name(h.get(font, 'BaseFont')) ?? '';
    if (subtype === 'Type0') {
      if (h.name(h.get(font, 'Encoding')) !== 'Identity-H') return null;
      const cid = h.arr(h.get(font, 'DescendantFonts'))?.[0];
      if (!h.dict(cid)) return null;
      const dw = h.num(h.get(cid, 'DW'), 1000);
      const widths = new Map();
      const w = h.arr(h.get(cid, 'W')) ?? [];
      for (let i = 0; i < w.length; ) {
        const first = h.num(w[i]);
        const next = w[i + 1];
        if (first === null) break;
        if (next instanceof lib.PDFArray) {
          h.arr(next).forEach((v, k) => widths.set(first + k, h.num(v, dw)));
          i += 2;
        } else {
          const last = h.num(next);
          const width = h.num(w[i + 2], dw);
          for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, width);
          i += 3;
        }
      }
      return { bytes: 2, baseFont, width: (code) => (widths.get(code) ?? dw) / 1000 };
    }

    const first = h.num(h.get(font, 'FirstChar'), 0);
    const widths = h.arr(h.get(font, 'Widths'));
    if (subtype === 'Type3') {
      const scale = h.num(h.arr(h.get(font, 'FontMatrix'))?.[0], 0.001);
      if (!widths) return null;
      return { bytes: 1, baseFont, width: (code) => h.num(widths[code - first], 0) * scale };
    }
    if (widths) {
      const missing = h.num(h.get(h.dict(h.get(font, 'FontDescriptor')), 'MissingWidth'), 0);
      return { bytes: 1, baseFont, width: (code) => h.num(widths[code - first], missing) / 1000 };
    }
    // One of the 14 standard fonts, which may come without widths.
    const standard = STANDARD_ALIASES[baseFont] ?? baseFont;
    if (!lib.isStandardFont?.(standard)) return null;
    const embedder = lib.StandardFontEmbedder.for(standard);
    const names = new Map();
    for (const [, [code, glyph]] of Object.entries(embedder.encoding.unicodeMappings)) if (!names.has(code)) names.set(code, glyph);
    const encoding = h.get(font, 'Encoding');
    const differences = h.dict(encoding) ? h.arr(h.get(encoding, 'Differences')) : null;
    if (differences) {
      let code = 0;
      for (const v of differences) {
        if (v instanceof lib.PDFNumber) code = v.asNumber();
        else if (v instanceof lib.PDFName) names.set(code++, v.decodeText());
      }
    }
    return {
      bytes: 1,
      baseFont,
      width: (code) => (embedder.font.getWidthOfGlyph(names.get(code) ?? '') ?? 500) / 1000,
    };
  }

  /** The look of a font from its name: { font: 'sans' | 'serif' | 'mono', bold, italic }. */
  function fontLook(baseFont, generic = '') {
    const name = String(baseFont ?? '').replace(/^[A-Z]{6}\+/, '');
    const bold = /bold|black|heavy|semibold|demi|[-,]bd\b/i.test(name);
    const italic = /italic|oblique|[-,]it\b/i.test(name);
    let font = 'sans';
    if (/courier|mono|consol|menlo|typewriter|lucidaconsole/i.test(name) || (!name && generic === 'monospace')) font = 'mono';
    else if (!/sans/i.test(name) && /times|georgia|garamond|cambria|serif|roman|antiqua|palatino|minion|baskerville|century|bodoni|literata|merriweather|bookman|charter/i.test(name)) font = 'serif';
    else if (!name && generic === 'serif') font = 'serif';
    return { font, bold, italic };
  }

  // ---------------------------------------------------------- following

  const mul = (m, n) => [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
  const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const IDENTITY = [1, 0, 0, 1, 0, 0];

  const hex2 = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
  const rgbHex = (r, g, b) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  function colorOf(values) {
    if (values.length === 1) return rgbHex(values[0], values[0], values[0]);
    if (values.length === 3) return rgbHex(...values);
    if (values.length === 4) {
      const [c, m, y, k] = values;
      return rgbHex((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));
    }
    return null;
  }

  /**
   * The page's content streams, decoded, and every piece of text drawn in
   * them: { streams: [{ index, bytes, ops }], runs: [{ stream, op, start,
   * end, args, x0, y, x1, size, horizontal, mode, fill, baseFont, glyphs,
   * advance, tfs, th }] }, in PDF user space. null if a stream can't be read.
   */
  function readPage(lib, page) {
    const ctx = page.doc.context;
    const h = helpers(lib, ctx);
    const node = page.node;
    node.normalize(); // inherited resources onto the page, its contents as a list
    const resources = node.Resources() ?? h.dict(h.get(node, 'Resources'));
    const fonts = h.dict(h.get(resources, 'Font'));
    const colorSpaces = h.dict(h.get(resources, 'ColorSpace'));
    const contents = node.Contents();
    const refs = contents instanceof lib.PDFArray ? contents.asArray() : contents ? [node.get(lib.PDFName.of('Contents'))] : [];

    const streams = [];
    for (let index = 0; index < refs.length; index++) {
      const stream = h.look(refs[index]);
      let bytes;
      try {
        if (stream instanceof lib.PDFRawStream) bytes = lib.decodePDFRawStream(stream).decode();
        else if (stream instanceof lib.PDFContentStream) bytes = stream.getUnencodedContents();
        else return null;
      } catch {
        return null;
      }
      streams.push({ index, bytes, ops: parseOps(bytes) });
    }

    const fontCache = new Map();
    const fontFor = (resName) => {
      if (!fontCache.has(resName)) fontCache.set(resName, fontInfo(lib, ctx, h.dict(h.get(fonts, resName))));
      return fontCache.get(resName);
    };
    // Components of a colour space set with cs: from its name or resource.
    const componentsOf = (csName) => {
      if (csName === 'DeviceGray' || csName === 'CalGray' || csName === 'G') return 1;
      if (csName === 'DeviceRGB' || csName === 'CalRGB' || csName === 'RGB') return 3;
      if (csName === 'DeviceCMYK' || csName === 'CMYK') return 4;
      const cs = h.get(colorSpaces, csName);
      const parts = h.arr(cs);
      if (parts && h.name(parts[0]) === 'ICCBased') return h.num(h.get(parts[1]?.dict ?? parts[1], 'N'), null);
      return null;
    };

    let gs = { ctm: IDENTITY, fill: '#000000', fillN: 1, tc: 0, tw: 0, th: 1, tl: 0, font: null, tfs: 0, mode: 0, rise: 0 };
    const stack = [];
    let tm = IDENTITY;
    let tlm = IDENTITY;
    let lost = false; // the text position after letters of an unknown font
    const runs = [];

    const nextLine = () => {
      tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
      tm = tlm;
      lost = false;
    };

    const show = (s, op) => {
      const info = gs.font ? fontFor(gs.font) : null;
      const m = mul(tm, gs.ctm);
      const [x0, y] = apply(m, 0, gs.rise);
      let advance = 0;
      let glyphs = 0;
      const pieces = op.op === 'TJ' ? op.args[0]?.array ?? [] : [s];
      for (const piece of pieces) {
        if (typeof piece === 'number') {
          advance -= (piece / 1000) * gs.tfs * gs.th;
          continue;
        }
        const str = piece?.str;
        if (!str) continue;
        if (!info) {
          glyphs += str.length;
          advance = NaN;
          continue;
        }
        for (let k = 0; k + info.bytes <= str.length; k += info.bytes) {
          const code = info.bytes === 2 ? (str[k] << 8) | str[k + 1] : str[k];
          const space = info.bytes === 1 && code === 32 ? gs.tw : 0;
          advance += (info.width(code) * gs.tfs + gs.tc + space) * gs.th;
          glyphs++;
        }
      }
      const known = Number.isFinite(advance);
      const [x1] = known ? apply(m, advance, gs.rise) : [null];
      runs.push({
        stream: op.stream,
        op: op.op,
        args: op.args,
        start: op.start,
        end: op.end,
        x0,
        y,
        x1,
        size: Math.abs(gs.tfs) * Math.hypot(m[2], m[3]),
        horizontal: Math.abs(m[1]) < 1e-3 * Math.abs(m[0]) && Math.abs(m[2]) < 1e-3 * Math.abs(m[3]) && m[0] > 0 && m[3] > 0,
        mode: gs.mode,
        fill: gs.fill,
        baseFont: info?.baseFont ?? null,
        glyphs,
        advance: known ? advance : null,
        tfs: gs.tfs,
        th: gs.th,
        lost,
      });
      if (known) tm = mul([1, 0, 0, 1, advance, 0], tm);
      else lost = true;
    };

    for (const { index, ops } of streams) {
      for (const op of ops) {
        op.stream = index;
        const a = op.args;
        const n = (k) => (typeof a[k] === 'number' ? a[k] : 0);
        switch (op.op) {
          case 'q':
            stack.push({ ...gs });
            break;
          case 'Q':
            if (stack.length) gs = stack.pop();
            break;
          case 'cm':
            gs.ctm = mul([n(0), n(1), n(2), n(3), n(4), n(5)], gs.ctm);
            break;
          case 'BT':
            tm = IDENTITY;
            tlm = IDENTITY;
            lost = false;
            break;
          case 'Tf':
            gs.font = a[0]?.name ?? null;
            gs.tfs = n(1);
            break;
          case 'Tc':
            gs.tc = n(0);
            break;
          case 'Tw':
            gs.tw = n(0);
            break;
          case 'Tz':
            gs.th = n(0) / 100;
            break;
          case 'TL':
            gs.tl = n(0);
            break;
          case 'Ts':
            gs.rise = n(0);
            break;
          case 'Tr':
            gs.mode = n(0);
            break;
          case 'Td':
            tlm = mul([1, 0, 0, 1, n(0), n(1)], tlm);
            tm = tlm;
            lost = false;
            break;
          case 'TD':
            gs.tl = -n(1);
            tlm = mul([1, 0, 0, 1, n(0), n(1)], tlm);
            tm = tlm;
            lost = false;
            break;
          case 'Tm':
            tlm = [n(0), n(1), n(2), n(3), n(4), n(5)];
            tm = tlm;
            lost = false;
            break;
          case 'T*':
            nextLine();
            break;
          case 'Tj':
            show(a[0], op);
            break;
          case 'TJ':
            show(null, op);
            break;
          case "'":
            nextLine();
            show(a[0], op);
            break;
          case '"':
            gs.tw = n(0);
            gs.tc = n(1);
            nextLine();
            show(a[2], op);
            break;
          case 'g':
            gs.fill = colorOf([n(0)]);
            gs.fillN = 1;
            break;
          case 'rg':
            gs.fill = colorOf([n(0), n(1), n(2)]);
            gs.fillN = 3;
            break;
          case 'k':
            gs.fill = colorOf([n(0), n(1), n(2), n(3)]);
            gs.fillN = 4;
            break;
          case 'cs':
            gs.fillN = componentsOf(a[0]?.name);
            gs.fill = gs.fillN === 4 ? '#000000' : gs.fillN ? '#000000' : null;
            break;
          case 'sc':
          case 'scn': {
            const values = a.filter((v) => typeof v === 'number');
            gs.fill = gs.fillN && values.length === gs.fillN ? colorOf(values) : null;
            break;
          }
          default:
            break;
        }
      }
    }
    return { streams, runs };
  }

  // ---------------------------------------------------------------- lines

  /**
   * Lines of text from pdf.js' getTextContent(): horizontal text only, the
   * kind that can be edited.
   * [{ text, x0, x1, baseline, size, ascent, descent, generic, pieces, order }]
   * in PDF user space. pieces: [{ at, str, x0, x1, rtl, font, em }], at: where in text it
   * starts; order: its place among what the page draws (the reading order).
   */
  function linesFromTextContent(content) {
    const pieces = [];
    content.items.forEach((item, order) => {
      if (typeof item.str !== 'string' || !item.transform) return;
      const [a, b, c, d, e, f] = item.transform;
      if (!(a > 0 && d > 0 && Math.abs(b) < 0.01 * a && Math.abs(c) < 0.01 * d)) return;
      pieces.push(pieceOf(content, item, order, e, f, d));
    });
    return groupLines(pieces);
  }

  /**
   * Every line, whichever way it runs, for finding, selecting and reading:
   * as above, with turn: 0 (left to right), 90 (up the page), 180 or 270
   * (down). x0, x1 and baseline are then along and across the line
   * (src/shared/pagetext.js, toUser, turns them back).
   */
  function allLinesFromTextContent(content) {
    const byTurn = new Map([[0, []], [90, []], [180, []], [270, []]]);
    content.items.forEach((item, order) => {
      if (typeof item.str !== 'string' || !item.transform) return;
      const [a, b, c, d, e, f] = item.transform;
      const size = Math.hypot(c, d);
      if (!(size > 0)) return;
      const turn = ((Math.round(Math.atan2(b, a) / (Math.PI / 2)) * 90) % 360 + 360) % 360;
      const [along, across] = { 0: [e, f], 90: [f, -e], 180: [-e, -f], 270: [-f, e] }[turn];
      byTurn.get(turn).push(pieceOf(content, item, order, along, across, size));
    });
    const lines = [];
    for (const [turn, pieces] of byTurn) for (const line of groupLines(pieces)) lines.push({ ...line, turn });
    return lines.sort((p, q) => p.order - q.order);
  }

  const pieceOf = (content, item, order, x, y, size) => ({
    str: item.str,
    x0: x,
    x1: x + item.width,
    baseline: y,
    size,
    style: content.styles?.[item.fontName] ?? {},
    rtl: item.dir === 'rtl',
    font: item.fontName, // pdf.js's name for the PDF's font
    em: Math.hypot(item.transform[0], item.transform[1]), // its size along the line
    order,
  });

  function groupLines(pieces) {
    pieces.sort((p, q) => q.baseline - p.baseline || p.x0 - q.x0);
    const lines = [];
    for (const p of pieces) {
      // pdf.js marks gaps with pieces of white space (one may span the gap
      // between two columns): left out; spaces go back by the gaps below.
      if (!p.str.trim()) continue;
      const line = lines.find((l) => Math.abs(l.baseline - p.baseline) < 0.3 * Math.min(l.size, p.size) && p.x0 <= l.x1 + 1.2 * l.size && p.x1 >= l.x0 - 1.2 * l.size);
      if (line) {
        line.pieces.push(p);
        line.x0 = Math.min(line.x0, p.x0);
        line.x1 = Math.max(line.x1, p.x1);
        line.size = Math.max(line.size, p.size);
      } else lines.push({ baseline: p.baseline, x0: p.x0, x1: p.x1, size: p.size, pieces: [p] });
    }
    return lines
      .map((line) => {
        const main = line.pieces.reduce((first, p) => (p.x0 < first.x0 ? p : first));
        const rtl = line.pieces.filter((p) => p.rtl).length * 2 > line.pieces.length;
        line.pieces.sort((p, q) => (rtl ? q.x1 - p.x1 : p.x0 - q.x0));
        let text = '';
        let end = null;
        const placed = [];
        for (const p of line.pieces) {
          const gap = end === null ? 0 : rtl ? end - p.x1 : p.x0 - end;
          if (gap > 0.2 * line.size && !text.endsWith(' ') && !p.str.startsWith(' ')) text += ' ';
          placed.push({ at: text.length, str: p.str, x0: p.x0, x1: p.x1, rtl: p.rtl, font: p.font, em: p.em });
          text += p.str;
          end = rtl ? p.x0 : p.x1;
        }
        const lead = text.length - text.trimStart().length;
        for (const p of placed) p.at -= lead; // text is trimmed
        return {
          text: text.trim(),
          x0: line.x0,
          x1: line.x1,
          baseline: line.baseline,
          size: line.size,
          ascent: main.style.ascent ?? 0.9,
          descent: main.style.descent ?? -0.22,
          generic: main.style.fontFamily ?? '',
          pieces: placed,
          order: Math.min(...line.pieces.map((p) => p.order)),
        };
      })
      .filter((line) => line.text);
  }

  /**
   * The runs that draw a line, and whether they can be taken out on their
   * own: { ok, runs, reason } where reason is why not: 'missing' (drawn
   * elsewhere, as in a graphic), 'font', 'hidden' (a scan's text layer),
   * 'shared' (drawn together with other text).
   */
  function matchLine(read, line) {
    if (!read) return { ok: false, reason: 'missing', runs: [] };
    const tol = 0.3 * line.size;
    const near = read.runs.filter(
      (r) => r.glyphs > 0 && r.horizontal && Math.abs(r.y - line.baseline) < tol && r.x0 < line.x1 + tol && (r.x1 ?? r.x0) > line.x0 - tol,
    );
    if (!near.length) return { ok: false, reason: 'missing', runs: [] };
    if (near.some((r) => r.advance === null || r.lost)) return { ok: false, reason: 'font', runs: near };
    if (near.some((r) => r.mode === 3 || r.mode >= 4)) return { ok: false, reason: 'hidden', runs: near };
    // Spaces before or after the words may be in the same run; more than that is other text.
    const slack = Math.max(tol, 0.6 * line.size);
    if (near.some((r) => r.x0 < line.x0 - slack || r.x1 > line.x1 + slack)) return { ok: false, reason: 'shared', runs: near };
    const from = Math.min(...near.map((r) => r.x0));
    const to = Math.max(...near.map((r) => r.x1));
    if (from > line.x0 + tol || to < line.x1 - tol) return { ok: false, reason: 'missing', runs: near };
    return { ok: true, runs: near };
  }

  const fmt = (v) => (Math.round(v * 1000) / 1000).toString();
  const ascii = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));

  // What a text instruction becomes when its letters go: the same move, unseen.
  function replacement(run) {
    const scale = run.tfs * run.th;
    const move = scale ? `[${fmt((-run.advance * 1000) / scale)}] TJ` : '';
    if (run.op === "'") return ` T* ${move} `;
    if (run.op === '"') {
      const [aw, ac] = run.args;
      return ` ${fmt(Number(aw) || 0)} Tw ${fmt(Number(ac) || 0)} Tc T* ${move} `;
    }
    return ` ${move} `;
  }

  /**
   * Takes a line out of the page: its text instructions become invisible
   * moves, in new content streams (the old ones may be shared with other
   * pages). True if done; false (the page untouched) if the line can't be
   * found or taken out on its own.
   */
  function eraseLine(lib, page, line) {
    const read = readPage(lib, page);
    const match = matchLine(read, line);
    if (!match.ok) return false;
    const ctx = page.doc.context;
    const contents = page.node.Contents();
    if (!(contents instanceof lib.PDFArray)) return false;
    const byStream = new Map();
    for (const run of match.runs) {
      if (!byStream.has(run.stream)) byStream.set(run.stream, []);
      byStream.get(run.stream).push(run);
    }
    for (const [index, runs] of byStream) {
      const { bytes } = read.streams.find((s) => s.index === index);
      runs.sort((p, q) => p.start - q.start);
      const parts = [];
      let at = 0;
      for (const run of runs) {
        parts.push(bytes.subarray(at, run.start), ascii(replacement(run)));
        at = run.end;
      }
      parts.push(bytes.subarray(at));
      const total = parts.reduce((sum, p) => sum + p.length, 0);
      const out = new Uint8Array(total);
      let pos = 0;
      for (const p of parts) {
        out.set(p, pos);
        pos += p.length;
      }
      contents.set(index, ctx.register(ctx.flateStream(out)));
    }
    return true;
  }

  return { parseOps, fontInfo, fontLook, readPage, linesFromTextContent, allLinesFromTextContent, matchLine, eraseLine };
});
