// SPDX-License-Identifier: AGPL-3.0-or-later
import { t, tn } from "./i18n.js";
// Small helpers shared by the interface.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") {
      // CSS variables ("--hl", "--cover") need setProperty: plain assignment ignores them
      for (const [p, x] of Object.entries(v)) if (p.startsWith("--")) { if (x != null) el.style.setProperty(p, String(x)); } else el.style[p] = x;
    }
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const clone = (v) => (v == null ? v : structuredClone(v));
export const uid = () => Math.random().toString(36).slice(2, 10);
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + " MB";
}

export function baseName(name) {
  return (name || "document").replace(/\.[a-z0-9]{2,5}$/i, "");
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function throttle(fn, ms) {
  let last = 0, timer = null, pending = null;
  return (...a) => {
    pending = a;
    const now = performance.now();
    const run = () => { last = performance.now(); timer = null; fn(...pending); };
    if (now - last >= ms) run();
    else if (!timer) timer = setTimeout(run, ms - (now - last));
  };
}

/* ---------- toasts ---------- */

// A short message at the bottom. The same message twice in a row is shown once (its timer restarts).
// action: { label, run } adds a button to the message.
export function toast(msg, kind = "info", ms = 4200, action = null) {
  const box = $("#toasts");
  const key = typeof msg === "string" ? `${kind}|${msg}` : "";
  const hide = (el) => { el.classList.add("out"); setTimeout(() => el.remove(), 300); };
  const same = key && [...box.children].find((el) => el.dataset.key === key && !el.classList.contains("out"));
  if (same) {
    clearTimeout(same._timer);
    same._timer = setTimeout(() => hide(same), ms);
    return same;
  }
  const el = h("div", { class: "toast " + kind, role: kind === "error" ? "alert" : "status", "data-key": key }, h("span", {}, msg));
  if (action) el.append(h("button", { type: "button", class: "toast-act", onclick: () => { hide(el); action.run(); } }, action.label));
  box.append(el);
  el._timer = setTimeout(() => hide(el), ms);
  return el;
}

/* ---------- saving files ----------
   On a normal website the browser downloads the file. Inside Claude's artifact viewer,
   downloads go through the viewer's own "downloads" capability. */

let downloadsCap;
async function viewerDownloads() {
  if (downloadsCap !== undefined) return downloadsCap;
  downloadsCap = null;
  try {
    if (window.claude?.use) downloadsCap = await Promise.race([window.claude.use("downloads"), new Promise((r) => setTimeout(() => r(null), 4000))]);
  } catch { downloadsCap = null; }
  return downloadsCap;
}

export async function saveFile(name, bytes, mime = "application/pdf") {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mime });
  const cap = await viewerDownloads();
  if (cap) {
    try {
      await cap.save({ filename: name, data: blob });
    } catch (e) {
      const err = new Error(e?.code === "declined" ? t("The download was cancelled.") : e?.message || t("This viewer could not save the file."));
      err.cancelled = e?.code === "declined";
      throw err;
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name, style: { display: "none" } });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 4000);
}

/* ---------- dialogs ---------- */

// Opens a modal built from `content`. Returns { el, close }. Resolves `closed` when it closes.
export function openDialog({ title, body, actions = [], wide = false, onClose, panel = null }) {
  if (panel) return openPanel({ id: panel, title, body, actions, onClose });
  const dlg = $("#dialog");
  dlg.className = wide ? "wide" : "";
  dlg.replaceChildren(
    h("form", { method: "dialog", class: "dlg", onsubmit: (e) => e.preventDefault() },
      h("header", {}, h("h2", {}, title), h("button", { type: "button", class: "icon ghost", "aria-label": t("Close"), onclick: () => close() }, icon("x"))),
      h("div", { class: "dlg-body" }, body),
      actions.length ? h("footer", {}, actions) : null,
    ),
  );
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (dlg.open) dlg.close();
    onClose?.();
  };
  dlg.onclose = () => { if (!closed) { closed = true; onClose?.(); } };
  dlg.onclick = (e) => { if (e.target === dlg) close(); };
  dlg.showModal();
  return { el: dlg, close };
}

/* ---------- side panel: tool settings next to the page, so the PDF stays in view ---------- */

let panelNow = null; // { id, close }

