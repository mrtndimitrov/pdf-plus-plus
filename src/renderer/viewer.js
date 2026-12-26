// The main view: the document's pages one under another, drawn as they come
// into view, with what has been added to them. The tools work here: select,
// move and resize items, type text, drag out highlights and covers, draw.
import { drawPdfPage, PX_PER_PT } from './render.js';
import { pageFrame, newId } from './doc.js';
import { drawItems, penSvg, toItemFrame, userBoxSeen } from './items.js';
import { measure } from './text.js';

const A = window.pdfAssemble;
const T = window.pdfPageText;
export const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const MIN_SIZE = 4; // points: the smallest box a drag makes

// Where the baseline sits in a line of each font PDF++ writes with (ascent,
// descent, units per em: Liberation Sans, Times New Roman, Courier New, the
// same in bold and italic). Saving reads them from the fonts themselves.
const METRICS = { sans: [1854, -434, 2048], serif: [1825, -443, 2048], mono: [1705, -615, 2048] };

export class Viewer {
  /**
   * hooks: {
   *   changed(pageKeys | null): items or pages changed here (thumbnails redraw),
   *   pageClicked(key, event), current(key), itemSelected(item | null),
   *   style(): the tool settings { font, size, bold, colors, width },
   *   editing(isEditing),
   *   lineAt(page, point): the PDF's line of text there if known yet (Edit text),
   *   findLine(page, point): Promise of { line, look, color, replace, reason },
   *   lineEditing(info): a line of the PDF is being edited (for the status bar),
   *   pressed(event, page, point, clicked): the button went down on a page with
   *     the Select tool: text is selected, or else clicked() is called,
   *   overText(page, point): is there text there to select,
   *   pageShown(page): a page came into view,
   *   marks(page): [{ box (unturned page), kind }] to mark on it: what is
   *     selected, found or read aloud,
   *   startZoom(): the zoom for a document shown first: a number, 'fit' or null
   * }
   */
  constructor(scroller, column, hooks) {
    this.scroller = scroller;
    this.column = column;
    this.hooks = hooks;
    this.doc = null;
    this.tool = 'select';
    this.selectedItem = null; // id
    this.editing = null; // { id, pageKey, entry, isNew, before }
    this.sheets = new Map(); // page key -> { el, page, canvas, task, painted }
    this.visible = new Set();
    this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), {
      root: scroller,
      rootMargin: '1000px 0px',
    });
    scroller.addEventListener('scroll', () => this.queueCurrent(), { passive: true });
    column.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    column.addEventListener('pointermove', (e) => this.onHover(e));
    column.addEventListener('pointerleave', () => this.showHover(null));
    column.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    new ResizeObserver(() => {
      if (this.doc?.fit) this.fitWidth();
    }).observe(scroller);
  }

  get scale() {
    return (this.doc?.zoom ?? 1) * PX_PER_PT;
  }

  // ------------------------------------------------------------- showing

  show(doc) {
    this.commitEditing();
    if (this.doc) this.doc.scrollTop = this.scroller.scrollTop;
    this.doc = doc;
    this.selectedItem = null;
    for (const sheet of this.sheets.values()) this.dropSheet(sheet);
    this.sheets.clear();
    this.column.replaceChildren();
    if (!doc) return;
    if (doc.zoom == null) {
      const start = this.hooks.startZoom();
      doc.zoom = typeof start === 'number' ? start : 1;
      if (typeof start !== 'number') this.fitWidth({ atMost: start === 'fit' ? Infinity : 1 });
    }
    this.sync();
    this.scroller.scrollTop = doc.scrollTop;
    this.queueCurrent();
  }

  /** Brings the page elements in line with the document's pages. */
  sync() {
    const doc = this.doc;
    if (!doc) return;
    const keys = new Set(doc.pages.map((p) => p.key));
    for (const [key, sheet] of this.sheets) {
      if (!keys.has(key)) {
        this.dropSheet(sheet);
        this.sheets.delete(key);
      }
    }
    const scale = this.scale;
    doc.pages.forEach((page, i) => {
      let sheet = this.sheets.get(page.key);
      if (!sheet) {
        sheet = this.makeSheet(page);
        this.sheets.set(page.key, sheet);
      }
      sheet.page = page;
      const { width, height } = pageFrame(page);
      sheet.pageEl.style.width = `${Math.round(width * scale)}px`;
      sheet.pageEl.style.height = `${Math.round(height * scale)}px`;
      sheet.num.textContent = String(i + 1);
      if (this.column.children[i] !== sheet.el) this.column.insertBefore(sheet.el, this.column.children[i] ?? null);
      if (!(this.editing?.pageKey === page.key)) this.drawItemsOf(sheet);
      if (this.visible.has(page.key)) this.paint(sheet);
    });
    this.drawMarks();
    if (this.selectedItem && !doc.findItem(this.selectedItem)) this.selectItem(null);
    this.queueCurrent();
  }

  makeSheet(page) {
    const el = document.createElement('div');
    el.className = 'sheet';
    el.dataset.key = page.key;
    const pageEl = document.createElement('div');
    pageEl.className = 'page';
    const layer = document.createElement('div');
    layer.className = 'items';
    const marks = document.createElement('div');
    marks.className = 'marks';
    pageEl.append(layer, marks); // over the covers of edited lines too
    const num = document.createElement('div');
    num.className = 'page-num';
    el.append(pageEl, num);
    this.observer.observe(pageEl);
    pageEl.dataset.key = page.key;
    return { el, pageEl, marks, layer, num, page, canvas: null, task: null, painted: null };
  }

  dropSheet(sheet) {
    this.observer.unobserve(sheet.pageEl);
    sheet.task?.cancel();
    sheet.el.remove();
    this.visible.delete(sheet.page.key);
  }

  drawItemsOf(sheet) {
    drawItems(sheet.layer, sheet.page, this.scale, this.doc.images, { selected: this.selectedItem });
  }

  onIntersect(entries) {
    for (const entry of entries) {
      const key = entry.target.dataset.key;
      const sheet = this.sheets.get(key);
      if (!sheet) continue;
      if (entry.isIntersecting) {
        this.visible.add(key);
        this.paint(sheet);
        this.drawMarksOf(sheet);
        this.hooks.pageShown(sheet.page);
      } else {
        this.visible.delete(key);
        this.release(sheet);
      }
    }
  }

  // Draws the page itself (not its items) at the current zoom and turn.
  paint(sheet) {
    const { page } = sheet;
    const scale = this.scale;
    const turn = pageFrame(page).turn;
    const want = `${page.kind}:${page.source ?? page.image ?? ''}:${page.index ?? ''}:${scale}:${turn}`;
    if (sheet.painted === want || sheet.wanted === want) return;
    sheet.wanted = want;
    sheet.task?.cancel();
    if (page.kind === 'pdf') {
      const source = this.doc.sources.get(page.source);
      const canvas = document.createElement('canvas');
      const task = drawPdfPage(source.pdf, page.index, canvas, scale, turn);
      sheet.task = task;
      task.promise.then(
        (done) => {
          if (!done || sheet.task !== task) return;
          sheet.canvas?.remove();
          sheet.pageEl.prepend(canvas);
          sheet.canvas = canvas;
          sheet.painted = want;
          sheet.wanted = null;
        },
        (err) => console.error('Could not draw a page:', err),
      );
    } else {
      sheet.canvas?.remove();
      sheet.canvas = null;
      if (page.kind === 'image') sheet.canvas = pictureElement(this.doc.images.get(page.image), page, scale);
      if (sheet.canvas) sheet.pageEl.prepend(sheet.canvas);
      sheet.painted = want;
      sheet.wanted = null;
    }
  }

  release(sheet) {
    sheet.task?.cancel();
    sheet.task = null;
    sheet.canvas?.remove();
    sheet.canvas = null;
    sheet.painted = null;
    sheet.wanted = null;
    sheet.marks.replaceChildren();
  }

  /** The marks on the pages in view: text selected, found or being read aloud. */
  drawMarks() {
    for (const key of this.visible) {
      const sheet = this.sheets.get(key);
      if (sheet) this.drawMarksOf(sheet);
    }
  }

  drawMarksOf(sheet) {
    const { page } = sheet;
    const s = this.scale;
    sheet.marks.replaceChildren(
      ...this.hooks.marks(page).map(({ box, kind }) => {
        const seen = boxSeen(page, box);
        const el = document.createElement('div');
        el.className = `mark-${kind}`;
        Object.assign(el.style, { left: `${seen.x * s}px`, top: `${seen.y * s}px`, width: `${Math.max(seen.w * s, 2)}px`, height: `${seen.h * s}px` });
        return el;
      }),
    );
  }

  // ------------------------------------------------------------ position

  queueCurrent() {
    if (this.currentQueued) return;
    this.currentQueued = true;
    requestAnimationFrame(() => {
      this.currentQueued = false;
      const key = this.keyInView();
      if (key && key !== this.doc?.current) this.hooks.current(key);
    });
  }

  // The page across the line a third of the way down the view.
  keyInView() {
    if (!this.doc?.pages.length) return null;
    const line = this.scroller.getBoundingClientRect().top + this.scroller.clientHeight / 3;
    let best = null;
    for (const page of this.doc.pages) {
      const sheet = this.sheets.get(page.key);
      if (!sheet) continue;
      const r = sheet.el.getBoundingClientRect();
      best = page.key;
      if (r.bottom >= line) break;
    }
    return best;
  }

  scrollToPage(key, { smooth = false } = {}) {
    const sheet = this.sheets.get(key);
    if (!sheet) return;
    const top = sheet.el.offsetTop - 12;
    this.scroller.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' });
  }

  /** The place at the top of the view: { index (of the page), y (points down it, as seen) }. */
  topPlace() {
    const top = this.scroller.getBoundingClientRect().top;
    const pages = this.doc?.pages ?? [];
    for (let index = 0; index < pages.length; index++) {
      const r = this.sheets.get(pages[index].key)?.pageEl.getBoundingClientRect();
      if (r && r.bottom > top) return { index, y: Math.max(0, (top - r.top) / this.scale) };
    }
    return { index: 0, y: 0 };
  }

  /** How far down its page, as seen, a box of the unturned page is. */
  seenTop(page, box) {
    return boxSeen(page, box).y;
  }

  /** Scrolls to a box (of the unturned page) unless it is in view, `clear` px kept free above it. */
  reveal(key, box, { clear = 8, smooth = false } = {}) {
    const sheet = this.sheets.get(key);
    const page = this.doc?.page(key);
    if (!sheet || !page) return;
    const seen = boxSeen(page, box);
    const s = this.scale;
    const area = this.scroller.getBoundingClientRect();
    const r = sheet.pageEl.getBoundingClientRect();
    const top = r.top + seen.y * s;
    const left = r.left + seen.x * s;
    const inView = top >= area.top + clear && top + seen.h * s <= area.top + this.scroller.clientHeight - 8;
    const beside = left >= area.left && left + Math.min(seen.w * s, 80) <= area.left + this.scroller.clientWidth;
    if (inView && beside) return;
    this.scroller.scrollBy({
      top: inView ? 0 : top - area.top - this.scroller.clientHeight / 3,
      left: beside ? 0 : left - area.left - this.scroller.clientWidth / 3,
      behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
    });
  }

  /** The page under or nearest to a point of the window, and the point on it: { page, point }. */
  nearestPage(x, y) {
    let best = null;
    let least = Infinity;
    for (const key of this.visible) {
      const sheet = this.sheets.get(key);
      const r = sheet?.pageEl.getBoundingClientRect();
      if (!r) continue;
      const far = Math.max(r.top - y, 0, y - r.bottom);
      if (far < least) [best, least] = [sheet, far];
    }
    return best && { page: best.page, point: this.pointOn(best.pageEl, { clientX: x, clientY: y }) };
  }

  /** A point of the page as seen, on the unturned page. */
  unturned(page, point) {
    const { W, H, turn } = pageFrame(page);
    const [x, y] = A.frameToPage(point.x, point.y, W, H, turn);
    return { x, y };
  }

  // ---------------------------------------------------------------- zoom

  setZoom(zoom, { fit = false } = {}) {
    const doc = this.doc;
    if (!doc) return;
    const z = Math.min(4, Math.max(0.25, zoom));
    // Keep the same place of the same page at the top of the view.
    const key = this.keyInView();
    const sheet = key && this.sheets.get(key);
    const before = sheet ? (this.scroller.scrollTop - sheet.el.offsetTop) / sheet.el.offsetHeight : 0;
    const leftShare = (this.scroller.scrollLeft + this.scroller.clientWidth / 2) / (this.scroller.scrollWidth || 1);
    this.commitEditing();
    doc.zoom = z;
    doc.fit = fit;
    this.sync();
    if (sheet) this.scroller.scrollTop = sheet.el.offsetTop + before * sheet.el.offsetHeight;
    this.scroller.scrollLeft = leftShare * this.scroller.scrollWidth - this.scroller.clientWidth / 2;
  }

  zoomStep(direction) {
    const z = this.doc?.zoom ?? 1;
    const next = direction > 0 ? ZOOMS.find((s) => s > z + 0.001) ?? 4 : [...ZOOMS].reverse().find((s) => s < z - 0.001) ?? 0.25;
    this.setZoom(next);
  }

  /** As wide as the view (the widest page), optionally no more than `atMost`. */
  fitWidth({ atMost = Infinity } = {}) {
    if (!this.doc?.pages.length) return;
    const widest = Math.max(...this.doc.pages.map((p) => pageFrame(p).width));
    const room = this.scroller.clientWidth - 48 - 16;
    if (room <= 0) return;
    const z = Math.min(atMost, room / (widest * PX_PER_PT));
    if (Math.abs(z - (this.doc.zoom ?? 0)) < 0.002) return;
    this.setZoom(z, { fit: atMost === Infinity });
  }

  // ---------------------------------------------------------------- items

  selectItem(id) {
    if (this.selectedItem === id) return;
    const before = this.selectedItem;
    this.selectedItem = id;
    for (const key of [before, id]) {
      const found = key && this.doc.findItem(key);
      if (found && !(this.editing?.id === key)) this.drawItemsOf(this.sheets.get(found.page.key));
    }
    this.hooks.itemSelected(id ? this.doc.findItem(id)?.item ?? null : null);
  }

  setTool(tool) {
    this.commitEditing();
    this.showHover(null);
    this.tool = tool;
    this.scroller.dataset.tool = tool;
    this.scroller.classList.remove('over-text');
    if (tool !== 'select') this.selectItem(null);
  }

  /** Redraws one page's items (after its item changed from outside: the tool options). */
  refreshPage(key) {
    const sheet = this.sheets.get(key);
    if (!sheet) return;
    if (this.editing?.pageKey === key) {
      const el = sheet.layer.querySelector(`[data-id="${this.editing.id}"]`);
      const { item } = this.doc.findItem(this.editing.id) ?? {};
      if (el && item) {
        styleText(el, item, this.scale);
        this.measure(el, item);
      }
      return;
    }
    this.drawItemsOf(sheet);
  }

  addItem(page, item) {
    item.id = newId('i');
    page.items.push(item);
    const sheet = this.sheets.get(page.key);
    if (sheet) this.drawItemsOf(sheet);
    return item;
  }

  deleteSelectedItem() {
    if (!this.selectedItem) return false;
    const found = this.doc.findItem(this.selectedItem);
    if (!found) return false;
    this.doc.checkpoint();
    this.doc.removeItem(this.selectedItem);
    this.selectItem(null);
    this.drawItemsOf(this.sheets.get(found.page.key));
    this.hooks.changed([found.page.key]);
    return true;
  }

  nudge(dx, dy) {
    const found = this.selectedItem && this.doc.findItem(this.selectedItem);
    if (!found) return false;
    const { page, item } = found;
    const [ix, iy] = toItemFrame(dx, dy, item, page);
    this.doc.checkpoint();
    moveWithin(item, page, item.x + ix, item.y + iy);
    this.drawItemsOf(this.sheets.get(page.key));
    this.hooks.changed([page.key]);
    return true;
  }

  // A point of the event on a page, in points from the top-left of what is seen.
  pointOn(pageEl, event) {
    const r = pageEl.getBoundingClientRect();
    return { x: (event.clientX - r.left) / this.scale, y: (event.clientY - r.top) / this.scale };
  }

  onPointerDown(e) {
    if (e.button !== 0 || !this.doc) return;
    const pageEl = e.target.closest('.page');
    if (this.editing) {
      const editingEl = this.column.querySelector(`.item[data-id="${this.editing.id}"]`);
      if (editingEl?.contains(e.target)) return; // placing the caret
      this.commitEditing();
    }
    if (!pageEl) {
      this.selectItem(null);
      return;
    }
    const page = this.doc.page(pageEl.dataset.key);
    const itemEl = e.target.closest('.item');
    const item = itemEl ? page.items.find((i) => i.id === itemEl.dataset.id) : null;

    switch (this.tool) {
      case 'edit':
        e.preventDefault();
        if (item?.type === 'text') this.editText(page, item, { caret: { x: e.clientX, y: e.clientY } });
        else this.editPdfLineAt(page, this.pointOn(pageEl, e), { x: e.clientX, y: e.clientY });
        break;
      case 'text':
        e.preventDefault();
        if (item?.type === 'text') this.editText(page, item);
        else this.createText(page, this.pointOn(pageEl, e));
        break;
      case 'highlight':
      case 'cover':
        e.preventDefault();
        this.dragBox(e, page, pageEl);
        break;
      case 'pen':
        e.preventDefault();
        this.drawStroke(e, page, pageEl);
        break;
      default: {
        const handle = e.target.closest('.handle');
        if (item) {
          e.preventDefault();
          this.selectItem(item.id);
          if (handle) this.dragResize(e, page, item, handle.dataset.corner);
          else this.dragMove(e, page, item);
        } else {
          this.selectItem(null);
          this.hooks.pressed(e, page, this.pointOn(pageEl, e), () => this.hooks.pageClicked(page.key, e));
        }
      }
    }
  }

  onDoubleClick(e) {
    if (this.tool !== 'select' || !this.doc) return;
    const itemEl = e.target.closest('.item-text');
    const pageEl = e.target.closest('.page');
    if (!itemEl || !pageEl) return;
    const page = this.doc.page(pageEl.dataset.key);
    const item = page.items.find((i) => i.id === itemEl.dataset.id);
    if (item) this.editText(page, item);
  }

  // Follows the pointer until it is let go: onMove(event) and onUp(event).
  track(e, onMove, onUp) {
    const move = (ev) => onMove(ev);
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      onUp(ev);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  dragMove(e, page, item) {
    const start = { x: e.clientX, y: e.clientY, ix: item.x, iy: item.y };
    let moved = false;
    const sheet = this.sheets.get(page.key);
    this.track(
      e,
      (ev) => {
        const dx = (ev.clientX - start.x) / this.scale;
        const dy = (ev.clientY - start.y) / this.scale;
        if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 3) return;
        if (!moved) {
          moved = true;
          this.doc.checkpoint();
        }
        const [ix, iy] = toItemFrame(dx, dy, item, page);
        moveWithin(item, page, start.ix + ix, start.iy + iy);
        this.drawItemsOf(sheet);
      },
      () => {
        if (moved) this.hooks.changed([page.key]);
      },
    );
  }

  dragResize(e, page, item, corner) {
    const start = { x: e.clientX, y: e.clientY, box: { x: item.x, y: item.y, w: item.w, h: item.h } };
    const keepShape = item.type === 'image' || item.type === 'pen';
    let moved = false;
    const sheet = this.sheets.get(page.key);
    this.track(
      e,
      (ev) => {
        const [dx, dy] = toItemFrame((ev.clientX - start.x) / this.scale, (ev.clientY - start.y) / this.scale, item, page);
        if (!moved && Math.hypot(dx, dy) * this.scale < 2) return;
        if (!moved) {
          moved = true;
          this.doc.checkpoint();
        }
        const b = start.box;
        let w = corner.endsWith('e') ? b.w + dx : b.w - dx;
        let h = corner.startsWith('s') ? b.h + dy : b.h - dy;
        if (keepShape || ev.shiftKey) {
          const k = Math.max(w / b.w, h / b.h);
          w = b.w * k;
          h = b.h * k;
        }
        w = Math.max(MIN_SIZE, w);
        h = Math.max(MIN_SIZE, h);
        const x = corner.endsWith('e') ? b.x : b.x + b.w - w;
        const y = corner.startsWith('s') ? b.y : b.y + b.h - h;
        Object.assign(item, { x, y, w, h });
        this.drawItemsOf(sheet);
      },
      () => {
        if (moved) this.hooks.changed([page.key]);
      },
    );
  }

  // Highlight and Cover: a box dragged out over the page.
  dragBox(e, page, pageEl) {
    const from = this.pointOn(pageEl, e);
    const rubber = document.createElement('div');
    rubber.className = 'rubber';
    const sheet = this.sheets.get(page.key);
    sheet.layer.append(rubber);
    const { width, height } = pageFrame(page);
    let box = null;
    this.track(
      e,
      (ev) => {
        const to = this.pointOn(pageEl, ev);
        const x1 = clamp(Math.min(from.x, to.x), 0, width);
        const y1 = clamp(Math.min(from.y, to.y), 0, height);
        const x2 = clamp(Math.max(from.x, to.x), 0, width);
        const y2 = clamp(Math.max(from.y, to.y), 0, height);
        box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
        Object.assign(rubber.style, { left: `${x1 * this.scale}px`, top: `${y1 * this.scale}px`, width: `${box.w * this.scale}px`, height: `${box.h * this.scale}px` });
      },
      () => {
        rubber.remove();
        if (!box || box.w < MIN_SIZE || box.h < MIN_SIZE) return;
        const style = this.hooks.style();
        const turn = pageFrame(page).turn;
        this.doc.checkpoint();
        const item =
          this.tool === 'highlight'
            ? { type: 'rect', fill: style.colors.highlight, opacity: 0.5, blend: 'multiply' }
            : { type: 'rect', fill: style.colors.cover, opacity: 1 };
        this.addItem(page, { ...item, turn, ...box });
        this.hooks.changed([page.key]);
      },
    );
  }

  // Draw: a stroke follows the pointer; let go, and it is an item.
  drawStroke(e, page, pageEl) {
    const style = this.hooks.style();
    const color = style.colors.pen;
    const width = style.width;
    const points = [this.pointOn(pageEl, e)];
    const sheet = this.sheets.get(page.key);
    const { width: fw, height: fh } = pageFrame(page);
    const live = document.createElement('div');
    live.style.cssText = 'position:absolute;inset:0;pointer-events:none';
    sheet.layer.append(live);
    const redraw = () => {
      const s = this.scale;
      live.replaceChildren(penSvg(points.map((p) => [p.x / fw, p.y / fh]), fw * s, fh * s, color, width * s));
    };
    redraw();
    this.track(
      e,
      (ev) => {
        const p = this.pointOn(pageEl, ev);
        p.x = clamp(p.x, 0, fw);
        p.y = clamp(p.y, 0, fh);
        const last = points.at(-1);
        if (Math.hypot(p.x - last.x, p.y - last.y) * this.scale < 1.5) return;
        points.push(p);
        redraw();
      },
      () => {
        live.remove();
        const pad = width / 2 + 1;
        const xs = points.map((p) => p.x);
        const ys = points.map((p) => p.y);
        const x = Math.min(...xs) - pad;
        const y = Math.min(...ys) - pad;
        const w = Math.max(...xs) - x + pad;
        const h = Math.max(...ys) - y + pad;
        const turn = pageFrame(page).turn;
        this.doc.checkpoint();
        this.addItem(page, {
          type: 'pen',
          turn,
          x,
          y,
          w,
          h,
          color,
          width,
          points: points.map((p) => [round((p.x - x) / w), round((p.y - y) / h)]),
        });
        this.hooks.changed([page.key]);
      },
    );
  }

  // ---------------------------------------------------------------- text

  createText(page, point) {
    const style = this.hooks.style();
    const turn = pageFrame(page).turn;
    this.doc.checkpoint();
    const entry = this.doc.lastCheckpoint;
    const lineTop = point.y - (style.size * A.LINE_HEIGHT) / 2 - A.TEXT_PAD;
    const item = this.addItem(page, {
      type: 'text',
      turn,
      x: point.x - A.TEXT_PAD,
      y: Math.max(0, lineTop),
      w: style.size,
      h: style.size * A.LINE_HEIGHT + 2 * A.TEXT_PAD,
      text: '',
      font: style.font,
      size: style.size,
      bold: style.bold,
      color: style.colors.text,
    });
    this.editText(page, item, { entry, isNew: true });
  }

  editText(page, item, { entry = null, isNew = false, lineEdit = null, caret = null } = {}) {
    this.commitEditing();
    this.selectItem(item.id);
    const sheet = this.sheets.get(page.key);
    this.drawItemsOf(sheet);
    const el = sheet.layer.querySelector(`[data-id="${item.id}"]`);
    if (!el) return;
    this.editing = { id: item.id, pageKey: page.key, entry, isNew, lineEdit, before: { text: item.text, w: item.w, h: item.h } };
    el.classList.add('is-editing');
    el.style.width = 'auto';
    el.style.height = 'auto';
    el.contentEditable = 'plaintext-only';
    el.spellcheck = false;
    el.addEventListener('input', () => {
      item.text = textOf(el);
      this.measure(el, item);
    });
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))) {
        ev.preventDefault();
        ev.stopPropagation();
        this.commitEditing();
      } else if (ev.key === 'Tab') {
        ev.preventDefault();
        document.execCommand('insertText', false, '    ');
      }
    });
    el.addEventListener('blur', () => setTimeout(() => this.editing?.id === item.id && !el.contains(document.activeElement) && this.commitEditing(), 0));
    el.focus();
    // The caret where the click was, else at the end.
    let range = caret ? document.caretRangeFromPoint(caret.x, caret.y) : null;
    if (!range || !el.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    this.hooks.editing(true);
  }

  measure(el, item) {
    item.w = el.offsetWidth / this.scale;
    item.h = el.offsetHeight / this.scale;
  }

  /** Ends typing: keeps the text (one undo step), or removes an empty box. */
  commitEditing() {
    const editing = this.editing;
    if (!editing) return;
    this.editing = null;
    const found = this.doc?.findItem(editing.id);
    if (!found) return;
    const { page, item } = found;
    const sheet = this.sheets.get(page.key);
    const el = sheet?.layer.querySelector(`[data-id="${item.id}"]`);
    if (el) {
      item.text = textOf(el).replace(/\n+$/, '');
      el.contentEditable = 'false';
      el.classList.remove('is-editing');
      el.style.width = 'auto';
      el.style.height = 'auto';
      el.textContent = item.text;
      this.measure(el, item);
    }
    // Typing in a box that was there: one undo step back to its old words.
    const checkpointAsBefore = () => {
      const now = { text: item.text, w: item.w, h: item.h };
      Object.assign(item, editing.before);
      this.doc.checkpoint();
      Object.assign(item, now);
    };
    const line = editing.lineEdit;
    if (line && editing.isNew && item.text === line.original) {
      // A line of the PDF clicked but left as it was: nothing changes.
      this.doc.removeItem(item.id);
      if (line.eraseId) this.doc.removeItem(line.eraseId);
      this.doc.dropCheckpoint(editing.entry);
      this.selectedItem = null;
      this.hooks.itemSelected(null);
    } else if (!item.text.trim()) {
      // Nothing left: the box goes (a new one as if it had never been there).
      // For a line of the PDF, that is the line deleted.
      if (editing.isNew && !line) this.doc.dropCheckpoint(editing.entry);
      else if (!editing.isNew) checkpointAsBefore();
      this.doc.removeItem(item.id);
      this.selectedItem = null;
      this.hooks.itemSelected(null);
    } else if (!editing.isNew && item.text !== editing.before.text) {
      checkpointAsBefore();
    }
    if (sheet) this.drawItemsOf(sheet);
    this.hooks.editing(false);
    this.hooks.changed([page.key]);
  }

  get isEditing() {
    return Boolean(this.editing);
  }

  // ------------------------------------------------- the PDF's own text

  // Edit text: the line under the pointer, outlined.
  onHover(e) {
    if (this.tool === 'select' && this.doc && !e.buttons) {
      const over = !e.target.closest('.item') && e.target.closest('.page');
      const page = over && this.doc.page(over.dataset.key);
      this.scroller.classList.toggle('over-text', Boolean(page && this.hooks.overText(page, this.pointOn(over, e))));
      return;
    }
    if (this.tool !== 'edit' || !this.doc || e.buttons) return;
    const pageEl = e.target.closest('.page');
    if (!pageEl || e.target.closest('.item-text')) {
      this.showHover(null);
      return;
    }
    const page = this.doc.page(pageEl.dataset.key);
    const line = page && this.hooks.lineAt(page, this.pointOn(pageEl, e));
    this.showHover(line ? { page, line } : null);
  }

  showHover(target) {
    const key = target ? `${target.page.key}:${target.line.baseline}:${target.line.x0}` : null;
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    this.hoverEl?.remove();
    this.hoverEl = null;
    if (!target) return;
    const sheet = this.sheets.get(target.page.key);
    if (!sheet) return;
    const box = lineBox(target.page, target.line);
    const el = document.createElement('div');
    el.className = 'line-hover';
    Object.assign(el.style, { left: `${box.x * this.scale}px`, top: `${box.y * this.scale}px`, width: `${box.w * this.scale}px`, height: `${box.h * this.scale}px` });
    sheet.layer.append(el);
    this.hoverEl = el;
  }

  async editPdfLineAt(page, point, caret) {
    const info = await this.hooks.findLine(page, point);
    if (!info || this.doc?.page(page.key) !== page) return;
    this.showHover(null);
    this.editPdfLine(page, info, caret);
  }

  /**
   * A line of the PDF's own text becomes a text box with its words, where it
   * was; the line itself is covered on screen by a box of its background,
   * and taken out of the page when saved (or covered, if it can't be).
   */
  editPdfLine(page, info, caret = null) {
    this.commitEditing();
    const { line } = info;
    const near = (a, b) => Math.abs(a - b) < 0.3 * line.size;
    // A line already edited: back into its text.
    const erase = page.items.find((i) => i.role === 'erase' && i.line && near(i.line.baseline, line.baseline) && near(i.line.x0, line.x0));
    const existing = erase && page.items.find((i) => i.edits === erase.id);
    if (existing) {
      this.editText(page, existing, { caret });
      return;
    }

    this.doc.checkpoint();
    const entry = this.doc.lastCheckpoint;
    const { cover, text } = this.lineItems(page, info, { cover: erase, colors: this.lineColors(page, line, this.sheets.get(page.key)?.canvas) });
    // (A line edited before and its text deleted keeps its box when nothing is typed.)
    this.editText(page, text, { entry, isNew: true, lineEdit: { eraseId: erase ? null : cover.id, original: line.text }, caret });
    this.hooks.lineEditing(info);
  }

  /**
   * The items that stand for an edited line of the PDF: its cover (unless it
   * has one) and a text with its words (the line's own unless given; none for
   * blank ones). colors: lineColors().
   */
  lineItems(page, info, { cover = null, colors = {}, words = null } = {}) {
    const { line, look } = info;
    const { size } = line;
    const pad = A.TEXT_PAD;
    const [ascent, descent, upm] = METRICS[look.font] ?? METRICS.sans;
    const share = A.baselineShare(ascent, descent, upm);
    const box = lineBox(page, line, 0);
    cover ??= this.addItem(page, {
      type: 'rect',
      role: 'erase',
      turn: 0,
      ...box,
      fill: colors.background ?? '#ffffff',
      opacity: 1,
      line: { x0: line.x0, x1: line.x1, baseline: line.baseline, size },
      erase: info.replace ? { x0: line.x0, x1: line.x1, baseline: line.baseline, size } : null,
    });
    if (words !== null && !words.trim()) return { cover, text: null };
    const text = this.addItem(page, {
      type: 'text',
      turn: 0,
      x: line.x0 - page.view[0] - pad,
      y: page.view[3] - line.baseline - pad - share * size,
      w: line.x1 - line.x0 + 2 * pad,
      h: size * A.LINE_HEIGHT + 2 * pad,
      text: words ?? line.text,
      font: look.font,
      size: Math.round(size * 100) / 100,
      bold: look.bold,
      italic: look.italic,
      color: info.color ?? colors.ink ?? '#000000',
      edits: cover.id,
    });
    if (words !== null) this.fitText(text);
    return { cover, text };
  }

  /** The colours around and of a line, from the page drawn on a canvas. */
  lineColors(page, line, canvas) {
    const box = lineBox(page, line, 0);
    return { background: this.sampleBackground(page, box, canvas), ink: this.sampleInk(page, box, canvas) };
  }

  /** A text item's size from its words, without its element. */
  fitText(item) {
    const rows = item.text.split('\n');
    const font = T.itemFont(item, 100);
    item.w = (Math.max(...rows.map((row) => measure(row, font))) / 100) * item.size + 2 * A.TEXT_PAD;
    item.h = rows.length * item.size * A.LINE_HEIGHT + 2 * A.TEXT_PAD;
  }

  // Colours from the drawn page: its background (the most common colour
  // around a box) and its ink (the colour farthest from that, inside).
  pixels(page, box, canvas) {
    if (!(canvas instanceof HTMLCanvasElement) || !canvas.width) return null;
    const { width } = pageFrame(page);
    const k = canvas.width / width; // canvas pixels per point
    const seen = boxSeen(page, box);
    const x = Math.max(0, Math.floor(seen.x * k));
    const y = Math.max(0, Math.floor(seen.y * k));
    const w = Math.min(canvas.width - x, Math.ceil(seen.w * k));
    const h = Math.min(canvas.height - y, Math.ceil(seen.h * k));
    if (w <= 0 || h <= 0) return null;
    return { data: canvas.getContext('2d').getImageData(x, y, w, h).data, w, h };
  }

  sampleBackground(page, box, canvas) {
    const px = this.pixels(page, box, canvas);
    if (!px) return null;
    const counts = new Map();
    const { data, w, h } = px;
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        if (yy > 1 && yy < h - 2 && xx > 1 && xx < w - 2) continue; // the edges only
        const i = (yy * w + xx) * 4;
        const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    const [best] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (best === undefined) return null;
    const ch = (v) => ((v & 31) << 3) | ((v & 31) >> 2); // 5 bits back to 8: 31 is 255, white stays white
    return toHex(ch(best >> 10), ch(best >> 5), ch(best));
  }

  sampleInk(page, box, canvas) {
    const px = this.pixels(page, box, canvas);
    const bg = this.sampleBackground(page, box, canvas);
    if (!px || !bg) return null;
    const [br, bgc, bb] = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
    let far = 0;
    let ink = null;
    for (let i = 0; i < px.data.length; i += 4) {
      const d = Math.abs(px.data[i] - br) + Math.abs(px.data[i + 1] - bgc) + Math.abs(px.data[i + 2] - bb);
      if (d > far) {
        far = d;
        ink = [px.data[i], px.data[i + 1], px.data[i + 2]];
      }
    }
    return ink && far > 60 ? toHex(...ink) : null;
  }

  /** Places a picture on the page in view: centred, at most half its size. */
  placePicture(page, imageId, at = null) {
    const image = this.doc.images.get(imageId);
    const { width, height, turn } = pageFrame(page);
    const k = Math.min((width * 0.5) / image.width, (height * 0.5) / image.height, 1);
    const w = Math.max(MIN_SIZE, image.width * k);
    const h = Math.max(MIN_SIZE, image.height * k);
    const cx = at?.x ?? width / 2;
    const cy = at?.y ?? height / 2;
    const item = this.addItem(page, { type: 'image', turn, image: imageId, x: clamp(cx - w / 2, 0, width - w), y: clamp(cy - h / 2, 0, height - h), w, h });
    this.selectItem(item.id);
    return item;
  }

  /** The page under a point of the window, and the point on it (points), for drops. */
  pageAt(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY)?.closest('.page');
    if (!el || !this.column.contains(el)) return null;
    const r = el.getBoundingClientRect();
    return { key: el.dataset.key, point: { x: (clientX - r.left) / this.scale, y: (clientY - r.top) / this.scale } };
  }
}

