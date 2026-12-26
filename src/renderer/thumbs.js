// The thumbnails at the left: every page small, in order. Click to go to a
// page (Ctrl and Shift to pick several), drag to put pages in a new order,
// drop PDFs or pictures between them, right-click for what can be done.
import { drawPdfPage } from './render.js';
import { pageFrame } from './doc.js';
import { drawItems } from './items.js';

const BOX = { width: 132, height: 172 }; // the largest a thumbnail is, in CSS pixels
const PAGES_TYPE = 'application/x-pdfpp-pages';

export class Thumbs {
  /**
   * hooks: { select(keys, current, { scroll }), move(keys, index),
   *   dropFiles(files, index), menu(x, y), remove() }
   */
  constructor(el, hooks) {
    this.el = el;
    this.hooks = hooks;
    this.doc = null;
    this.cards = new Map(); // key -> { el, frame, layer, num, page, canvas, task, painted }
    this.anchor = null; // for Shift+click
    this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), { root: el, rootMargin: '600px 0px' });
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    el.addEventListener('keydown', (e) => this.onKey(e));
    el.addEventListener('dragstart', (e) => this.onDragStart(e));
    el.addEventListener('dragover', (e) => this.onDragOver(e));
    el.addEventListener('dragleave', (e) => {
      if (!el.contains(e.relatedTarget)) this.clearDrop();
    });
    el.addEventListener('drop', (e) => this.onDrop(e));
    el.addEventListener('dragend', () => {
      this.clearDrop();
      for (const card of this.cards.values()) card.el.classList.remove('is-dragged');
    });
  }

  show(doc) {
    for (const card of this.cards.values()) this.dropCard(card);
    this.cards.clear();
    this.el.replaceChildren();
    this.doc = doc;
    this.anchor = null;
    if (doc) this.sync();
  }

  sync(changedKeys = null) {
    const doc = this.doc;
    if (!doc) return;
    const keys = new Set(doc.pages.map((p) => p.key));
    for (const [key, card] of this.cards) {
      if (!keys.has(key)) {
        this.dropCard(card);
        this.cards.delete(key);
      }
    }
    doc.pages.forEach((page, i) => {
      let card = this.cards.get(page.key);
      const isNew = !card;
      if (!card) {
        card = this.makeCard(page);
        this.cards.set(page.key, card);
      }
      card.page = page;
      const { width, height } = pageFrame(page);
      const scale = Math.min(BOX.width / width, BOX.height / height);
      card.scale = scale;
      card.frame.style.width = `${Math.round(width * scale)}px`;
      card.frame.style.height = `${Math.round(height * scale)}px`;
      card.num.textContent = String(i + 1);
      card.el.setAttribute('aria-label', `Page ${i + 1}`);
      if (this.el.children[i] !== card.el) this.el.insertBefore(card.el, this.el.children[i] ?? null);
      if (isNew || !changedKeys || changedKeys.includes(page.key)) drawItems(card.layer, page, scale, doc.images);
      if (card.visible) this.paint(card);
    });
    this.marks();
  }

  /** Shows which pages are selected and which is in view. */
  marks() {
    const doc = this.doc;
    if (!doc) return;
    for (const [key, card] of this.cards) {
      card.el.classList.toggle('is-selected', doc.selected.has(key));
      card.el.classList.toggle('is-current', doc.current === key);
      card.el.setAttribute('aria-selected', String(doc.selected.has(key)));
    }
  }

  reveal(key) {
    const card = this.cards.get(key);
    if (!card) return;
    const top = card.el.offsetTop;
    const bottom = top + card.el.offsetHeight;
    if (top < this.el.scrollTop || bottom > this.el.scrollTop + this.el.clientHeight) {
      this.el.scrollTop = top - (this.el.clientHeight - card.el.offsetHeight) / 2;
    }
  }

  makeCard(page) {
    const el = document.createElement('div');
    el.className = 'thumb';
    el.dataset.key = page.key;
    el.draggable = true;
    el.setAttribute('role', 'option');
    const frame = document.createElement('div');
    frame.className = 'thumb-page';
    const layer = document.createElement('div');
    layer.className = 'items';
    frame.append(layer);
    const num = document.createElement('div');
    num.className = 'thumb-num';
    el.append(frame, num);
    this.observer.observe(el);
    return { el, frame, layer, num, page, canvas: null, task: null, painted: null, visible: false, scale: 1 };
  }

  dropCard(card) {
    this.observer.unobserve(card.el);
    card.task?.cancel();
    card.el.remove();
  }

  onIntersect(entries) {
    for (const entry of entries) {
      const card = this.cards.get(entry.target.dataset.key);
      if (!card) continue;
      card.visible = entry.isIntersecting;
      if (card.visible) this.paint(card);
    }
  }

  paint(card) {
    const { page, scale } = card;
    const turn = pageFrame(page).turn;
    const want = `${page.kind}:${page.source ?? page.image ?? ''}:${page.index ?? ''}:${scale}:${turn}`;
    if (card.painted === want || card.wanted === want) return;
    card.wanted = want;
    card.task?.cancel();
    if (page.kind === 'pdf') {
      const canvas = document.createElement('canvas');
      const task = drawPdfPage(this.doc.sources.get(page.source).pdf, page.index, canvas, scale, turn);
      card.task = task;
      task.promise.then(
        (done) => {
          if (!done || card.task !== task) return;
          card.canvas?.remove();
          card.frame.prepend(canvas);
          card.canvas = canvas;
          card.painted = want;
          card.wanted = null;
        },
        (err) => console.error('Could not draw a thumbnail:', err),
      );
    } else {
      card.canvas?.remove();
      card.canvas = null;
      if (page.kind === 'image') {
        const image = this.doc.images.get(page.image);
        const img = document.createElement('img');
        img.className = 'page-picture';
        img.alt = '';
        img.draggable = false;
        img.src = image.url;
        const { W, H } = pageFrame(page);
        img.style.width = `${W * scale}px`;
        img.style.height = `${H * scale}px`;
        img.style.transform = `translate(-50%, -50%) rotate(${turn}deg)`;
        card.canvas = img;
        card.frame.prepend(img);
      }
      card.painted = want;
      card.wanted = null;
    }
  }

  // ------------------------------------------------------------- picking

  keyOf(target) {
    return target?.closest?.('.thumb')?.dataset.key ?? null;
  }

  onClick(e) {
    const key = this.keyOf(e.target);
    if (!key || !this.doc) return;
    this.pick(key, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
  }

  pick(key, { toggle = false, range = false } = {}) {
    const doc = this.doc;
    let keys;
    if (range && this.anchor && doc.page(this.anchor)) {
      const a = doc.pageIndex(this.anchor);
      const b = doc.pageIndex(key);
      keys = doc.pages.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => p.key);
    } else if (toggle) {
      keys = new Set(doc.selected);
      if (keys.has(key)) keys.delete(key);
      else keys.add(key);
      keys = [...keys];
      this.anchor = key;
    } else {
      keys = [key];
      this.anchor = key;
    }
    this.hooks.select(keys, key, { scroll: true });
  }

  onContextMenu(e) {
    e.preventDefault();
    const key = this.keyOf(e.target);
    if (key && !this.doc.selected.has(key)) this.pick(key);
    this.hooks.menu(e.clientX, e.clientY);
  }

  onKey(e) {
    const doc = this.doc;
    if (!doc?.pages.length) return;
    const at = Math.max(0, doc.pageIndex(doc.current));
    const go = { ArrowUp: at - 1, ArrowLeft: at - 1, ArrowDown: at + 1, ArrowRight: at + 1, Home: 0, End: doc.pages.length - 1, PageUp: at - 5, PageDown: at + 5 }[e.key];
    if (go !== undefined && !e.altKey && !e.ctrlKey) {
      e.preventDefault();
      const key = doc.pages[Math.min(doc.pages.length - 1, Math.max(0, go))].key;
      this.pick(key, { range: e.shiftKey });
      this.reveal(key);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.hooks.remove();
    }
  }

  // ------------------------------------------------------------- dragging

  onDragStart(e) {
    const key = this.keyOf(e.target);
    if (!key) return;
    if (!this.doc.selected.has(key)) this.pick(key);
    const keys = this.doc.pages.filter((p) => this.doc.selected.has(p.key)).map((p) => p.key);
    e.dataTransfer.setData(PAGES_TYPE, JSON.stringify(keys));
    e.dataTransfer.effectAllowed = 'move';
    for (const k of keys) this.cards.get(k)?.el.classList.add('is-dragged');
  }

  // Before which page a drop goes (pages.length: at the end).
  dropIndex(e) {
    const doc = this.doc;
    const cards = [...this.el.children];
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) return i;
    }
    return doc.pages.length;
  }

  onDragOver(e) {
    const types = [...e.dataTransfer.types];
    if (!this.doc || !(types.includes(PAGES_TYPE) || types.includes('Files'))) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = types.includes(PAGES_TYPE) ? 'move' : 'copy';
    const index = this.dropIndex(e);
    this.showDrop(index);
    // Near the top or bottom edge: scroll along.
    const r = this.el.getBoundingClientRect();
    if (e.clientY < r.top + 40) this.el.scrollTop -= 14;
    else if (e.clientY > r.bottom - 40) this.el.scrollTop += 14;
  }

  showDrop(index) {
    this.clearDrop();
    const cards = [...this.el.children];
    if (!cards.length) return;
    if (index < cards.length) cards[index].classList.add('drop-before');
    else cards.at(-1).classList.add('drop-after');
  }

  clearDrop() {
    for (const el of this.el.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
  }

  onDrop(e) {
    if (!this.doc) return;
    e.preventDefault();
    e.stopPropagation();
    const index = this.dropIndex(e);
    this.clearDrop();
    const pages = e.dataTransfer.getData(PAGES_TYPE);
    if (pages) this.hooks.move(JSON.parse(pages), index);
    else if (e.dataTransfer.files.length) this.hooks.dropFiles([...e.dataTransfer.files], index);
  }
}