export function openPanel({ id, title, body, actions = [], onClose }) {
  panelNow?.close();
  const box = $("#sidepanel");
  const app = $("#app");
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (panelNow?.close === close) {
      panelNow = null;
      box.replaceChildren();
      box.hidden = true;
      delete app.dataset.panel;
    }
    onClose?.();
    document.dispatchEvent(new CustomEvent("panelchange", { detail: null }));
  };
  box.replaceChildren(
    h("form", { class: "dlg", onsubmit: (e) => e.preventDefault() },
      h("header", {}, h("h2", {}, title), h("button", { type: "button", class: "icon ghost", "aria-label": t("Close panel"), title: t("Close (Esc)"), onclick: () => close() }, icon("x"))),
      h("div", { class: "dlg-body" }, body),
      actions.length ? h("footer", {}, actions) : null,
    ),
  );
  box.hidden = false;
  box.scrollTop = 0;
  app.dataset.panel = id;
  panelNow = { id, close };
  document.dispatchEvent(new CustomEvent("panelchange", { detail: id }));
  return { el: box, close };
}

export const panelId = () => panelNow?.id || null;
export function closePanel() { panelNow?.close(); }

/* ---------- small popup menus (main menu, zoom, page actions) ---------- */

export function popupMenu(items, { anchor = null, x = 0, y = 0, align = "left", above = false } = {}) {
  const menu = $("#menu");
  const close = () => {
    menu.hidden = true;
    document.removeEventListener("pointerdown", away, true);
    document.removeEventListener("keydown", esc, true);
  };
  const away = (e) => { if (!menu.contains(e.target) && !(anchor && anchor.contains(e.target))) close(); };
  const esc = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); anchor?.focus?.(); } };
  // items: "-" (a line), { heading } (a small title over a group), or an entry: { label, run | href, icon, keys,
  // note (small grey text at the right, such as when a file was opened), checked, disabled, danger, cls }
  menu.replaceChildren(...items.filter(Boolean).map((it) => {
    if (it === "-") return h("hr");
    if (it.heading) return h("div", { class: "menu-head", role: "presentation" }, it.heading);
    if (it.href) return h("a", { class: "btn ghost", role: "menuitem", href: it.href, target: "_blank", rel: "noopener", onclick: () => close() }, it.icon ? icon(it.icon, 18) : null, it.label);
    return h("button", { type: "button", role: it.checked != null ? "menuitemcheckbox" : "menuitem", "aria-checked": it.checked != null ? String(Boolean(it.checked)) : null, disabled: it.disabled ? true : null, class: [it.danger ? "danger" : "", it.cls || ""].join(" ").trim() || null, title: it.title || null, onclick: () => { close(); it.run(); } },
      it.icon ? icon(it.icon, 18) : it.checked != null ? icon(it.checked ? "check" : "none", 18) : null, h("span", {}, it.label), it.note ? h("small", { class: "menu-note" }, it.note) : null, it.keys ? h("kbd", {}, macKeys(it.keys)) : null);
  }));
  menu.hidden = false;
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = x, top = y;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    left = align === "right" ? r.right - mw : r.left;
    top = above ? r.top - mh - 6 : r.bottom + 6;
  }
  menu.style.left = `${clamp(left, 8, window.innerWidth - mw - 8)}px`;
  menu.style.top = `${clamp(top, 8, window.innerHeight - mh - 8)}px`;
  setTimeout(() => {
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", esc, true);
  }, 0);
  menu.querySelector("button:not([disabled]), a")?.focus({ preventScroll: true });
  return close;
}

/* ---------- icons (drawn for Anchor PDF, 24px grid) ---------- */