// A picture page: the picture turned with the page.
function pictureElement(image, page, scale) {
  if (!image) return null;
  const { W, H, turn } = pageFrame(page);
  const img = document.createElement('img');
  img.className = 'page-picture';
  img.alt = '';
  img.draggable = false;
  img.src = image.url;
  img.style.width = `${W * scale}px`;
  img.style.height = `${H * scale}px`;
  img.style.transform = `translate(-50%, -50%) rotate(${turn}deg)`;
  return img;
}

// Keeps an item on its page (in its own frame).
function moveWithin(item, page, x, y) {
  const W = page.view[2] - page.view[0];
  const H = page.view[3] - page.view[1];
  const frame = A.frameSize(W, H, item.turn);
  item.x = clamp(x, Math.min(0, frame.width - item.w), Math.max(0, frame.width - item.w));
  item.y = clamp(y, Math.min(0, frame.height - item.h), Math.max(0, frame.height - item.h));
}

function styleText(el, item, scale) {
  el.className = `item item-text font-${item.font} is-selected is-editing`;
  el.style.fontSize = `${item.size * scale}px`;
  el.style.fontWeight = item.bold ? '700' : '400';
  el.style.fontStyle = item.italic ? 'italic' : 'normal';
  el.style.color = item.color;
}

// A line of the PDF (user space) as a box a little larger than its letters:
// of the unturned page (turnTo 0), or as seen.
function lineBox(page, line, turnTo = null) {
  const m = 0.08 * line.size;
  const ascent = Math.min(0.95, Math.max(0.7, line.ascent ?? 0.9));
  const descent = Math.max(-0.3, Math.min(-0.15, line.descent ?? -0.22));
  const top = line.baseline + ascent * line.size + m;
  const bottom = line.baseline + descent * line.size - m;
  if (turnTo === 0) return { x: line.x0 - page.view[0] - m, y: page.view[3] - top, w: line.x1 - line.x0 + 2 * m, h: top - bottom };
  return userBoxSeen(page, line.x0 - m, bottom, line.x1 + m, top);
}

// A box of the unturned page as seen on screen.
function boxSeen(page, box) {
  const { W, H, turn } = pageFrame(page);
  return A.rectToFrame(box, W, H, 0, turn);
}

const toHex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const textOf = (el) => el.innerText.replace(/\r/g, '').replace(/ /g, ' ');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 10000) / 10000;
