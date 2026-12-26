/* Builds the saved PDF from a document's pages and the things added to them,
   with pdf-lib. Also the geometry shared with the page view: where a point of
   a page is when the page is shown turned.

   Runs in the page (a classic script: window.pdfAssemble) and in Node (tests).

   Words used here:
   - view: the page's visible box in PDF user space, [x0, y0, x1, y1] (pdf.js'
     page.view: the crop box). W and H are its width and height in points.
   - page space: that box unturned, origin at its top-left, y down, points.
   - frame `turn`: the page as shown turned clockwise by turn degrees (0, 90,
     180, 270), origin at the top-left of what is seen, y down.
   - an added item (overlay) lives in the frame of the turn the page had when
     it was added: { turn, x, y, w, h } there. It turns with the page later. */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./textedit.js'));
  else root.pdfAssemble = factory(root.pdfTextEdit);
})(typeof self !== 'undefined' ? self : this, function (TextEdit) {
  'use strict';

  const TURNS = [0, 90, 180, 270];
  const normTurn = (deg) => ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  const LINE_HEIGHT = 1.2; // text lines: the same as styles.css .ov-text
  const TEXT_PAD = 2; // points between a text box's edge and its text: also styles.css

  // ------------------------------------------------------------- geometry

  function frameSize(W, H, turn) {
    return turn === 90 || turn === 270 ? { width: H, height: W } : { width: W, height: H };
  }

  function pageToFrame(px, py, W, H, turn) {
    switch (turn) {
      case 90:
        return [H - py, px];
      case 180:
        return [W - px, H - py];
      case 270:
        return [py, W - px];
      default:
        return [px, py];
    }
  }

  function frameToPage(fx, fy, W, H, turn) {
    switch (turn) {
      case 90:
        return [fy, H - fx];
      case 180:
        return [W - fx, H - fy];
      case 270:
        return [W - fy, fx];
      default:
        return [fx, fy];
    }
  }

  // A box of frame `from` as seen in frame `to` (the same page turned otherwise).
  function rectToFrame(rect, W, H, from, to) {
    const corners = [
      [rect.x, rect.y],
      [rect.x + rect.w, rect.y + rect.h],
    ].map(([x, y]) => pageToFrame(...frameToPage(x, y, W, H, from), W, H, to));
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.abs(xs[1] - xs[0]), h: Math.abs(ys[1] - ys[0]) };
  }

  // The matrix [a b c d e f] from an item's own space (origin at its top-left
  // as seen in its turn, x right, y UP, points) to PDF user space.
  function itemMatrix(item, view) {
    const [x0, , , y1] = view;
    const W = view[2] - view[0];
    const H = view[3] - view[1];
    const map = (a, b) => {
      const [px, py] = frameToPage(item.x + a, item.y - b, W, H, item.turn ?? 0);
      return [x0 + px, y1 - py];
    };
    const [e, f] = map(0, 0);
    const [ax, ay] = map(1, 0);
    const [cx, cy] = map(0, 1);
    return [ax - e, ay - f, cx - e, cy - f, e, f];
  }

  // Where the first line's baseline sits below the top of a text line box,
  // as a share of the font size: half the leading, then the ascent (CSS).
  function baselineShare(ascent, descent, unitsPerEm) {
    const content = (ascent - descent) / unitsPerEm;
    return (LINE_HEIGHT - content) / 2 + ascent / unitsPerEm;
  }

  function hexColor(lib, hex, fallback = '#000000') {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '') ?? /^#?([0-9a-f]{6})$/i.exec(fallback);
    const n = parseInt(m[1], 16);
    return lib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }

  // A pen stroke's points (shares of its box, 0..1) as an SVG path in points,
  // smoothed through the midpoints.
  function penPath(points, w, h) {
    const pts = points.map(([x, y]) => [x * w, y * h]);
    if (pts.length === 0) return '';
    const f = (n) => Math.round(n * 100) / 100;
    if (pts.length === 1) return `M ${f(pts[0][0])} ${f(pts[0][1])} L ${f(pts[0][0] + 0.01)} ${f(pts[0][1])}`;
    let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += ` Q ${f(pts[i][0])} ${f(pts[i][1])} ${f(mx)} ${f(my)}`;
    }
    const last = pts[pts.length - 1];
    return `${d} L ${f(last[0])} ${f(last[1])}`;
  }

  // The font a text item is set in: 'sans', 'serif-bold', 'mono-bold-italic'...
  const fontKey = (item) => `${item.font ?? 'sans'}${item.bold ? '-bold' : ''}${item.italic ? '-italic' : ''}`;

  // ------------------------------------------------------------- assembly

  class SaveError extends Error {}

  async function loadPdf(lib, bytes, label) {
    try {
      return await lib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    } catch (err) {
      if (err?.constructor?.name === 'EncryptedPDFError' || /encrypt/i.test(err?.message ?? '')) {
        throw new SaveError(`${label} is protected with a password or permissions, so pdf++ can't save changes to it.`);
      }
      throw new SaveError(`${label} could not be read for saving: ${err?.message ?? err}`);
    }
  }

  /**
   * job: {
   *   primary: source id of the opened file, or null (a new document),
   *   sources: { id: { bytes: Uint8Array, name } },
   *   images: { id: { bytes: Uint8Array, type: 'png' | 'jpg' } },
   *   fonts: { 'sans' | 'sans-bold' | 'serif' | ...: Uint8Array },
   *   pages: [{ kind: 'pdf', source, index, rotation, view, items }
   *          | { kind: 'image', image, rotation, view, items }
   *          | { kind: 'blank', rotation, view, items }],
   * }
   * rotation is the page's whole turn, its own included. Returns Uint8Array.
   */
  async function assemble(lib, fontkit, job) {
    if (!job.pages.length) throw new SaveError('A PDF needs at least one page.');
    const { PDFDocument, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = lib;

    const out = job.primary ? await loadPdf(lib, job.sources[job.primary].bytes, `"${job.sources[job.primary].name}"`) : await PDFDocument.create();
    out.registerFontkit(fontkit);
    out.setProducer('pdf++');
    out.setModificationDate(new Date());

    // The opened file's pages as they are, and copies of what is needed from
    // other PDFs: one copy call per file, so shared fonts are copied once.
    const ownPages = job.primary ? out.getPages() : [];
    const usedOwn = new Set();
    const copies = new Map(); // `${source}:${n}` -> PDFPage, n-th page of the pages list
    const wanted = new Map(); // source -> [[pageIndexInSource, listIndex]]
    job.pages.forEach((page, i) => {
      if (page.kind !== 'pdf') return;
      if (page.source === job.primary) {
        if (page.index >= ownPages.length) throw new SaveError('A page of the PDF could not be found for saving.');
        if (!usedOwn.has(page.index)) {
          usedOwn.add(page.index);
          return;
        }
      }
      if (!wanted.has(page.source)) wanted.set(page.source, []);
      wanted.get(page.source).push([page.index, i]);
    });
    for (const [sourceId, list] of wanted) {
      const source = job.sources[sourceId];
      const from = sourceId === job.primary ? out : await loadPdf(lib, source.bytes, `"${source.name}"`);
      if (list.some(([index]) => index >= from.getPageCount())) throw new SaveError(`A page of "${source.name}" could not be found for saving.`);
      const copied = await out.copyPages(from, list.map(([index]) => index));
      list.forEach(([, listIndex], k) => copies.set(listIndex, copied[k]));
    }

    // Empty the page tree, then put the pages in, in their new order.
    for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);

    const embeddedImages = new Map();
    const embedImage = async (id) => {
      if (!embeddedImages.has(id)) {
        const image = job.images[id];
        if (!image) throw new SaveError('A picture is missing.');
        embeddedImages.set(id, image.type === 'jpg' ? await out.embedJpg(image.bytes) : await out.embedPng(image.bytes));
      }
      return embeddedImages.get(id);
    };
    const embeddedFonts = new Map();
    const embedFont = async (key) => {
      if (!embeddedFonts.has(key)) {
        const bytes = job.fonts?.[key];
        if (!bytes) throw new SaveError(`The font for "${key}" text is missing.`);
        embeddedFonts.set(key, await out.embedFont(bytes, { subset: true }));
      }
      return embeddedFonts.get(key);
    };

    const ownUsed = new Set();
    for (let i = 0; i < job.pages.length; i++) {
      const page = job.pages[i];
      const W = page.view[2] - page.view[0];
      const H = page.view[3] - page.view[1];
      let target;
      if (page.kind === 'pdf') {
        if (page.source === job.primary && !ownUsed.has(page.index) && !copies.has(i)) {
          ownUsed.add(page.index);
          target = out.addPage(ownPages[page.index]);
        } else {
          target = out.addPage(copies.get(i));
        }
      } else {
        target = out.addPage([W, H]);
        if (page.kind === 'image') target.drawImage(await embedImage(page.image), { x: 0, y: 0, width: W, height: H });
      }
      target.setRotation(degrees(normTurn(page.rotation ?? 0)));
      if (page.items?.length) await drawItems(lib, target, page, { embedImage, embedFont });
    }

    prune(lib, out);
    return out.save({ useObjectStreams: true });

    async function drawItems(lib, target, page, embed) {
      // The page's own content may leave the graphics state changed: wrap it
      // in q/Q so what is added here is placed in plain user space.
      // Lines of the PDF's own text that were edited: taken out of the page.
      // A line that can't be (no longer) is covered instead, as on screen.
      const erased = new Set();
      for (const item of page.items) {
        if (item.type === 'rect' && item.erase && TextEdit.eraseLine(lib, target, item.erase)) erased.add(item.id);
      }

      const ctx = target.doc.context;
      target.node.normalize();
      const start = ctx.register(ctx.contentStream([pushGraphicsState()]));
      const end = ctx.register(ctx.contentStream([popGraphicsState()]));
      target.node.wrapContentStreams(start, end);

      for (const item of page.items) {
        if (erased.has(item.id)) continue;
        const m = itemMatrix(item, page.view);
        target.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m));
        await drawItem(lib, target, item, embed);
        target.pushOperators(popGraphicsState());
      }
    }
  }

  async function drawItem(lib, target, item, embed) {
    const { w, h } = item;
    switch (item.type) {
      case 'text': {
        const font = await embed.embedFont(fontKey(item));
        const size = item.size ?? 14;
        const fk = font.embedder?.font;
        const share = fk ? baselineShare(fk.ascent, fk.descent, fk.unitsPerEm) : 0.95;
        const color = hexColor(lib, item.color);
        String(item.text ?? '')
          .replace(/\r/g, '')
          .split('\n')
          .forEach((line, i) => {
            if (!line) return;
            target.drawText(line, {
              x: TEXT_PAD,
              y: -(TEXT_PAD + i * size * LINE_HEIGHT + size * share),
              size,
              font,
              color,
            });
          });
        break;
      }
      case 'image':
        target.drawImage(await embed.embedImage(item.image), { x: 0, y: -h, width: w, height: h });
        break;
      case 'rect':
        target.drawRectangle({
          x: 0,
          y: -h,
          width: w,
          height: h,
          color: hexColor(lib, item.fill, '#ffffff'),
          opacity: item.opacity ?? 1,
          blendMode: item.blend === 'multiply' ? lib.BlendMode.Multiply : lib.BlendMode.Normal,
        });
        break;
      case 'pen': {
        const d = penPath(item.points ?? [], w, h);
        if (!d) break;
        target.drawSvgPath(d, {
          x: 0,
          y: 0,
          borderColor: hexColor(lib, item.color),
          borderWidth: item.width ?? 2,
          borderOpacity: item.opacity ?? 1,
          borderLineCap: lib.LineCapStyle.Round,
        });
        break;
      }
      default:
        break;
    }
  }

  // Drops every object no longer reachable from the document (removed pages,
  // their content and resources), so deleted pages really leave the file.
  // Links, bookmarks and the like that still point at a removed page lose
  // that pointer.
  function prune(lib, doc) {
    const { PDFRef, PDFDict, PDFArray, PDFStream, PDFName, PDFNull } = lib;
    const ctx = doc.context;
    const tag = (ref) => `${ref.objectNumber} ${ref.generationNumber}`;
    const kept = new Set(doc.getPages().map((page) => tag(page.ref)));
    const TYPE = PDFName.of('Type');
    const PAGE = PDFName.of('Page');
    const isRemovedPage = (ref) => {
      if (kept.has(tag(ref))) return false;
      const target = ctx.lookup(ref);
      return target instanceof PDFDict && target.get(TYPE) === PAGE;
    };

    const reached = new Set();
    const queue = [];
    const reach = (ref) => {
      const key = tag(ref);
      if (reached.has(key)) return;
      reached.add(key);
      const target = ctx.lookup(ref);
      if (target) queue.push(target);
    };
    const { Root, Info } = ctx.trailerInfo;
    for (const ref of [Root, Info]) if (ref instanceof PDFRef) reach(ref);

    while (queue.length) {
      let obj = queue.pop();
      if (obj instanceof PDFStream) obj = obj.dict;
      if (obj instanceof PDFDict) {
        for (const [key, value] of obj.entries()) {
          if (value instanceof PDFRef) {
            if (isRemovedPage(value)) obj.delete(key);
            else reach(value);
          } else if (value instanceof PDFDict || value instanceof PDFArray) queue.push(value);
        }
      } else if (obj instanceof PDFArray) {
        for (let i = 0; i < obj.size(); i++) {
          const value = obj.get(i);
          if (value instanceof PDFRef) {
            if (isRemovedPage(value)) obj.set(i, PDFNull);
            else reach(value);
          } else if (value instanceof PDFDict || value instanceof PDFArray) queue.push(value);
        }
      }
    }

    for (const [ref] of ctx.enumerateIndirectObjects()) {
      if (!reached.has(tag(ref))) ctx.delete(ref);
    }
  }

  return {
    TURNS,
    LINE_HEIGHT,
    fontKey,
    TEXT_PAD,
    SaveError,
    normTurn,
    frameSize,
    pageToFrame,
    frameToPage,
    rectToFrame,
    itemMatrix,
    baselineShare,
    penPath,
    assemble,
    prune,
  };
});