const ICONS = {
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5l8.5 6.5 8.5-6.5"/>',
  certificate: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M7 8h10M7 11h6"/><circle cx="16" cy="15" r="2.5"/><path d="M14.5 17l-1 4 2.5-1.3L18.5 21l-1-4"/>',
  select: '<path d="M5 3l14 8-6 1.5L10 19z"/>',
  write: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21H11M14 3l5 5M14 3v5h5M19 8v3"/><path d="M8 12h6M8 15.5h4"/><path d="M14 21l.7-2.8 5.3-5.3 2.1 2.1-5.3 5.3z"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  edittext: '<path d="M4 7V5h10v2M9 5v12M6.5 17h5"/><path d="M14.5 19.5l1-3.5 5-5 2.5 2.5-5 5z"/>',
  sign: '<path d="M3 17c3-1 4-8 6-8s0 7 2 7 2-3 4-3 1 2 3 2"/><path d="M3 21h18"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/>',
  draw: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 7l3 3"/>',
  highlight: '<path d="M9 14l-4 4v2h5l3-3"/><path d="M9 14l7-9 4 4-9 7z"/>',
  import: '<path d="M14 3h4.5A1.5 1.5 0 0 1 20 4.5v15a1.5 1.5 0 0 1-1.5 1.5H14"/><path d="M3 12h11M10 8l4 4-4 4"/>',
  export: '<path d="M10 3H5.5A1.5 1.5 0 0 0 4 4.5v15A1.5 1.5 0 0 0 5.5 21H10"/><path d="M9 12h12M17 8l4 4-4 4"/>',
  mailcomments: '<rect x="2.5" y="6" width="13" height="10" rx="1.5"/><path d="M3 7l6 4.5L15 7"/><path d="M17.5 9.5H21v8h-2v2.5l-3-2.5h-4.5v-1"/>',
  findfields: '<rect x="3" y="4" width="13" height="5" rx="1"/><rect x="3" y="12" width="7" height="5" rx="1"/><circle cx="16.5" cy="16.5" r="3.5"/><path d="M19 19l2.5 2.5"/>',
  formfield: '<rect x="3" y="4" width="18" height="16" rx="2"/><rect x="6" y="7.5" width="12" height="3.5" rx=".8"/><path d="M6 15h1.8v1.8H6zM10 16h7"/>',
  ftext: '<rect x="2.5" y="7" width="19" height="10" rx="1.5"/><path d="M7 10v4M5.8 10h2.4M5.8 14h2.4"/>',
  fcheck: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 12.5l2.7 2.7L16.5 9"/>',
  fradio: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.2" fill="currentColor"/>',
  fchoice: '<rect x="2.5" y="7" width="19" height="10" rx="1.5"/><path d="M14.5 10.8l2 2 2-2"/><path d="M5.5 12h6"/>',
  fsign: '<rect x="2.5" y="6" width="19" height="12" rx="1.5"/><path d="M5.5 14.5c1.5-.5 2-3.5 3-3.5s0 3 1 3 1-1.5 2-1.5.5 1 1.5 1"/><path d="M15 14.5h4"/>',
  headerfooter: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M7.5 6h9M7.5 18h4M14.5 18h2"/><path d="M7.5 10.5h9M7.5 13.5h6" opacity=".45"/>',
  bates: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M7.5 6.5h9M7.5 9.5h6"/><rect x="9" y="14.5" width="8.5" height="4" rx="1"/><path d="M11 16.5h4.5"/>',
  labels: '<path d="M3 12.5V4.5A1.5 1.5 0 0 1 4.5 3h8L21 11.5 12.5 20z"/><circle cx="8" cy="8" r="1.6"/><path d="M11 12.5l2.5 2.5M13 10.5l2.5 2.5"/>',
  strike: '<path d="M4 12h16"/><path d="M16.5 7.5C16 5.9 14.3 5 12.2 5 9.7 5 8 6.3 8 8.1c0 1.2.7 2.1 2 2.6M8 16c.4 1.8 2.2 3 4.4 3 2.6 0 4.3-1.4 4.3-3.3 0-.6-.2-1.2-.5-1.7"/>',
  squiggly: '<path d="M7 4v7a5 5 0 0 0 10 0V4"/><path d="M3 20l2-1.6 2 1.6 2-1.6 2 1.6 2-1.6 2 1.6 2-1.6 2 1.6 2-1.6"/>',
  replace: '<path d="M3 8h11"/><path d="M5 5v6M12 5v6"/><path d="M14 21l3-6.5 3 6.5"/><path d="M4 16h7"/>',
  insert: '<path d="M4 6h16M4 10h6M14 10h6"/><path d="M8.5 20l3.5-7 3.5 7"/>',
  textbox: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M8 9h8M12 9v7"/>',
  callout: '<rect x="9" y="3" width="12" height="10" rx="1.5"/><path d="M9 9H6.5L3 20"/><path d="M3 20l.4-3.4M3 20l2.9-1.8"/><path d="M12 6.5h6M12 9.5h3.5"/>',
  cloud: '<path d="M6 7.5a2.2 2.2 0 0 1 4-1.3 2.2 2.2 0 0 1 4 0 2.2 2.2 0 0 1 4 1.3 2.2 2.2 0 0 1 0 4.5 2.2 2.2 0 0 1 0 4.5 2.2 2.2 0 0 1-4 1.3 2.2 2.2 0 0 1-4 0 2.2 2.2 0 0 1-4-1.3 2.2 2.2 0 0 1 0-4.5 2.2 2.2 0 0 1 0-4.5z"/>',
  comments: '<path d="M3 4h13v8H8.5L5 15v-3H3z"/><path d="M19 8h2v9h-2v3l-3.5-3H9v-2"/><path d="M6.5 7h6M6.5 9.5h4"/>',
  summary: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 11h7M9 14h7M9 17h4"/>',
  shapes: '<rect x="3" y="3" width="9" height="9" rx="1"/><circle cx="16.5" cy="16.5" r="4.5"/>',
  rect: '<rect x="4" y="5" width="16" height="14" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="9" ry="7"/>',
  line: '<path d="M5 19L19 5"/>',
  arrow: '<path d="M5 19L19 5M10 5h9v9"/>',
  whiteout: '<rect x="3" y="7" width="18" height="10" rx="1.5"/><path d="M7 12h10" stroke-dasharray="2 2"/>',
  redact: '<rect x="3" y="7" width="18" height="10" rx="1" fill="currentColor"/>',
  note: '<path d="M4 4h16v12H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  pages: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="9" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  numbers: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M10 17h4M12 17v-4l-1 1"/>',
  watermark: '<path d="M12 3s6 6.5 6 11a6 6 0 01-12 0c0-4.5 6-11 6-11z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/>',
  unlock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 017.5-2"/>',
  compress: '<path d="M8 3v5H3M16 3v5h5M8 21v-5H3M16 21v-5h5"/>',
  ocr: '<path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3"/><path d="M8 9h8M8 12h8M8 15h5"/>',
  convert: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  open: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>',
  pdf: '<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  compare: '<rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="14" y="4" width="7" height="16" rx="1.5"/><path d="M5.5 9h2M5.5 12h2M16.5 9h2M16.5 12h2M16.5 15h2"/>',
  idcard: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2.2"/><path d="M5.8 16c.6-1.6 1.8-2.4 3.2-2.4s2.6.8 3.2 2.4M14.5 10h4M14.5 13.5h3"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M3 14.5h18M9 4v16M15 4v16"/>',
  slides: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20h8M7 8h6M7 11h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
  zoomin: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5M8 11h6M11 8v6"/>',
  zoomout: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5M8 11h6"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  rotl: '<path d="M4 4v6h6"/><path d="M4.5 10A8 8 0 1112 20"/>',
  rotr: '<path d="M20 4v6h-6"/><path d="M19.5 10A8 8 0 1012 20"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3"/>',
  menu: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
  split: '<path d="M12 3v18M5 8l-3 4 3 4M19 8l3 4-3 4"/>',
  extract: '<path d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8z"/><path d="M12 11v6M9 14l3 3 3-3"/>',
  blank: '<path d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8z"/><path d="M14 3v5h5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5M13.5 5l-3 14"/>',
  bug: '<rect x="8" y="6" width="8" height="14" rx="4"/><path d="M12 20v-9M8.5 9.5 5 7M15.5 9.5 19 7M8 13H4M20 13h-4M8.5 17 5 19.5M15.5 17l3.5 2.5M9.5 6.5 8 4M14.5 6.5 16 4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 0 1 4.9.8c0 1.7-2.5 2.2-2.5 3.8M12 16.8v.2"/>',
  eyeoff: '<path d="M3 3l18 18"/><path d="M10.6 6.1A9.6 9.6 0 0 1 12 6c5.2 0 9 6 9 6a16.6 16.6 0 0 1-3.1 3.7M6.7 7.7C4.4 9.2 3 12 3 12s3.8 6 9 6c1.6 0 3-.4 4.2-1"/><path d="M9.9 10a3 3 0 0 0 4.1 4.1"/>',
  fileinfo: '<path d="M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h5"/><path d="M13 3v5h5v2.5"/><circle cx="16" cy="16" r="3"/><path d="M18.2 18.2 21 21"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20.5c.8-3.7 3.5-5.7 7-5.7s6.2 2 7 5.7"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1 0 1.6-.7 1.6-1.5 0-.9-.8-1.3-.8-2.1 0-.9.7-1.5 1.6-1.5H17a4 4 0 0 0 4-4c0-4.9-4-8.9-9-8.9z"/><circle cx="7.5" cy="11" r="1.1"/><circle cx="10" cy="7.3" r="1.1"/><circle cx="14.5" cy="7.3" r="1.1"/>',
  alert: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  github: '<path d="M9 19c-4 1.5-4-2-6-2.5M15 21v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 00-1.3-3.2 4.2 4.2 0 00-.1-3.2s-1.1-.3-3.5 1.3a12 12 0 00-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 00-.1 3.2A4.6 4.6 0 004 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 013 0V11M11 10.5v-6a1.5 1.5 0 013 0V11M14 9.5a1.5 1.5 0 013 0V14a7 7 0 01-7 7h-1a6 6 0 01-4.5-2.5L3 15.5a1.6 1.6 0 012.6-1.9L8 16"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z"/>',
  italic: '<path d="M10 5h8M6 19h8M14.5 5l-5 14"/>',
  install: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M12 7v7M9 11l3 3 3-3"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  exitfull: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
  onepage: '<rect x="7" y="3" width="10" height="18" rx="1.5"/>',
  twopages: '<rect x="2.5" y="4" width="8.5" height="16" rx="1.5"/><rect x="13" y="4" width="8.5" height="16" rx="1.5"/>',
  bookmark: '<path d="M6 3h12v18l-6-5-6 5z"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  prev: '<path d="M15 6l-6 6 6 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  italic: '<path d="M10 5h8M6 19h8M14.5 5l-5 14"/>',
  underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/>',
  listul: '<circle cx="5" cy="7" r="1.2"/><circle cx="5" cy="12" r="1.2"/><circle cx="5" cy="17" r="1.2"/><path d="M9.5 7H20M9.5 12H20M9.5 17H20"/>',
  listol: '<path d="M4 5.5h1.5V10M4 10h3M4 14.5c.3-.9 2.8-.9 2.8.6 0 1.2-2.8 2-2.8 3.4h3M10.5 7H20M10.5 12H20M10.5 17H20"/>',
  alignl: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  alignc: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  alignr: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  pagebreak: '<path d="M6 3v5h12V3M6 21v-5h12v5M3 12h2.5M9 12h2M13 12h2M18.5 12H21"/>',
  invoice: '<path d="M6 2.5h12v19l-2.5-1.6-2.5 1.6-2.5-1.6-2.5 1.6L6 21.5z"/><path d="M9 7.5h6M9 11h6M9 14.5h3.5"/>',
  nightpage: '<path d="M6 2.5h8.5L19 7v14.5H6z"/><path d="M14.5 2.5V7H19"/><path d="M15.9 15.6A3.4 3.4 0 0 1 11.4 11.1a3.4 3.4 0 1 0 4.5 4.5z"/>',
  props: '<path d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  app: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8h18M6 6h.01M8.5 6h.01"/>',
  reverse: '<path d="M7 20V4M7 4L4 7M7 4l3 3M17 4v16M17 20l-3-3M17 20l3-3"/>',
  interleave: '<path d="M5 3v18M19 3v18M5 6h7M12 9h7M5 12h7M12 15h7M5 18h7"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14"/>',
  stamp: '<path d="M10 3h4v5l2 3H8l2-3z"/><rect x="4" y="11" width="16" height="5" rx="1"/><path d="M5 20h14"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  dot: '<circle cx="12" cy="12" r="3.6" fill="currentColor"/>',
  minus: '<path d="M5 12h14"/>',
  square: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
  fillin: '<path d="M4 12.5l4 4 8.5-9"/><path d="M14 20h6"/>',
  initials: '<path d="M3.5 18L7.5 6l4 12M5 14h5"/><path d="M14 6h3a3 3 0 0 1 0 6h-3zM14 12h3.5a3 3 0 0 1 0 6H14z"/>',
  allpages: '<rect x="8" y="8" width="12" height="13" rx="1.5"/><path d="M4 16V4.5A1.5 1.5 0 0 1 5.5 3H16"/><path d="M11 14.5l2 2 4-4"/>',
  clearform: '<path d="M20 20H9l-5-5a2 2 0 0 1 0-2.8l8-8a2 2 0 0 1 2.8 0l5 5a2 2 0 0 1 0 2.8L13 19"/><path d="M8 10l6 6"/>',
  chevup: '<path d="M6 15l6-6 6 6"/>',
  play: '<path d="M7 5v14l12-7z"/>',
  snapshot: '<path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3"/><circle cx="12" cy="12" r="3"/>',
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="1.5"/><path d="M9.5 4V3a1 1 0 011-1h3a1 1 0 011 1v1M9 10h6M9 14h6M9 18h3"/>',
  paste: '<path d="M9 4H7a1 1 0 00-1 1v15a1 1 0 001 1h10a1 1 0 001-1V5a1 1 0 00-1-1h-2"/><rect x="9" y="2.5" width="6" height="3" rx="1"/><path d="M12 9v7M9 13l3 3 3-3"/>',
  bookmarkadd: '<path d="M7 3h10v18l-5-4-5 4z"/><path d="M12 7v6M9 10h6"/>',
  headings: '<path d="M5 5v14M13 5v14M5 12h8M17 8h3M17 13h3M17 18h3"/>',
  files: '<path d="M8 7V4a1 1 0 011-1h7l4 4v11a1 1 0 01-1 1h-3"/><path d="M4 8a1 1 0 011-1h7l4 4v9a1 1 0 01-1 1H5a1 1 0 01-1-1z"/>',
  globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.4 2.4 2.4 13.6 0 16M12 4c-2.4 2.4-2.4 13.6 0 16"/>',
  weblinks: '<circle cx="12" cy="10" r="6.5"/><path d="M5.5 10h13M12 3.5c1.9 1.9 1.9 11.1 0 13M12 3.5c-1.9 1.9-1.9 11.1 0 13M5 21h14"/>',
  polygon: '<path d="M12 3l8 6-3 11H7L4 9z"/>',
  pagesize: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 9l6 6M15 11v4h-4M9 13V9h4"/>',
  target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  indent: '<path d="M4 5h16M10 10h10M10 14h10M4 19h16M4 9l3 3-3 3"/>',
  outdent: '<path d="M4 5h16M10 10h10M10 14h10M4 19h16M7 9l-3 3 3 3"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  expand: '<path d="M7 7l5 5 5-5M7 13l5 5 5-5"/>',
  collapse: '<path d="M7 11l5-5 5 5M7 17l5-5 5 5"/>',
  readmode: '<path d="M3 5.5c3-1.2 6-1 9 1 3-2 6-2.2 9-1V19c-3-1.2-6-1-9 1-3-2-6-2.2-9-1z"/><path d="M12 6.5V20"/>',
  attach: '<path d="M20.5 11.5l-8.6 8.6a5 5 0 01-7.1-7.1l8.6-8.6a3.4 3.4 0 014.8 4.8l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9"/>',
  background: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M5 9l6-6M5 15L17 3M6 21L19 8M12 21l7-7"/>',
  restrict: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 018 0v3M9.5 15h5"/>',
  lockmany: '<rect x="3" y="11" width="11" height="9" rx="1.5"/><path d="M5.5 11V8.5a3 3 0 016 0V11M10.5 5.2A3 3 0 0116.5 6v2M17 11h2.5a1.5 1.5 0 011.5 1.5V18a1.5 1.5 0 01-1.5 1.5H17"/>',
  pictures: '<rect x="3" y="7" width="14" height="12" rx="1.5"/><path d="M7 4h12a2 2 0 012 2v10"/><circle cx="8" cy="11.5" r="1.5"/><path d="M3 17l4-3.5 3 2.5 3-3 4 3.5"/>',
  replacepages: '<rect x="3" y="4" width="8" height="11" rx="1"/><rect x="13" y="9" width="8" height="11" rx="1"/><path d="M14 4.5h3a2 2 0 012 2V8M17.5 6.5L19 8l1.5-1.5M10 19.5H7a2 2 0 01-2-2V16M6.5 17.5L5 16l-1.5 1.5"/>',
  newblank: '<path d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  speaker: '<path d="M4 9.5h4l5-4v13l-5-4H4z"/><path d="M16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/>',
  loupe: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M8 10.5h5M10.5 8v5"/>',
  ruler: '<rect x="2.5" y="8" width="19" height="8" rx="1.2" transform="rotate(-30 12 12)"/><path d="M6.9 11.5l1.2 2M9.5 10l1.8 3.1M12.1 8.5l1.2 2M14.7 7l1.8 3.1"/>',
  textview: '<path d="M4 5h16M4 9h16M4 13h11M4 17h13"/><path d="M18 14v6M15.5 20h5"/>',
  reverseview: '<rect x="4" y="3" width="9" height="7" rx="1"/><rect x="4" y="14" width="9" height="7" rx="1"/><path d="M18 5v14M15.5 16.5L18 19l2.5-2.5"/>',
  singlepage: '<rect x="6" y="3" width="12" height="18" rx="1.5"/><path d="M9 7.5h6M9 11h6M9 14.5h4"/>',
  coverpage: '<rect x="12.5" y="4" width="8.5" height="16" rx="1"/><path d="M3 4h7v16H3" stroke-dasharray="2 2"/>',
  transitions: '<rect x="3" y="5" width="11" height="14" rx="1"/><path d="M14 8h5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-5"/><path d="M7 12h5M10 9.5l2.5 2.5-2.5 2.5"/>',
  wordcount: '<path d="M4 6h10M4 10h10M4 14h6"/><path d="M15 13h6M15 17h6M17 11l-1 8M20 11l-1 8"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z"/>',
  chevdown: '<path d="M6 9l6 6 6-6"/>',
  ribbon: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 6.5h3M12 6.5h3"/>',
  sidebarleft: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  none: '',
};

