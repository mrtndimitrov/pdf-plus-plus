// A document open in a tab: the PDFs and pictures it draws on, its pages in
// order with what has been added to them, and the history for undo.
//
// A page: { key, kind: 'pdf' | 'image' | 'blank', source, index, image,
//   view: [x0, y0, x1, y1] (points), baseRotate (the page's own turn),
//   rotate (turned here), items: [...] }.
// An item: { id, type: 'text' | 'image' | 'rect' | 'pen', turn, x, y, w, h,
//   ... } in the frame of the turn it was added in (src/shared/assemble.js).

const A = window.pdfAssemble;
const HISTORY_LIMIT = 200;

let lastId = 0;
export const newId = (prefix) => `${prefix}${(++lastId).toString(36)}`;

export const turnOf = (page) => A.normTurn(page.baseRotate + page.rotate);

/** The page as seen: its turn, unturned size W x H and seen size, in points. */
export function pageFrame(page) {
  const W = page.view[2] - page.view[0];
  const H = page.view[3] - page.view[1];
  const turn = turnOf(page);
  const { width, height } = A.frameSize(W, H, turn);
  return { W, H, turn, width, height };
}

let lastVersion = 0;

export class Doc {
  constructor({ id, name, filePath }) {
    this.id = id;
    this.name = name;
    this.filePath = filePath ?? null;
    this.sources = new Map(); // id -> { name, bytes, pdf, task }
    this.images = new Map(); // id -> { bytes, type, width, height, url, name }
    this.primary = null; // the source the document was opened from
    this.pages = [];
    this.history = [];
    this.future = [];
    this.version = 0;
    this.savedVersion = 0;
    this.missing = false; // its file was deleted or moved by another program
    this.selected = new Set(); // page keys
    this.current = null; // key of the page in view
    this.zoom = null; // set when first shown
    this.scrollTop = 0;
  }

  get dirty() {
    return this.missing || this.version !== this.savedVersion;
  }

  pageIndex(key) {
    return this.pages.findIndex((page) => page.key === key);
  }

  page(key) {
    return this.pages.find((p) => p.key === key) ?? null;
  }

  // ------------------------------------------------------------- history

  /** Call before changing pages or items: the state now goes on the undo stack. */
  checkpoint() {
    this.history.push({ pages: structuredClone(this.pages), primary: this.primary, version: this.version });
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.future = [];
    this.version = ++lastVersion;
  }

  /** Takes back the last checkpoint without restoring it (nothing changed after all). */
  dropCheckpoint(entry) {
    const index = this.history.lastIndexOf(entry);
    if (index === -1) return;
    this.history.splice(index, 1);
    this.version = entry.version;
  }

  get lastCheckpoint() {
    return this.history.at(-1) ?? null;
  }

  undo() {
    const entry = this.history.pop();
    if (!entry) return false;
    this.future.push({ pages: this.pages, primary: this.primary, version: this.version });
    this.restore(entry);
    return true;
  }

  redo() {
    const entry = this.future.pop();
    if (!entry) return false;
    this.history.push({ pages: this.pages, primary: this.primary, version: this.version });
    this.restore(entry);
    return true;
  }

  restore(entry) {
    this.pages = entry.pages;
    this.primary = entry.primary; // another one after the file was reloaded
    this.version = entry.version;
    const keys = new Set(this.pages.map((p) => p.key));
    for (const key of [...this.selected]) if (!keys.has(key)) this.selected.delete(key);
    if (!keys.has(this.current)) this.current = this.pages[0]?.key ?? null;
  }

  // ---------------------------------------------------------- what to act on

  /** Selected pages in document order, or the page in view. */
  targetKeys() {
    const chosen = this.pages.filter((p) => this.selected.has(p.key)).map((p) => p.key);
    if (chosen.length) return chosen;
    return this.current && this.page(this.current) ? [this.current] : [];
  }

