// What has been added to a page, drawn over it: in the main view (where it
// can be selected, moved, resized and typed into) and in the thumbnails.
//
// An item is laid out in its own frame (the turn the page had when it was
// added: width w, height h, text upright) and placed by its top-left corner,
// turned by however much the page has turned since. That keeps typing,
// moving and resizing the same at any turn.
import { pageFrame } from './doc.js';

const A = window.pdfAssemble;
const SVG = 'http://www.w3.org/2000/svg';

/** How much the item is turned on screen, and where its top-left corner is (points). */
export function placement(item, page) {
  const { W, H, turn } = pageFrame(page);
  const [px, py] = A.frameToPage(item.x, item.y, W, H, item.turn);
  const [x, y] = A.pageToFrame(px, py, W, H, turn);
  return { x, y, turn: A.normTurn(turn - item.turn) };
}

/** A vector seen on screen, in the item's own frame (both y down). */
export function toItemFrame(dx, dy, item, page) {
  switch (placement(item, page).turn) {
    case 90:
      return [dy, -dx];
    case 180:
      return [-dx, -dy];
    case 270:
      return [-dy, dx];
    default:
      return [dx, dy];
  }
}

/** A box in PDF user space (x0, y0 bottom-left .. x1, y1 top-right) as seen on the page. */
export function userBoxSeen(page, x0, y0, x1, y1) {
  const { W, H, turn } = pageFrame(page);
  const box = { x: x0 - page.view[0], y: page.view[3] - y1, w: x1 - x0, h: y1 - y0 };
  return A.rectToFrame(box, W, H, 0, turn);
}

/** A point of the page as seen, in PDF user space. */
export function seenToUser(x, y, page) {
  const { W, H, turn } = pageFrame(page);
  const [px, py] = A.frameToPage(x, y, W, H, turn);
  return [page.view[0] + px, page.view[3] - py];
}

/** A point of the page as seen (points, from its top-left) in the frame of `turn`. */
export function seenToFrame(x, y, page, turn) {
  const { W, H, turn: seen } = pageFrame(page);
  return A.pageToFrame(...A.frameToPage(x, y, W, H, seen), W, H, turn);
}

/** The element for an item at `scale` CSS pixels per point. */
export function itemElement(item, page, scale, images) {
  const el = document.createElement('div');
  el.className = `item item-${item.type}`;
  el.dataset.id = item.id;
  const at = placement(item, page);
  el.style.left = `${at.x * scale}px`;
  el.style.top = `${at.y * scale}px`;
  el.style.width = `${item.w * scale}px`;
  el.style.height = `${item.h * scale}px`;
  if (at.turn) {
    el.style.transformOrigin = '0 0';
    el.style.transform = `rotate(${at.turn}deg)`;
  }

  switch (item.type) {
    case 'text':
      el.classList.add(`font-${item.font ?? 'sans'}`);
      el.style.fontSize = `${item.size * scale}px`;
      el.style.fontWeight = item.bold ? '700' : '400';
      el.style.fontStyle = item.italic ? 'italic' : 'normal';
      el.style.color = item.color;
      el.style.padding = `${A.TEXT_PAD * scale}px`;
      el.textContent = item.text;
      break;
    case 'image': {
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      img.src = images.get(item.image)?.url ?? '';
      el.append(img);
      break;
    }
    case 'rect':
      if (item.role === 'erase') el.classList.add('item-erase'); // a line of the PDF, edited
      el.style.background = item.fill;
      el.style.opacity = String(item.opacity ?? 1);
      if (item.blend === 'multiply') el.style.mixBlendMode = 'multiply';
      break;
    case 'pen':
      el.append(penSvg(item.points, item.w * scale, item.h * scale, item.color, item.width * scale, item.opacity));
      break;
    default:
      break;
  }
  return el;
}

export function penSvg(points, w, h, color, width, opacity = 1) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', String(Math.max(w, 1)));
  svg.setAttribute('height', String(Math.max(h, 1)));
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', A.penPath(points, w, h));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', color);
  path.setAttribute('stroke-width', String(width));
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  if (opacity !== 1) path.setAttribute('stroke-opacity', String(opacity));
  svg.append(path);
  return svg;
}

/** Fills a page's item layer. */
export function drawItems(layer, page, scale, images, { selected = null, skip = null } = {}) {
  for (const el of [...layer.children]) if (el.dataset.id !== skip) el.remove();
  for (const item of page.items) {
    if (item.id === skip) continue;
    const el = itemElement(item, page, scale, images);
    if (item.id === selected) addHandles(el, item);
    layer.append(el);
  }
}

// Corners to resize by: not for text (its size follows the words).
export function addHandles(el, item) {
  el.classList.add('is-selected');
  if (item.type === 'text') return;
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('span');
    handle.className = 'handle';
    handle.dataset.corner = corner;
    handle.style.left = corner.endsWith('w') ? '0' : '100%';
    handle.style.top = corner.startsWith('n') ? '0' : '100%';
    el.append(handle);
  }
}