export function icon(name, size = 20) {
  const span = document.createElement("span");
  span.className = "ic";
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  return span;
}

/* ---------- reading files ---------- */

export function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(file);
  });
}

export function kindOf(file, bytes) {
  const name = (file.name || "").toLowerCase();
  const b = bytes;
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "pdf";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpeg";
  if (b[0] === 0x89 && b[1] === 0x50) return "png";
  if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) return "tiff";
  if (b[0] === 0x47 && b[1] === 0x49) return "gif";
  if (b[0] === 0x42 && b[1] === 0x4d) return "bmp";
  if (name.endsWith(".webp") || (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)) return "webp";
  if (/\.(heic|heif)$/.test(name)) return "heic";
  if (/\.(avif)$/.test(name)) return "avif";
  if (/\.(xps|oxps)$/.test(name)) return "xps";
  if (/\.(epub)$/.test(name)) return "epub";
  if (/\.(cbz)$/.test(name)) return "cbz";
  if (/\.(svg)$/.test(name)) return "svg";
  if (name.endsWith(".pdf")) return "pdf";
  if (name.endsWith(".txt") || file.type === "text/plain") return "txt";
  return "unknown";
}

// JPEG EXIF orientation (1 = upright). Phones often store photos sideways with a tag.
export function jpegOrientation(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      const t = i + 10;
      const le = b[t] === 0x49;
      const u16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const u32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
      const ifd = t + u32(t + 4);
      const n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (u16(e) === 0x0112) return u16(e + 8) || 1;
      }
      return 1;
    }
    if (marker === 0xda) return 1;
    i += 2 + len;
  }
  return 1;
}