  /** Where added pages go: after the last selected page, or the page in view, or at the end. */
  insertIndex() {
    const keys = this.targetKeys();
    if (!keys.length) return this.pages.length;
    return this.pageIndex(keys.at(-1)) + 1;
  }

  // ---------------------------------------------------------------- pages

  pdfPages(sourceId, infos) {
    return infos.map((info, index) => ({
      key: newId('p'),
      kind: 'pdf',
      source: sourceId,
      index,
      view: info.view,
      baseRotate: info.rotate,
      rotate: 0,
      items: [],
    }));
  }

  /** A picture as a page: its shape, the longer side as long as A4's. */
  picturePage(imageId) {
    const image = this.images.get(imageId);
    const k = 842 / Math.max(image.width, image.height);
    return {
      key: newId('p'),
      kind: 'image',
      image: imageId,
      view: [0, 0, Math.round(image.width * k * 100) / 100, Math.round(image.height * k * 100) / 100],
      baseRotate: 0,
      rotate: 0,
      items: [],
    };
  }

  /** A blank page as large as the page in view (as it is seen), else A4. */
  blankPage() {
    const near = this.page(this.targetKeys().at(-1) ?? '');
    const { width, height } = near ? pageFrame(near) : { width: 595.28, height: 841.89 };
    return { key: newId('p'), kind: 'blank', view: [0, 0, width, height], baseRotate: 0, rotate: 0, items: [] };
  }

  insertPages(index, pages) {
    this.pages.splice(index, 0, ...pages);
    this.selected = new Set(pages.map((p) => p.key));
    this.current = pages[0]?.key ?? this.current;
  }

  rotate(keys, by) {
    for (const key of keys) {
      const page = this.page(key);
      if (page) page.rotate = A.normTurn(page.rotate + by);
    }
  }

  remove(keys) {
    const gone = new Set(keys);
    const first = this.pages.findIndex((p) => gone.has(p.key));
    this.pages = this.pages.filter((p) => !gone.has(p.key));
    this.selected.clear();
    const next = this.pages[Math.min(first, this.pages.length - 1)];
    this.current = next?.key ?? null;
  }

  duplicate(keys) {
    const copies = [];
    for (const key of keys) {
      const index = this.pageIndex(key);
      const copy = structuredClone(this.pages[index]);
      copy.key = newId('p');
      const ids = new Map(copy.items.map((item) => [item.id, newId('i')]));
      for (const item of copy.items) {
        item.id = ids.get(item.id);
        if (item.edits) item.edits = ids.get(item.edits) ?? item.edits; // the copy's own cover
      }
      this.pages.splice(index + 1, 0, copy);
      copies.push(copy.key);
    }
    this.selected = new Set(copies);
    this.current = copies[0] ?? this.current;
  }

  /** Moves the pages (in their order) to before `index` (an index in the current list). */
  move(keys, index) {
    const moving = this.pages.filter((p) => keys.includes(p.key));
    const before = this.pages.slice(0, index).filter((p) => !keys.includes(p.key));
    const after = this.pages.slice(index).filter((p) => !keys.includes(p.key));
    const changed = [...before, ...moving, ...after].some((p, i) => p !== this.pages[i]);
    this.pages = [...before, ...moving, ...after];
    return changed;
  }

  // ---------------------------------------------------------------- items

  findItem(id) {
    for (const page of this.pages) {
      const item = page.items.find((i) => i.id === id);
      if (item) return { page, item };
    }
    return null;
  }

  removeItem(id) {
    for (const page of this.pages) {
      const at = page.items.findIndex((i) => i.id === id);
      if (at !== -1) {
        page.items.splice(at, 1);
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- close

  destroy() {
    this.closed = true;
    for (const source of this.sources.values()) source.task?.destroy();
    for (const image of this.images.values()) URL.revokeObjectURL(image.url);
    this.sources.clear();
    this.images.clear();
  }
}
