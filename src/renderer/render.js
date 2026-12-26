// Reading and drawing pages with pdf.js, and pictures prepared for PDFs.
import * as pdfjs from '../../node_modules/pdfjs-dist/build/pdf.min.mjs';

const BASE = new URL('../../node_modules/pdfjs-dist/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}build/pdf.worker.min.mjs`;

export const PX_PER_PT = 96 / 72; // zoom 100%: a point is 1/72 inch, a CSS pixel 1/96

/** Loads a PDF for showing. Throws an Error with a message for people. */
export async function loadPdf(bytes, name) {
  // pdf.js takes ownership of what it is given: keep the bytes for saving.
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    cMapUrl: `${BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${BASE}standard_fonts/`,
    wasmUrl: `${BASE}wasm/`,
    iccUrl: `${BASE}iccs/`,
    isEvalSupported: false,
    enableXfa: false,
    verbosity: 0,
  });
  task.onPassword = () => task.destroy(); // no password prompt yet: fail below
  try {
    const pdf = await task.promise;
    const pages = await Promise.all(
      Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1).then((p) => ({ view: [...p.view], rotate: p.rotate }))),
    );
    return { task, pdf, pages };
  } catch (err) {
    task.destroy();
    if (err?.name === 'PasswordException' || /password/i.test(err?.message ?? '')) {
      throw new Error(`"${name}" is protected with a password. pdf++ can't open password-protected PDFs yet.`);
    }
    throw new Error(`"${name}" could not be read as a PDF (${err?.message ?? err}).`);
  }
}

/**
 * Draws a page of a PDF into a canvas, `scale` CSS pixels per point, turned
 * `rotation` degrees. Returns { promise, cancel }.
 */
export function drawPdfPage(pdf, index, canvas, scale, rotation) {
  let task = null;
  let cancelled = false;
  const promise = pdf.getPage(index + 1).then((page) => {
    if (cancelled) return false;
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    const viewport = page.getViewport({ scale: scale * ratio, rotation });
    // Very large pages at high zoom: cap the canvas (browsers refuse huge ones).
    const cap = Math.min(1, Math.sqrt(32e6 / (viewport.width * viewport.height)));
    const fitted = cap < 1 ? page.getViewport({ scale: scale * ratio * cap, rotation }) : viewport;
    canvas.width = Math.max(1, Math.floor(fitted.width));
    canvas.height = Math.max(1, Math.floor(fitted.height));
    task = page.render({ canvas, viewport: fitted });
    return task.promise.then(
      () => true,
      (err) => {
        if (err?.name === 'RenderingCancelledException') return false;
        throw err;
      },
    );
  });
  return {
    promise,
    cancel() {
      cancelled = true;
      task?.cancel();
    },
  };
}

/** The widths of the letters on a page, by font: see letterWidths in src/shared/pagetext.js. */
export async function letterWidths(pdf, index) {
  const page = await pdf.getPage(index + 1);
  return window.pdfPageText.letterWidths(await page.getOperatorList(), pdfjs.OPS);
}

// ------------------------------------------------------------------ pictures

const isPng = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpeg = (b) => b[0] === 0xff && b[1] === 0xd8;

// A JPEG's EXIF orientation (1 = as stored), read from its APP1 segment.
function jpegOrientation(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1];
    const size = view.getUint16(i + 2);
    if (marker === 0xe1 && view.getUint32(i + 4) === 0x45786966) {
      const tiff = i + 10;
      const little = view.getUint16(tiff) === 0x4949;
      const u16 = (o) => view.getUint16(o, little);
      const ifd = tiff + view.getUint32(tiff + 4, little);
      for (let n = 0, count = u16(ifd); n < count; n++) {
        const entry = ifd + 2 + n * 12;
        if (u16(entry) === 0x0112) return u16(entry + 8);
      }
      return 1;
    }
    if (marker === 0xda) return 1; // image data: no EXIF before it
    i += 2 + size;
  }
  return 1;
}

async function encode(bitmap, type, width = bitmap.width, height = bitmap.height) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type, quality: 0.92 });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * A picture file made ready for a PDF: PNG or JPEG bytes (others are turned
 * into PNG, turned JPEGs are stored upright), its size in pixels, and a URL
 * of a copy no larger than 2400 px for the screen.
 */
export async function preparePicture(bytes, name) {
  let data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([data]));
  } catch {
    throw new Error(`"${name}" could not be read as a picture.`);
  }
  let type;
  if (isJpeg(data)) {
    type = 'jpg';
    if (jpegOrientation(data) !== 1) data = await encode(bitmap, 'image/jpeg'); // the bitmap is already upright
  } else if (isPng(data)) {
    type = 'png';
  } else {
    type = 'png';
    data = await encode(bitmap, 'image/png');
  }
  const { width, height } = bitmap;
  const longest = Math.max(width, height);
  let screen = data;
  if (longest > 2400) {
    const k = 2400 / longest;
    screen = await encode(bitmap, type === 'jpg' ? 'image/jpeg' : 'image/png', Math.round(width * k), Math.round(height * k));
  }
  bitmap.close();
  const url = URL.createObjectURL(new Blob([screen], { type: type === 'jpg' ? 'image/jpeg' : 'image/png' }));
  return { bytes: data, type, width, height, url, name };
}
