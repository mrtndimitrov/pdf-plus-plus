// What the parts of the page share: the open documents (app.js keeps them),
// and a few helpers for dialogs and menus.

/**
 * docs, active: the tabs and the one on screen; viewer (viewer.js);
 * showStatus(text, { stay }), run(command name), newPdf(name, blocks) (a new
 * tab, app.js). Filled in by app.js before anything is used.
 */
export const app = { docs: [], active: null, viewer: null, showStatus() {}, run() {}, newPdf() {} };

// Where the reader was last, 'pages' or 'summary' (the summary panel): a
// selection there is what gets read, even when the focus has moved on.
export const area = { last: 'pages' };

export const byId = (id) => document.getElementById(id);
export const numberFormat = new Intl.NumberFormat();
export const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
export const dialogOpen = () => Boolean(document.querySelector('dialog[open]'));

export function focusActive() {
  app.viewer?.scroller.focus({ preventScroll: true });
}

export function remember(name, value) {
  try {
    if (value === null) localStorage.removeItem(name);
    else localStorage.setItem(name, String(value));
  } catch {
    /* storage unavailable: just not remembered */
  }
}

export function recall(name) {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}

export function patchFor(path, value) {
  const [section, field] = path.split('.');
  return field ? { [section]: { [field]: value } } : { [section]: value };
}

// options: [value, label] pairs, or [group, [[value, label], ...]] groups. A
// saved value that isn't among them (a voice, before the list has come) is
// shown as it is.
export function fillSelect(select, options, value) {
  select.replaceChildren(
    ...options.map(([optionValue, label]) => {
      if (!Array.isArray(label)) return new Option(label, optionValue);
      const group = document.createElement('optgroup');
      group.label = optionValue;
      group.append(...label.map(([v, l]) => new Option(l, v)));
      return group;
    }),
  );
  if (![...select.options].some((option) => option.value === value)) select.append(new Option(value, value));
  select.value = value;
}

/* global marked, DOMPurify */
/** A summary's Markdown as the panel shows it, sanitized. */
export const renderMarkdown = (markdown) => DOMPurify.sanitize(marked.parse(markdown, { gfm: true }), { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['img', 'video', 'audio', 'style', 'form', 'input', 'button'] });