// Decodes an image the browser understands and re-encodes it upright (JPEG for photos, PNG otherwise).
export async function normalizeImage(bytes, type, forcePng = false) {
  const blob = new Blob([bytes], { type });
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext("2d");
  ctx.drawImage(bmp, 0, 0);
  let alpha = false;
  if (!forcePng) {
    const d = ctx.getImageData(0, 0, Math.min(c.width, 400), Math.min(c.height, 400)).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { alpha = true; break; }
  }
  const outType = forcePng || alpha ? "image/png" : "image/jpeg";
  const out = await new Promise((r) => c.toBlob(r, outType, 0.92));
  return new Uint8Array(await out.arrayBuffer());
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
// Where people use inches and US Letter paper: US English in an American time zone. Everywhere else: cm and A4.
export function usCustomary() {
  let tz = "";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* old browser */ }
  return /^en-US$/i.test(navigator.language || "") && (/^America\//.test(tz) || tz === "Pacific/Honolulu");
}
// "Ctrl+O" as a Mac user sees it: the app listens to Command there.
export const macKeys = (k) => (isMac ? String(k).replace(/Ctrl\+/g, "⌘").replace(/Shift\+/g, "⇧") : k);
export const mod = (e) => (isMac ? e.metaKey : e.ctrlKey);
