// SPDX-License-Identifier: AGPL-3.0-or-later
// The page view: renders pages, draws what you add on top of them, and handles every
// pointer tool (text, draw, shapes, highlight, white-out, redact, notes, edit text, forms).
import { t, tn } from "./i18n.js";
import { state, on, emit, editObjects, findObject, pageByKey, history, images, search, setObjects } from "./state.js";
import { call } from "./rpc.js";
import { $, h, uid, clamp, clone, hexToRgb, throttle, debounce, toast, icon, mod, baseName } from "./util.js";
import { ensureFont, baselineRatio, cssFamily, fontKey, measure, textCss, matchFont, usesOwnFont, FAMILIES } from "./fonts.js";
import { styleOf } from "./fontmatch.js";
import { cloudSegments, calloutLine, caretBox } from "./geom.js";
import { textsForPage, dateText } from "./numbering.js";

const SVGNS = "http://www.w3.org/2000/svg";
const views = new Map(); // page key -> view
let viewerEl, pagesEl, io;
let editing = null; // { key, id, textarea, before, isNew }
let popover = null;
const dpr = () => Math.min(window.devicePixelRatio || 1, 2.5);

/* ======================================================================
   Setup and page elements
   ====================================================================== */

export function initViewer() {
  viewerEl = $("#viewer");
  pagesEl = $("#pages");
  io = new IntersectionObserver(onIntersect, { root: viewerEl, rootMargin: "120% 0px" });
  pagesEl.addEventListener("pointerdown", onPointerDown);
  viewerEl.addEventListener("pointerdown", onHandDown, true);
  pagesEl.addEventListener("pointermove", onHover);
  pagesEl.addEventListener("dblclick", onDoubleClick);
  viewerEl.addEventListener("scroll", throttle(updateCurrent, 120), { passive: true });
  viewerEl.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("resize", debounce(() => state.fit && fitZoom(), 150));
  document.addEventListener("keydown", onKey);
  document.addEventListener("panelchange", () => requestAnimationFrame(() => { if (state.fit) fitZoom(); updateCurrent(); }));
  on((what, detail) => {
    if (what === "pages") syncPages();
    else if (what === "objects") redraw(detail);
    else if (what === "selection" || what === "settings" || what === "search") redrawAll();
    else if (what === "zoom") applyZoom();
    else if (what === "invalidate") invalidate(detail);
    else if (what === "tool") {
      closePopover(); finishEdit(); clearHover(); finishPolygon();
      if (state.tool === "edittext") checkEditable();
    }
  });
}

function syncPages() {
  const keys = new Set(state.pages.map((p) => p.key));
  for (const [k, v] of views) {
    if (!keys.has(k)) {
      io.unobserve(v.el);
      v.el.remove();
      views.delete(k);
    }
  }
  const multi = new Set(state.pages.map((p) => p.src)).size > 1;
  let lastSrc = null;
  // Reverse view shows the last page first; the file and the page numbers keep their order
  const order = state.reverseView ? [...state.pages].reverse() : state.pages;
  order.forEach((p, i) => {
    let v = views.get(p.key);
    if (!v) v = createView(p);
    v.page = p;
    if (pagesEl.children[i] !== v.el) pagesEl.insertBefore(v.el, pagesEl.children[i] || null);
    v.num.textContent = String(state.pages.indexOf(p) + 1);
    v.srcLbl.textContent = multi && p.src !== lastSrc ? state.sources.get(p.src)?.name || "" : "";
    lastSrc = p.src;
    sizeView(v);
  });
  layoutClasses();
  if (state.fit) fitZoom();
  updateCurrent();
}

function createView(p) {
  const el = h("div", { class: "page", "data-key": p.key });
  const canvas = h("canvas", { width: "0", height: "0" });
  const layer = h("div", { class: "pg-layer" });
  const objs = h("div", { class: "pg-objs" });
  const extras = h("div", { class: "pg-extras" });
  const forms = h("div", { class: "pg-forms" });
  const linksEl = h("div", { class: "pg-links" });
  const sel = h("div", { class: "pg-sel" });
  layer.append(objs, extras, linksEl, forms, sel);
  const num = h("div", { class: "pg-num" });
  const srcLbl = h("div", { class: "pg-src" });
  el.append(canvas, layer, num, srcLbl);
  const v = { key: p.key, page: p, el, canvas, layer, objs, extras, forms, linksEl, sel, num, srcLbl, scale: 0, visible: false, widgets: null, lines: null, links: null };
  views.set(p.key, v);
  io.observe(el);
  drawOverlay(v);
  return v;
}

function sizeView(v) {
  const { w, h: ht } = v.page;
  const z = state.zoom;
  v.el.style.width = `${Math.round(w * z)}px`;
  v.el.style.height = `${Math.round(ht * z)}px`;
  v.layer.style.width = `${w}px`;
  v.layer.style.height = `${ht}px`;
  v.layer.style.transform = `scale(${z})`;
  v.layer.style.setProperty("--inv", String(1 / z));
}

function onIntersect(entries) {
  for (const e of entries) {
    const v = views.get(e.target.dataset.key);
    if (!v) continue;
    // a hidden viewer reports every page as "intersecting" with zero area: ignore that
    v.visible = e.isIntersecting && e.intersectionRect.height > 0 && viewerEl.clientHeight > 0;
    if (v.visible) {
      want(v);
      loadForms(v);
      loadLinks(v);
    } else if (state.pages.length > 30 && v.scale) {
      v.canvas.width = 0; // free memory for pages far away
      v.canvas.removeAttribute("data-rendered");
      v.scale = 0;
    }
  }
}

/* ---------- rendering ---------- */

const queue = new Set();
let pumping = false;

function want(v) {
  const s = state.zoom * dpr();
  if (v.visible && viewerEl.clientHeight > 0 && Math.abs(v.scale - s) > 0.001) {
    queue.add(v.key);
    pump();
  }
}

async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.size) {
    let best = null, bestD = Infinity;
    for (const k of queue) {
      const v = views.get(k);
      if (!v || !v.visible) { queue.delete(k); continue; }
      const d = Math.abs(state.pages.indexOf(v.page) - state.currentPage);
      if (d < bestD) { best = v; bestD = d; }
    }
    if (!best) break;
    queue.delete(best.key);
    const scale = state.zoom * dpr();
    try {
      const src = state.sources.get(best.page.src);
      const sig = hideSig(best.key);
      const r = await call("render", [best.page.src, best.page.index, scale, { widgets: !src?.hasForm, night: nightPages(), hide: hiddenAnnots(best.key), annots: !state.hideComments }]);
      if (!views.has(best.key)) continue;
      best.canvas.width = r.width;
      best.canvas.height = r.height;
      best.canvas.getContext("2d").putImageData(new ImageData(r.pixels, r.width, r.height), 0, 0);
      best.canvas.dataset.rendered = "1";
      best.scale = scale;
      best.hideSig = sig;
    } catch (err) {
      console.error(err);
    }
  }
  pumping = false;
}

function invalidate(key) {
  const list = key ? [views.get(key)] : [...views.values()];
  for (const v of list) {
    if (!v) continue;
    v.scale = 0;
    v.widgets = null;
    v.lines = null;
    v.links = null;
    sizeView(v);
    want(v);
    loadForms(v);
    if (v.visible) loadLinks(v); else v.linksEl.replaceChildren();
    drawOverlay(v);
  }
}

/* ---------- zoom and position ---------- */

export function fitZoom() {
  if (!state.pages.length || !viewerEl.clientWidth) return;
  const spread = isSpread();
  const pad = window.innerWidth < 760 ? 16 : 56;
  const availW = viewerEl.clientWidth - pad - (spread ? 18 : 0);
  let z;
  if (state.fit === "page") {
    const p = state.pages[state.currentPage] || state.pages[0];
    const first = pairStart(state.currentPage);
    const row = spread ? state.pages.slice(first, state.coverPage && first === 0 ? 1 : first + 2) : [p];
    const w = row.reduce((n, q) => n + q.w, 0), ht = Math.max(...row.map((q) => q.h));
    z = Math.min(availW / w, (viewerEl.clientHeight - 52) / ht);
  } else {
    const maxW = Math.max(...state.pages.map((p) => p.w));
    z = availW / (spread ? 2 * maxW : maxW);
  }
  setZoom(clamp(z, 0.1, 2.5), true);
}

// side by side only in the pages' own order: reverse view shows one column
const isSpread = () => Boolean(state.spread) && state.pages.length > 1 && !state.singlePage && !state.reverseView;

// The page display: two pages side by side (like a book, optionally with the first page alone as a cover),
// one page at a time, and the pages last to first.
function layoutClasses() {
  pagesEl.classList.toggle("spread", isSpread());
  pagesEl.classList.toggle("cover", isSpread() && Boolean(state.coverPage));
  pagesEl.classList.toggle("single", Boolean(state.singlePage));
  markCurrent();
}
function markCurrent() {
  const cur = state.pages[state.currentPage]?.key;
  for (const v of views.values()) v.el.classList.toggle("current", v.key === cur);
}

export function setSpread(on) {
  state.spread = Boolean(on);
  if (on) {
    state.singlePage = false;
    if (state.reverseView) { state.reverseView = false; syncPages(); }
  }
  relayout();
}
export function setCoverPage(on) { state.coverPage = Boolean(on); relayout(); }
export function setSinglePage(on) {
  state.singlePage = Boolean(on);
  if (on) state.spread = false;
  relayout();
}
export function setReverseView(on) {
  const page = state.currentPage;
  state.reverseView = Boolean(on);
  if (on) state.spread = false;
  syncPages();
  layoutClasses();
  if (state.fit) fitZoom();
  requestAnimationFrame(() => scrollToPage(page));
  emit("view-options");
}
function relayout() {
  const page = state.currentPage;
  layoutClasses();
  if (state.fit) fitZoom();
  requestAnimationFrame(() => scrollToPage(page));
  emit("view-options");
}

// How far PageDown moves: one page, or one pair of pages side by side.
export const pageStep = () => (isSpread() ? 2 : 1);
// The first page of the pair that page i is in (with a cover, the pairs start at the second page).
export const pairStart = (i) => (!isSpread() ? i : state.coverPage ? (i === 0 ? 0 : i - ((i - 1) % 2)) : i - (i % 2));

export function setZoom(z, fromFit = false) {
  const old = state.zoom;
  z = clamp(z, 0.1, 5);
  if (!fromFit) state.fit = false;
  if (Math.abs(z - old) < 0.001) return;
  // keep the same spot in view
  const ratio = viewerEl.scrollTop / Math.max(1, viewerEl.scrollHeight);
  state.zoom = z;
  emit("zoom");
  viewerEl.scrollTop = ratio * viewerEl.scrollHeight;
}

const rerenderVisible = debounce(() => { for (const v of views.values()) want(v); }, 180);

function applyZoom() {
  for (const v of views.values()) sizeView(v);
  rerenderVisible();
}

let lastFlip = 0;
function onWheel(e) {
  // one page at a time: scrolling on past the end of the page turns it
  if (!mod(e) && state.singlePage && state.view === "edit" && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    const atEnd = viewerEl.scrollTop + viewerEl.clientHeight >= viewerEl.scrollHeight - 2;
    const atTop = viewerEl.scrollTop <= 1;
    const d = (e.deltaY > 0 && atEnd ? 1 : e.deltaY < 0 && atTop ? -1 : 0) * (state.reverseView ? -1 : 1);
    const next = state.currentPage + d;
    if (d && next >= 0 && next < state.pages.length && performance.now() - lastFlip > 450) {
      lastFlip = performance.now();
      e.preventDefault();
      scrollToPage(next);
    }
    return;
  }
  if (!mod(e)) return;
  e.preventDefault();
  setZoom(state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
}

function updateCurrent() {
  if (!viewerEl.clientHeight || state.view !== "edit") return;
  const mid = viewerEl.getBoundingClientRect().top + viewerEl.clientHeight / 3;
  let cur = 0, rowTop = -Infinity;
  state.pages.forEach((p, i) => {
    const v = views.get(p.key);
    if (!v) return;
    const top = v.el.getBoundingClientRect().top;
    if (top <= mid && top > rowTop + 1) { cur = i; rowTop = top; }
  });
  if (state.singlePage) return; // one page at a time: only the page keys move on
  if (cur !== state.currentPage) {
    state.currentPage = cur;
    markCurrent();
    emit("current");
  }
}

export function scrollToPage(i, behavior = "auto") {
  const p = state.pages[clamp(i, 0, state.pages.length - 1)];
  const v = p && views.get(p.key);
  if (!v) return;
  state.currentPage = state.pages.indexOf(p);
  markCurrent();
  if (state.singlePage) { want(v); viewerEl.scrollTo({ top: 0, behavior: "auto" }); }
  else viewerEl.scrollTo({ top: v.el.offsetTop - 28, behavior });
  emit("current");
}

// A spot on a page (y in page points from the top; null: the top of the page), for bookmarks.
export function scrollToPoint(i, y) {
  const p = state.pages[clamp(i, 0, state.pages.length - 1)];
  const v = p && views.get(p.key);
  if (!v) return;
  if (!Number.isFinite(y) || y <= 0) return scrollToPage(i);
  state.currentPage = state.pages.indexOf(p);
  markCurrent();
  if (state.singlePage) { want(v); viewerEl.scrollTo({ top: Math.max(0, y * state.zoom - 12) }); }
  else viewerEl.scrollTo({ top: v.el.offsetTop + y * state.zoom - 12 });
  emit("current");
}

// The page under a point of the screen, and the point in page points: { key, page, x, y, el } or null.
export function pageAt(clientX, clientY) {
  for (const v of views.values()) {
    const r = v.el.getBoundingClientRect();
    if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
      const z = r.width / v.page.w;
      return { key: v.key, page: v.page, x: (clientX - r.left) / z, y: (clientY - r.top) / z, el: v.el, zoom: z };
    }
  }
  return null;
}
export const viewOf = (key) => views.get(key)?.el || null;

// Other modules draw on the pages too (guides, previews): painter(pageView, append)
const painters = [];
export function addPainter(fn) { painters.push(fn); }

export function scrollToRect(key, rect) {
  const v = views.get(key);
  if (!v) return;
  const top = v.el.offsetTop + rect[1] * state.zoom - viewerEl.clientHeight / 3;
  viewerEl.scrollTo({ top, behavior: "smooth" });
}

/* ======================================================================
   Drawing what the user added
   ====================================================================== */

function redraw(key) {
  const v = views.get(key);
  if (!v) return;
  // a comment of the file was deleted, or the deletion undone: draw the page again
  if (v.hideSig != null && v.hideSig !== hideSig(key)) { v.scale = 0; want(v); }
  drawOverlay(v);
}

// The file's own comments the user deleted: they leave the screen now, and the file when it is saved.
function hiddenAnnots(key) {
  return (state.objects[key] || []).filter((o) => o.type === "delannot").map((o) => o.i);
}
const hideSig = (key) => hiddenAnnots(key).join(",") + (state.hideComments ? "|h" : "");

// "Hide comments": for reading. Only the screen changes; the comments stay in the file.
export function setHideComments(on) {
  state.hideComments = Boolean(on);
  pagesEl.classList.toggle("hide-comments", state.hideComments);
  if (state.hideComments) { closePopover(); if (COMMENT_TYPES.has(findObject(state.selection?.key, state.selection?.id)?.type)) select(null); }
  for (const v of views.values()) if (v.hideSig != null && v.hideSig !== hideSig(v.key)) { v.scale = 0; want(v); }
  emit("hidecomments");
}

// What counts as a comment: these become PDF annotations and show in the Comments list.
export const COMMENT_TYPES = new Set(["highlight", "note", "caret", "textbox"]);

// Dark pages for night reading (set on the root element, so it applies before the first page is drawn).
export const nightPages = () => document.documentElement.dataset.night === "1";
// Draws every page again, for instance after switching dark pages on or off.
export function rerenderAll() {
  invalidate();
}

export function redrawAll() {
  for (const v of views.values()) drawOverlay(v);
}

function px(n) { return `${n}px`; }

function quadBox(q) {
  const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function drawOverlay(v) {
  if (editing && editing.key === v.key) return; // keep the text box being typed in
  v.objs.replaceChildren();
  for (const o of state.objects[v.key] || []) renderObject(v, o);
  drawExtras(v);
  drawSelection(v);
}

function rotateCss(o) {
  return o.angle ? `rotate(${-o.angle}deg)` : "";
}

function renderObject(v, o) {
  const add = (el) => { el.dataset.id = o.id; v.objs.append(el); return el; };
  switch (o.type) {
    case "text":
    case "edittext": {
      if (o.type === "edittext") {
        const c = o.cover;
        add(h("div", { class: "obj obj-cover", style: { left: px(c.x), top: px(c.y), width: px(c.w), height: px(c.h), "--cover": c.fill || "#fff" } }));
      }
      const css = textCss(o);
      ensureFont(css.key).then(() => {}, () => {});
      const el = add(h("div", { class: "obj obj-text" + (o.text ? "" : " empty"), style: {
        left: px(o.x), top: px(o.y), fontSize: px(o.size), fontFamily: css.fontFamily, fontStyle: css.fontStyle, color: o.color, transform: rotateCss(o),
      } }));
      if (usesOwnFont(o)) ownPicture(v, o, el, css.key);
      el.textContent = o.text;
      break;
    }
    case "image": {
      const img = images.get(o.image);
      add(h("img", { class: "obj obj-image", src: img?.url || "", alt: "", draggable: "false", style: {
        left: px(o.x), top: px(o.y), width: px(o.w), height: px(o.h), opacity: o.opacity ?? 1, transform: rotateCss(o),
      } }));
      break;
    }
    case "rect":
    case "ellipse":
      add(h("div", { class: "obj obj-box", style: {
        left: px(o.x), top: px(o.y), width: px(o.w), height: px(o.h),
        border: o.stroke ? `${o.lineWidth}px solid ${o.stroke}` : "none",
        background: o.fill || "transparent", borderRadius: o.type === "ellipse" ? "50%" : "0",
      } }));
      break;
    case "whiteout":
      add(h("div", { class: "obj obj-box obj-whiteout", style: { left: px(o.x), top: px(o.y), width: px(o.w), height: px(o.h) } }));
      break;
    case "link": {
      // on screen only: a dashed frame, so the link can be found and changed; the saved file shows no frame
      const target = o.uri ? o.uri.replace(/^mailto:/, "") : o.to ? t("Page {n}", { n: state.pages.findIndex((p) => p.key === o.to) + 1 }) : t("No target yet");
      add(h("div", { class: "obj obj-link" + (o.uri || o.to ? "" : " empty"), title: t("Link: {target}", { target }), style: { left: px(o.x), top: px(o.y), width: px(o.w), height: px(o.h) } }));
      break;
    }
    case "polygon": {
      const { mk } = pageSvg(v, o);
      const pts = [];
      for (let i = 0; i + 1 < o.points.length; i += 2) pts.push(`${o.points[i]},${o.points[i + 1]}`);
      const n = mk("polygon", { points: pts.join(" "), stroke: o.stroke || "none", "stroke-width": o.lineWidth, fill: o.fill || "none", "stroke-linejoin": "round" });
      if (o.fill) n.style.pointerEvents = "visiblePainted";
      mk("polygon", { points: pts.join(" "), stroke: "transparent", "stroke-width": Math.max(10, o.lineWidth + 8), fill: "none" });
      break;
    }
    case "redact": {
      const boxes = o.quads ? o.quads.map(quadBox) : [[o.x, o.y, o.x + o.w, o.y + o.h]];
      const sel = state.selection?.key === v.key && state.selection.id === o.id;
      boxes.forEach((b, i) => {
        const el = add(h("div", { class: "obj obj-box obj-redact" + (sel ? " sel" : ""), title: t("Removed for good when you download or print. Select it to see what is under it."), style: { left: px(b[0]), top: px(b[1]), width: px(b[2] - b[0]), height: px(b[3] - b[1]) } }));
        if (i === 0 && b[3] - b[1] > 11 && b[2] - b[0] > 40) el.append(h("span", {}, t("REDACT")));
      });
      break;
    }
    case "highlight":
      for (const q of o.quads) {
        const b = quadBox(q);
        add(h("div", { class: `obj obj-hl cm ${o.style || ""}`, title: o.text || null, style: { left: px(b[0]), top: px(b[1]), width: px(b[2] - b[0]), height: px(b[3] - b[1]), "--hl": o.color } }));
      }
      if (o.style === "replace" && o.quads.length) {
        const b = quadBox(o.quads[o.quads.length - 1]);
        add(caretMark(b[2], b[1], b[3], o.color, o.text));
      }
      break;
    case "caret":
      add(caretMark(o.x, o.top, o.bottom, o.color, o.text || t("Insert text")));
      break;
    case "textbox": {
      const bw = o.border ?? 1;
      if (o.callout) {
        const { svg, mk } = pageSvg(v, o);
        svg.classList.add("cm");
        const [tip, knee, end] = calloutLine(o, o.callout);
        const pts = `${tip[0]},${tip[1]} ${knee[0]},${knee[1]} ${end[0]},${end[1]}`;
        const stroke = { stroke: o.color, "stroke-width": Math.max(1, bw), fill: "none", "stroke-linejoin": "miter" };
        mk("polyline", { points: pts, ...stroke });
        const a = Math.atan2(knee[1] - tip[1], knee[0] - tip[0]), len = 10 * Math.max(1, bw), sp = Math.PI / 6;
        mk("polyline", { points: `${tip[0] + len * Math.cos(a - sp)},${tip[1] + len * Math.sin(a - sp)} ${tip[0]},${tip[1]} ${tip[0] + len * Math.cos(a + sp)},${tip[1] + len * Math.sin(a + sp)}`, ...stroke });
        mk("polyline", { points: pts, stroke: "transparent", "stroke-width": 10, fill: "none" });
      }
      const el = add(h("div", { class: "obj obj-tbox cm" + (o.text ? "" : " empty"), style: {
        left: px(o.x), top: px(o.y), width: px(o.w), height: px(o.h), borderWidth: px(bw), borderColor: o.color, color: o.color,
        background: o.fill || "transparent", fontSize: px(o.size || 12), padding: px(bw / 2), fontFamily: cssFamily(fontKey("sans", false)),
      } }, h("div", { class: "tb-text" }, o.text || "")));
      if (!o.text) el.dataset.placeholder = t("Type here");
      break;
    }
    case "field": {
      const el = add(h("div", { class: `obj obj-field f-${o.kind}`, title: fieldTitle(o), style: { left: px(o.x), top: px(o.y), width: px(o.w), height: px(o.h) } }));
      if (o.kind === "check" || o.kind === "radio") break;
      el.append(h("span", { class: "f-name" }, o.name));
      if (o.kind === "choice") el.append(h("span", { class: "f-arrow" }, "▾"));
      if (o.kind === "date") el.append(h("span", { class: "f-arrow" }, (o.dateFmt || "dd/mm/yyyy").toUpperCase()));
      break;
    }
    case "cloud": {
      const { mk } = pageSvg(v, o);
      const segs = cloudSegments(o.x, o.y, o.w, o.h);
      const d = `M${segs[0][0]} ${segs[0][1]} ` + segs.map((g) => `C${g[2]} ${g[3]} ${g[4]} ${g[5]} ${g[6]} ${g[7]}`).join(" ") + " Z";
      const n = mk("path", { d, stroke: o.stroke || "none", "stroke-width": o.lineWidth, fill: o.fill || "none", "stroke-linejoin": "round" });
      if (o.fill) n.style.pointerEvents = "visiblePainted";
      mk("path", { d, stroke: "transparent", "stroke-width": Math.max(10, o.lineWidth + 8), fill: "none" });
      break;
    }
    case "line":
    case "ink": {
      const svg = document.createElementNS(SVGNS, "svg");
      svg.setAttribute("class", "obj obj-vec");
      svg.setAttribute("viewBox", `0 0 ${v.page.w} ${v.page.h}`);
      svg.setAttribute("width", v.page.w);
      svg.setAttribute("height", v.page.h);
      svg.style.cssText = "left:0;top:0;overflow:visible;pointer-events:none";
      const mk = (tag, attrs) => { const n = document.createElementNS(SVGNS, tag); for (const [k, val] of Object.entries(attrs)) n.setAttribute(k, val); n.style.pointerEvents = "visibleStroke"; n.style.cursor = "move"; n.dataset.id = o.id; svg.append(n); return n; };
      const stroke = { stroke: o.stroke, "stroke-width": o.lineWidth, "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" };
      if (o.type === "ink") {
        for (const p of o.paths) mk("path", { d: smoothPath(p), ...stroke, opacity: o.opacity ?? 1 });
        // a wider invisible stroke makes thin lines easy to grab
        for (const p of o.paths) mk("path", { d: smoothPath(p), stroke: "transparent", "stroke-width": Math.max(8, o.lineWidth + 6), fill: "none" });
      } else {
        const { x1, y1, x2, y2 } = o;
        if (o.arrow) {
          const ang = Math.atan2(y2 - y1, x2 - x1), len = Math.max(8, o.lineWidth * 4), sp = 0.45;
          const ex = x2 - len * 0.8 * Math.cos(ang), ey = y2 - len * 0.8 * Math.sin(ang);
          mk("line", { x1, y1, x2: ex, y2: ey, ...stroke });
          const n = mk("path", { d: `M${x2} ${y2} L${x2 - len * Math.cos(ang - sp)} ${y2 - len * Math.sin(ang - sp)} L${x2 - len * Math.cos(ang + sp)} ${y2 - len * Math.sin(ang + sp)} Z`, fill: o.stroke, stroke: "none" });
          n.style.pointerEvents = "visiblePainted";
        } else {
          mk("line", { x1, y1, x2, y2, ...stroke });
        }
        mk("line", { x1, y1, x2, y2, stroke: "transparent", "stroke-width": Math.max(10, o.lineWidth + 8) });
      }
      svg.dataset.id = o.id;
      v.objs.append(svg);
      break;
    }
    case "note": {
      const el = add(h("div", { class: "obj obj-note cm", title: o.text || t("Comment"), style: { left: px(o.x), top: px(o.y) } }));
      el.append(icon("note", 14));
      break;
    }
    default:
      break;
  }
}

export const FIELD_NAMES = () => ({ text: t("Text field"), check: t("Check box"), radio: t("Radio button"), choice: t("Dropdown list"), date: t("Date field"), sign: t("Signature field") });
const fieldTitle = (o) => `${FIELD_NAMES()[o.kind] || t("Form field")}: ${o.kind === "radio" ? `${o.group} = ${o.choice}` : o.name}`;

// An SVG as big as the page, for line-like objects; mk() adds a part that can be grabbed by its line.
function pageSvg(v, o) {
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("class", "obj obj-vec");
  svg.setAttribute("viewBox", `0 0 ${v.page.w} ${v.page.h}`);
  svg.setAttribute("width", v.page.w);
  svg.setAttribute("height", v.page.h);
  svg.style.cssText = "left:0;top:0;overflow:visible;pointer-events:none";
  svg.dataset.id = o.id;
  v.objs.append(svg);
  const mk = (tag, attrs) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, val] of Object.entries(attrs)) n.setAttribute(k, val);
    n.style.pointerEvents = "visibleStroke";
    n.style.cursor = "move";
    n.dataset.id = o.id;
    svg.append(n);
    return n;
  };
  return { svg, mk };
}

// The ^ of an insertion, drawn like the PDF's own caret.
function caretMark(x, top, bottom, color, title) {
  const [x0, y0, x1, y1] = caretBox(x, top, bottom);
  const w = x1 - x0, ht = y1 - y0;
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("class", "obj obj-caret cm");
  svg.setAttribute("viewBox", `0 0 ${w} ${ht}`);
  svg.setAttribute("width", w);
  svg.setAttribute("height", ht);
  svg.style.cssText = `left:${x0}px;top:${y0}px;overflow:visible`;
  const p = document.createElementNS(SVGNS, "path");
  p.setAttribute("d", `M0 ${ht} C${w * 0.4} ${ht} ${w / 2} ${ht * 0.5} ${w / 2} 0 C${w / 2} ${ht * 0.5} ${w * 0.6} ${ht} ${w} ${ht} Z`);
  p.setAttribute("fill", color || "#1d4ed8");
  svg.append(p);
  if (title) { const tt = document.createElementNS(SVGNS, "title"); tt.textContent = title; svg.append(tt); }
  return svg;
}

function smoothPath(p) {
  if (p.length < 4) return "";
  let d = `M${p[0]} ${p[1]}`;
  if (p.length === 4) return d + ` L${p[2]} ${p[3]}`;
  for (let i = 2; i < p.length - 2; i += 2) {
    const mx = (p[i] + p[i + 2]) / 2, my = (p[i + 1] + p[i + 3]) / 2;
    d += ` Q${p[i]} ${p[i + 1]} ${mx} ${my}`;
  }
  return d + ` L${p[p.length - 2]} ${p[p.length - 1]}`;
}

/* ---------- page numbers, watermark, crop and search previews ---------- */

// While the Crop panel is open: the margins that will be cut ([top, right, bottom, left], points) on these pages.
let cropPreview = null; // { keys: Set | null (all pages), m }
export function setCropPreview(p) { cropPreview = p; redrawAll(); }

function drawExtras(v) {
  v.extras.replaceChildren();
  if (cropPreview && (!cropPreview.keys || cropPreview.keys.has(v.key))) {
    const [t0, r0, b0, l0] = cropPreview.m, W = v.page.w, H = v.page.h;
    const mask = (left, top, width, height) => v.extras.append(h("div", { class: "crop-mask", style: { left: px(left), top: px(top), width: px(Math.max(0, width)), height: px(Math.max(0, height)) } }));
    mask(0, 0, W, t0); mask(0, H - b0, W, b0); mask(0, t0, l0, H - t0 - b0); mask(W - r0, t0, r0, H - t0 - b0);
    v.extras.append(h("div", { class: "crop-frame", style: { left: px(l0), top: px(t0), width: px(Math.max(0, W - l0 - r0)), height: px(Math.max(0, H - t0 - b0)) } }));
  }
  const idx = state.pages.indexOf(v.page);
  const pn = state.settings.pageNumbers;
  const texts = pn ? textsForPage(pn, idx, state.pages.length, { date: dateText(pn.dateFmt || "short"), file: baseName(state.fileName || "") }) : null;
  if (texts) {
    const size = pn.size || 10, m = pn.margin ?? 28;
    ensureFont("sans");
    for (const [slot, label] of Object.entries(texts)) {
      const tw = measure("sans", size, label);
      const [vert, hor] = slot.split("-");
      const x = hor === "left" ? m : hor === "right" ? v.page.w - m - tw : (v.page.w - tw) / 2;
      const base = vert === "top" ? m + size * 0.8 : v.page.h - m;
      const top = base - baselineRatio("sans") * size;
      v.extras.append(h("div", { class: "preview-pn", "data-slot": slot, style: { left: px(x), top: px(top), fontSize: px(size), fontFamily: cssFamily("sans"), color: pn.color || "#000" } }, label));
    }
  }
  const wm = state.settings.watermark;
  if (wm && wm.text) {
    ensureFont("sans-bold");
    const size = wm.size || 60;
    const ang = ((wm.angle ?? 45) * Math.PI) / 180;
    const lines = wm.text.split("\n").filter(Boolean);
    const cx = v.page.w / 2, cy = v.page.h / 2, lh = 1.2 * size;
    lines.forEach((line, k) => {
      const tw = measure("sans-bold", size, line);
      const off = (k - (lines.length - 1) / 2) * lh;
      const lx = cx + off * Math.sin(ang), ly = cy + off * Math.cos(ang);
      const bx = lx - (tw / 2) * Math.cos(ang) - size * 0.35 * Math.sin(ang);
      const by = ly + (tw / 2) * Math.sin(ang) + size * 0.35 * Math.cos(ang);
      // the element's top-left sits `baseline` above the baseline, along the rotated "up" direction
      const b = baselineRatio("sans-bold") * size;
      const left = bx - b * Math.sin(ang), top = by - b * Math.cos(ang);
      v.extras.append(h("div", { class: "preview-wm", style: {
        left: px(left), top: px(top), fontSize: px(size), fontFamily: cssFamily("sans-bold"), color: wm.color || "#cc1a1a",
        opacity: wm.opacity ?? 0.25, transform: `rotate(${-(wm.angle ?? 45)}deg)`,
      } }, line));
    });
  }
  search.hits.forEach((hit, i) => {
    if (hit.key !== v.key) return;
    for (const q of hit.quads) {
      const b = quadBox(q);
      v.extras.append(h("div", { class: "search-hit" + (i === search.current ? " current" : ""), style: { left: px(b[0]), top: px(b[1]), width: px(b[2] - b[0]), height: px(b[3] - b[1]) } }));
    }
  });
  for (const paint of painters) { try { paint({ key: v.key, page: v.page }, (el) => v.extras.append(el)); } catch (err) { console.error(err); } }
}

/* ---------- selection box ---------- */

function objectBox(v, o) {
  switch (o.type) {
    case "text":
    case "edittext": {
      const el = v.objs.querySelector(`.obj-text[data-id="${o.id}"]`);
      const w = el ? el.offsetWidth : 40, ht = el ? el.offsetHeight : o.size * 1.2;
      return rotatedBox(o.x, o.y, w, ht, o.angle);
    }
    case "image":
      return rotatedBox(o.x, o.y, o.w, o.h, o.angle);
    case "rect": case "ellipse": case "whiteout": case "textbox": case "cloud": case "field": case "link":
      return [o.x, o.y, o.x + o.w, o.y + o.h];
    case "polygon": {
      const xs = o.points.filter((n, i) => i % 2 === 0), ys = o.points.filter((n, i) => i % 2 === 1);
      const pad = o.lineWidth / 2 + 2;
      return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
    }
    case "caret": {
      const b = caretBox(o.x, o.top, o.bottom);
      return [b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1];
    }
    case "redact":
      if (o.quads) return union(o.quads.map(quadBox));
      return [o.x, o.y, o.x + o.w, o.y + o.h];
    case "highlight":
      return union(o.quads.map(quadBox));
    case "line": {
      const pad = o.lineWidth / 2 + 2;
      return [Math.min(o.x1, o.x2) - pad, Math.min(o.y1, o.y2) - pad, Math.max(o.x1, o.x2) + pad, Math.max(o.y1, o.y2) + pad];
    }
    case "ink": {
      const xs = [], ys = [];
      o.paths.forEach((p) => p.forEach((n, i) => (i % 2 ? ys : xs).push(n)));
      const pad = o.lineWidth / 2 + 2;
      return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
    }
    case "note":
      return [o.x, o.y, o.x + 20, o.y + 20];
    default:
      return [0, 0, 0, 0];
  }
}

function rotatedBox(x, y, w, ht, angle) {
  if (!angle) return [x, y, x + w, y + ht];
  const a = (angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  // corners of the box rotated about its top-left (visual counter-clockwise rotation, y down)
  const pts = [[0, 0], [w, 0], [0, ht], [w, ht]].map(([u, t]) => [x + u * c + t * s, y - u * s + t * c]);
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

function union(boxes) {
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
}

function drawSelection(v) {
  v.sel.replaceChildren();
  const s = state.selection;
  if (!s || s.key !== v.key) return;
  const o = findObject(v.key, s.id);
  if (!o) return;
  const b = objectBox(v, o);
  const box = h("div", { class: "selbox", style: { left: px(b[0]), top: px(b[1]), width: px(b[2] - b[0]), height: px(b[3] - b[1]) } });
  const resizable = ["image", "rect", "ellipse", "whiteout", "textbox", "cloud", "field", "link"].includes(o.type) || (o.type === "redact" && !o.quads);
  if (resizable && !o.angle) for (const c of ["nw", "ne", "sw", "se"]) box.append(h("div", { class: "hd " + c, "data-handle": c }));
  v.sel.append(box);
  if (o.type === "textbox" && o.callout) {
    v.sel.append(h("div", { class: "selbox", style: { left: px(o.callout.x), top: px(o.callout.y), width: "0", height: "0", outline: "none" } }, h("div", { class: "hd tip", "data-handle": "tip", title: t("Drag to point somewhere else") })));
  }
  if (o.type === "line") {
    for (const [n, x, y] of [["p1", o.x1, o.y1], ["p2", o.x2, o.y2]]) {
      v.sel.append(h("div", { class: "selbox", style: { left: px(x), top: px(y), width: "0", height: "0", outline: "none" } }, h("div", { class: "hd " + n, "data-handle": n })));
    }
  }
}

export function select(key, id) {
  state.selection = id ? { key, id } : null;
  emit("selection");
}

/* ======================================================================
   Pointer input
   ====================================================================== */

function toPage(v, e) {
  const r = v.layer.getBoundingClientRect();
  return [(e.clientX - r.left) / state.zoom, (e.clientY - r.top) / state.zoom];
}

function viewFromEvent(e) {
  const el = e.target.closest?.(".page");
  return el ? views.get(el.dataset.key) : null;
}

const OBJECT_TOOLS = new Set(["select", "text", "edittext", "sign", "image"]);

// The Hand tool: drag anywhere in the viewer to move the pages, like holding a sheet of paper.
// Links and form fields still work under it.
function onHandDown(e) {
  if (state.tool !== "hand" || e.button !== 0 || state.placing) return;
  if (e.target.closest?.(".field, .pg-link, .popover")) return;
  e.preventDefault();
  e.stopPropagation();
  const app = document.getElementById("app");
  const sx = e.clientX, sy = e.clientY, l = viewerEl.scrollLeft, tp = viewerEl.scrollTop;
  app.dataset.panning = "1";
  const move = (ev) => { viewerEl.scrollLeft = l - (ev.clientX - sx); viewerEl.scrollTop = tp - (ev.clientY - sy); };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    delete app.dataset.panning;
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  const v = viewFromEvent(e);
  if (!v) return;
  // a click on the page takes the keyboard away from a box outside it (such as the bookmark search), so shortcuts
  // work again; the tools below prevent the browser's own focus change
  const ae = document.activeElement;
  if (ae && ae !== viewerEl && !viewerEl.contains(ae) && ae.matches?.("input, textarea, select, [contenteditable]")) viewerEl.focus({ preventScroll: true });
  if (e.target.closest(".field")) return; // form fields handle themselves
  if (e.target.closest(".pg-link") && (state.tool === "select" || state.tool === "hand") && !state.placing) return; // links handle themselves
  if (editing && e.target === editing.textarea) return;
  closePopover();
  const pt = toPage(v, e);

  if (state.placing) {
    e.preventDefault();
    return placeImage(v, pt);
  }
  const handle = e.target.dataset?.handle;
  if (handle && state.selection?.key === v.key) {
    e.preventDefault();
    finishEdit(); // a text box being typed in: its words are kept, then the handle moves
    return dragHandle(v, e, handle);
  }
  const hitId = e.target.closest("[data-id]")?.dataset.id;
  const hitObj = hitId ? findObject(v.key, hitId) : null;
  // The Comment tool picks up comments it lands on; Insert text opens the insertion it lands on.
  const commentHit = hitObj && ((state.tool === "note" && ["note", "textbox", "caret"].includes(hitObj.type)) || (state.tool === "highlight" && hitObj.type === "caret") || (state.tool === "fields" && hitObj.type === "field") || (state.tool === "link" && hitObj.type === "link"));
  if (hitId && (OBJECT_TOOLS.has(state.tool) || commentHit)) {
    e.preventDefault();
    const o = hitObj;
    if (editing && editing.id === hitId) return;
    finishEdit();
    // A second click on the same text within a moment opens it for typing: the page redraws between
    // the two clicks, so the browser's own double-click never arrives.
    const now = Date.now();
    const again = lastHit && lastHit.id === hitId && now - lastHit.at < 450;
    lastHit = { id: hitId, at: now };
    if (again && o && (o.type === "text" || o.type === "edittext")) {
      select(v.key, hitId);
      return startEdit(v, o);
    }
    if (o && state.tool === "text" && (o.type === "text" || o.type === "edittext")) {
      select(v.key, hitId);
      return startEdit(v, o);
    }
    if (o && (o.type === "note" || o.type === "caret")) {
      select(v.key, hitId);
      return dragMove(v, e, o, () => openNote(v, o));
    }
    if (o && o.type === "textbox") {
      const was = state.selection?.key === v.key && state.selection.id === hitId;
      select(v.key, hitId);
      return dragMove(v, e, o, () => { if (was) editTextbox(v, o); });
    }
    select(v.key, hitId);
    return dragMove(v, e, o);
  }
  finishEdit();
  if (state.selection) select(null);

  switch (state.tool) {
    case "select": e.preventDefault(); return textSelect(v, e, pt, "select");
    case "highlight": e.preventDefault(); return state.style.highlight.kind === "insert" ? addCaret(v, pt) : textSelect(v, e, pt, "highlight");
    case "text": e.preventDefault(); return addText(v, pt);
    case "edittext": e.preventDefault(); return editLine(v, pt);
    case "draw": e.preventDefault(); return drawInk(v, e, pt);
    case "shapes": e.preventDefault(); return state.style.shape.kind === "polygon" ? polygonClick(v, pt) : drawShape(v, e, pt, state.style.shape.kind);
    case "link": e.preventDefault(); return drawShape(v, e, pt, "link");
    case "snapshot": e.preventDefault(); return drawShape(v, e, pt, "snapshot");
    case "whiteout": e.preventDefault(); return drawShape(v, e, pt, "whiteout");
    case "redact": e.preventDefault(); return drawShape(v, e, pt, "redact");
    case "note": {
      e.preventDefault();
      const kind = state.style.note.kind;
      if (kind === "textbox") return drawTextbox(v, e, pt);
      if (kind === "callout") return addCallout(v, pt);
      return addNote(v, pt);
    }
    case "fill": e.preventDefault(); emit("fill-click", { key: v.key, pt }); return;
    case "fields": e.preventDefault(); return drawField(v, e, pt);
    case "sign": emit("need-signature"); return;
    case "image": emit("need-image"); return;
    default: return;
  }
}

let lastHit = null; // the object the last click landed on, and when

function onDoubleClick(e) {
  if (poly) { finishPolygon(); return; }
  const v = viewFromEvent(e);
  const id = e.target.closest("[data-id]")?.dataset.id;
  if (!v || !id) return;
  const o = findObject(v.key, id);
  if (o && (o.type === "text" || o.type === "edittext")) startEdit(v, o);
  if (o && o.type === "textbox") editTextbox(v, o);
  if (o && (o.type === "note" || o.type === "caret" || o.type === "highlight")) openNote(v, o);
}

// Runs a pointer drag; `move(pt)` on every move, `up(pt, moved)` at the end.
// A cancelled pointer (the browser took over the gesture) ends the drag at the last known point.
function track(v, e, move, up) {
  const target = e.target;
  const pid = e.pointerId;
  try { target.setPointerCapture?.(pid); } catch { /* not capturable */ }
  let moved = false;
  const start = [e.clientX, e.clientY];
  let last = toPage(v, e);
  const onMove = (ev) => {
    if (ev.pointerId !== pid) return;
    if (!moved && Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) < 3) return;
    moved = true;
    last = toPage(v, ev);
    move(last, ev);
  };
  const onUp = (ev) => {
    if (ev.pointerId !== pid) return;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    up(ev.type === "pointercancel" ? last : toPage(v, ev), moved, ev);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

/* ---------- moving and resizing ---------- */

export function moveObject(o, dx, dy) {
  switch (o.type) {
    case "line": o.x1 += dx; o.y1 += dy; o.x2 += dx; o.y2 += dy; break;
    case "ink": o.paths = o.paths.map((p) => p.map((n, i) => n + (i % 2 ? dy : dx))); break;
    case "polygon": o.points = o.points.map((n, i) => n + (i % 2 ? dy : dx)); break;
    case "highlight": o.quads = o.quads.map((q) => q.map((n, i) => n + (i % 2 ? dy : dx))); break;
    case "redact":
      if (o.quads) o.quads = o.quads.map((q) => q.map((n, i) => n + (i % 2 ? dy : dx)));
      else { o.x += dx; o.y += dy; }
      break;
    case "edittext": o.x += dx; o.y += dy; break; // the cover stays where the old text was
    case "caret": o.x += dx; o.top += dy; o.bottom += dy; break;
    // a callout's box moves, the spot it points at stays (as in other PDF apps)
    default: o.x += dx; o.y += dy;
  }
}

function dragMove(v, e, o, onClick) {
  if (!o) return;
  const before = clone(state.objects[v.key]);
  const start = toPage(v, e);
  let last = start;
  const live = findObject(v.key, o.id);
  track(v, e, (pt) => {
    moveObject(live, pt[0] - last[0], pt[1] - last[1]);
    last = pt;
    drawOverlay(v);
  }, (pt, moved) => {
    if (moved) editObjects(v.key, t("Move"), () => {}, before);
    else onClick?.();
  });
}

function dragHandle(v, e, handle) {
  const o = findObject(v.key, state.selection.id);
  if (!o) return;
  const before = clone(state.objects[v.key]);
  const orig = clone(o);
  const ratio = o.w && o.h ? o.w / o.h : 1;
  track(v, e, (pt, ev) => {
    if (o.type === "line") {
      if (handle === "p1") { o.x1 = pt[0]; o.y1 = pt[1]; } else { o.x2 = pt[0]; o.y2 = pt[1]; }
      return drawOverlay(v);
    }
    if (handle === "tip") {
      o.callout = { x: clamp(pt[0], 0, v.page.w), y: clamp(pt[1], 0, v.page.h) };
      return drawOverlay(v);
    }
    let x0 = orig.x, y0 = orig.y, x1 = orig.x + orig.w, y1 = orig.y + orig.h;
    if (handle.includes("w")) x0 = Math.min(pt[0], x1 - 4);
    if (handle.includes("e")) x1 = Math.max(pt[0], x0 + 4);
    if (handle.includes("n")) y0 = Math.min(pt[1], y1 - 4);
    if (handle.includes("s")) y1 = Math.max(pt[1], y0 + 4);
    if (o.type === "image" && !ev.shiftKey) {
      // keep proportions; the corner opposite the handle stays put
      const w = x1 - x0, ht = w / ratio;
      if (handle.includes("n")) y0 = y1 - ht; else y1 = y0 + ht;
    }
    o.x = x0; o.y = y0; o.w = x1 - x0; o.h = y1 - y0;
    drawOverlay(v);
  }, (pt, moved) => { if (moved) editObjects(v.key, handle === "tip" ? t("Move the arrow") : t("Resize"), () => {}, before); });
}

/* ---------- text ---------- */

function newId() { return uid(); }

function addText(v, pt) {
  const s = state.style.text;
  const o = { id: newId(), type: "text", x: pt[0], y: pt[1] - s.size * 0.6, size: s.size, family: s.family, bold: s.bold, color: s.color, text: "" };
  const before = clone(state.objects[v.key] || []);
  state.objects[v.key] = [...(state.objects[v.key] || []), o];
  state.selection = { key: v.key, id: o.id };
  drawOverlay(v);
  startEdit(v, o, before, true);
}

export function startEdit(v, o, before = null, isNew = false) {
  if (typeof v === "string") v = views.get(v);
  finishEdit();
  drawOverlay(v);
  const el = v.objs.querySelector(`.obj-text[data-id="${o.id}"]`);
  if (!el) return;
  const css = textCss(o);
  const key = css.key;
  const ta = h("textarea", { class: "obj obj-text", spellcheck: "true", wrap: "off", "aria-label": t("Text"), placeholder: t("Type here"), style: {
    left: px(o.x), top: px(o.y), fontSize: px(o.size), fontFamily: css.fontFamily, fontStyle: css.fontStyle, color: o.color, transform: rotateCss(o), lineHeight: "1.2",
  } });
  ta.value = o.text;
  el.style.visibility = "hidden";
  v.objs.querySelector(`.obj-own[data-id="${o.id}"]`)?.remove(); // typing shows the open font; the picture comes back after
  v.objs.append(ta);
  editing = { key: v.key, id: o.id, textarea: ta, mirror: el, before: before || clone(state.objects[v.key]), isNew };
  const fit = () => {
    el.textContent = ta.value + (ta.value.endsWith("\n") || !ta.value ? "​" : "");
    ta.style.width = px(Math.max(el.offsetWidth + o.size * 0.6, o.size));
    ta.style.height = px(el.offsetHeight);
  };
  ta.addEventListener("input", () => { o.text = ta.value; fit(); drawSelection(v); });
  ta.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" || (ev.key === "Enter" && mod(ev))) { ev.preventDefault(); finishEdit(); }
    ev.stopPropagation();
  });
  ta.addEventListener("blur", () => setTimeout(() => { if (editing && editing.textarea === ta && document.activeElement !== ta) finishEdit(); }, 120));
  ensureFont(key).then(fit, fit);
  fit();
  setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 0);
  emit("editing", true);
}

export function finishEdit() {
  if (!editing) return;
  const { key, id, textarea, before, isNew } = editing;
  const editing0 = { text: editing.startText };
  editing = null;
  textarea.remove();
  const list = state.objects[key] || [];
  const o = list.find((x) => x.id === id);
  if (o) {
    o.text = o.text.replace(/\s+$/, "");
    const box = o.type === "textbox";
    if (box && !isNew && o.text !== editing0.text) o.modified = Date.now();
    if (!o.text && (o.type === "text" || box)) {
      state.objects[key] = list.filter((x) => x.id !== id);
      if (!isNew) editObjects(key, box ? t("Delete text box") : t("Delete text"), () => {}, before);
      state.selection = null;
    } else if (box) {
      editObjects(key, isNew ? (o.callout ? t("Add callout") : t("Add text box")) : t("Edit text box"), () => {}, before);
    } else {
      editObjects(key, isNew ? t("Add text") : t("Edit text"), () => {}, before);
    }
  }
  emit("objects", key);
  emit("selection");
  emit("editing", false);
}

export const isEditing = () => Boolean(editing);

async function checkEditable() {
  const p = state.pages[state.currentPage];
  const v = p && views.get(p.key);
  if (!v) return;
  try { if (!(await pageLines(v)).length && state.tool === "edittext") offerOcr(); } catch { /* the click will tell */ }
}

/* ---------- the document's own font, for edited lines ---------- */
// An edited line is saved with the document's own font when that font is in the file and has every letter
// typed. While typing you see the closest open font; afterwards the line shows as a picture of the real
// letters, drawn by the PDF engine, so the screen shows what the saved file will.

const ownPics = new Map(); // object id -> { sig, pic: { url, width, height, top } | null, missing }
const toldMissing = new Map(); // object id -> the words we said the document's font cannot write

function ownPicture(v, o, el, key) {
  const sig = JSON.stringify([o.own.src, o.own.fid, o.text, o.size, o.color]);
  const show = (entry) => {
    const live = v.objs.querySelector(`.obj-text[data-id="${o.id}"]`);
    if (!live || !entry?.pic || (editing && editing.id === o.id)) return;
    const base = o.y + baselineRatio(key) * o.size;
    live.classList.add("own-font");
    v.objs.querySelector(`.obj-own[data-id="${o.id}"]`)?.remove();
    const img = h("img", { class: "obj obj-own", alt: "", draggable: "false", src: entry.pic.url, style: {
      left: px(o.x), top: px(base - entry.pic.top), width: px(entry.pic.width), height: px(entry.pic.height),
    } });
    img.dataset.id = o.id;
    live.after(img);
  };
  const have = ownPics.get(o.id);
  if (have && have.sig === sig) return show(have);
  call("ownText", [o.own.src, o.own.fid, o.own.name, o.text, o.size, hexToRgb(o.color), 4]).then((r) => {
    const old = ownPics.get(o.id);
    if (old?.pic) URL.revokeObjectURL(old.pic.url);
    const entry = { sig, pic: null, missing: "" };
    if (r && r.png) entry.pic = { url: URL.createObjectURL(new Blob([r.png], { type: "image/png" })), width: r.width, height: r.height, top: r.top };
    else if (r && r.missing) entry.missing = r.missing;
    ownPics.set(o.id, entry);
    show(entry);
    if (entry.missing && toldMissing.get(o.id) !== o.text) {
      toldMissing.set(o.id, o.text);
      toast(t("The document's own font lacks these letters: {letters}. This line uses the closest font that has them: {font}.", { letters: [...entry.missing].join(" "), font: FAMILIES.find((f) => f.id === o.family)?.label || o.family }), "info", 7000);
    }
  }, () => {});
}

// "ABCDEF+TimesNewRomanPS-BoldMT" -> "Times New Roman PS"
export function ownFontName(name) {
  return String(name || "").replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0].replace(/(MT|PS|PSMT|Std|LT)$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").trim() || "?";
}

/* ---------- edit existing text (one line at a time) ---------- */

async function pageLines(v) {
  if (!v.lines) v.lines = await call("lines", [v.page.src, v.page.index]);
  return v.lines;
}

function lineAt(lines, pt) {
  return lines.find((l) => pt[0] >= l.bbox[0] - 2 && pt[0] <= l.bbox[2] + 2 && pt[1] >= l.bbox[1] - 1 && pt[1] <= l.bbox[3] + 1);
}

let hoverEl = null;
function clearHover() { hoverEl?.remove(); hoverEl = null; }

const onHover = throttle(async (e) => {
  if (state.tool !== "edittext" || editing) return clearHover();
  const v = viewFromEvent(e);
  if (!v) return clearHover();
  const pt = toPage(v, e);
  const l = lineAt(await pageLines(v), pt);
  clearHover();
  if (!l || l.wmode || Math.abs(l.dir[1]) > 0.01) return;
  hoverEl = h("div", { class: "line-hover", style: { left: px(l.bbox[0] - 1), top: px(l.bbox[1] - 1), width: px(l.bbox[2] - l.bbox[0] + 2), height: px(l.bbox[3] - l.bbox[1] + 2) } });
  v.extras.append(hoverEl);
}, 60);

const toHex = (c) => "#" + (c || [0, 0, 0]).slice(0, 3).map((x) => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, "0")).join("");

// A page without any text is a picture: a scan or a photo of paper.
function offerOcr() {
  toast(t("This page is a picture (a scan or photo), so its words are pixels, not text. Read the text first, then click a line."), "info", 9000,
    { label: t("Read the text (OCR)"), run: () => emit("open-ocr") });
}

// The colours of the paper and of the ink around a line, read from the rendered page.
function sampleColors(v, b) {
  const s = v.scale;
  if (!s || !v.canvas.width || !v.canvas.dataset.rendered) return null;
  const x0 = Math.max(0, Math.floor((b[0] - 2) * s)), y0 = Math.max(0, Math.floor((b[1] - 2) * s));
  const x1 = Math.min(v.canvas.width, Math.ceil((b[2] + 2) * s)), y1 = Math.min(v.canvas.height, Math.ceil((b[3] + 2) * s));
  if (x1 - x0 < 3 || y1 - y0 < 3) return null;
  let data;
  try {
    // read a copy of the spot, so the page canvas itself is never read back (slow, and the browser warns)
    const spot = document.createElement("canvas");
    spot.width = x1 - x0; spot.height = y1 - y0;
    const sc = spot.getContext("2d", { willReadFrequently: true });
    sc.drawImage(v.canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    data = sc.getImageData(0, 0, x1 - x0, y1 - y0).data;
  } catch { return null; }
  const step = Math.max(1, Math.floor(data.length / 4 / 40000)) * 4;
  const px = [];
  const night = nightPages();
  for (let i = 0; i < data.length; i += step) {
    let r = data[i], g = data[i + 1], bl = data[i + 2];
    if (night) {
      // undo the dark-page colours, to get the paper and ink as they are in the file
      const y2 = 0.299 * r + 0.587 * g + 0.114 * bl, d = ((225 - y2) * 255) / 193 - y2;
      r = Math.max(0, Math.min(255, r + d)); g = Math.max(0, Math.min(255, g + d)); bl = Math.max(0, Math.min(255, bl + d));
    }
    px.push([r, g, bl, 0.299 * r + 0.587 * g + 0.114 * bl]);
  }
  px.sort((a, c) => a[3] - c[3]);
  const avg = (from, to) => {
    const a = Math.floor(from * px.length), z = Math.max(a + 1, Math.floor(to * px.length));
    const sum = [0, 0, 0];
    for (let i = a; i < z; i++) for (let k = 0; k < 3; k++) sum[k] += px[i][k];
    return "#" + sum.map((x) => Math.round(x / (z - a)).toString(16).padStart(2, "0")).join("");
  };
  // most pixels around a line are paper: the middle-bright ones give its typical colour; the darkest are ink
  return { paper: avg(0.45, 0.85), ink: avg(0, 0.08) };
}

async function editLine(v, pt) {
  const lines = await pageLines(v);
  if (!lines.length) return offerOcr();
  const l = lineAt(lines, pt);
  if (!l) return toast(t("Click on a line of text to change it."));
  if (l.wmode || Math.abs(l.dir[1]) > 0.01) return toast(t("Only straight, horizontal lines can be edited."));
  // On a scan or photo the visible words are pixels: cover them in the paper's colour and write in the ink's colour.
  const scan = Boolean(l.invisible);
  // the open font closest to the document's (the same letter widths), with its bold and italic
  const m = scan ? { family: "sans", ...styleOf(l.font.name, l.font) } : matchFont({ ...l.font, text: l.text, width: l.gw, size: l.size });
  const { family, bold, italic } = m;
  const key = fontKey(family, bold, italic);
  await ensureFont(key).catch(() => {});
  // OCR sizes words by their box (capital top to descender bottom), about 0.86 of the real font size
  const size = Math.round((scan ? Math.min(l.size / 0.86, (l.bbox[3] - l.bbox[1]) * 1.15) : l.size) * 10) / 10;
  const colors = sampleColors(v, l.bbox);
  const pad = scan ? (l.bbox[3] - l.bbox[1]) * 0.08 : 0;
  const o = {
    id: newId(), type: "edittext", family, bold, italic, size, color: scan && colors ? colors.ink : toHex(l.color),
    // the document's own font, written again when it has every letter (engine.js ownPlan)
    own: !scan && l.font.own && l.font.fid >= 0 ? { src: v.page.src, fid: l.font.fid, name: l.font.name } : null,
    x: l.origin[0], y: l.origin[1] - baselineRatio(key) * size,
    text: l.text.replace(/\s+$/, ""),
    cover: { x: l.bbox[0] - 0.5 - pad, y: l.bbox[1] - pad, w: l.bbox[2] - l.bbox[0] + 1 + 2 * pad, h: l.bbox[3] - l.bbox[1] + 2 * pad, fill: colors?.paper || "#ffffff" },
    scan,
  };
  const before = clone(state.objects[v.key] || []);
  state.objects[v.key] = [...(state.objects[v.key] || []), o];
  state.selection = { key: v.key, id: o.id };
  clearHover();
  drawOverlay(v);
  startEdit(v, o, before, true);
}

/* ---------- text selection: copy, highlight, redact ---------- */

function textSelect(v, e, start, mode) {
  let quads = [], text = "";
  const tmp = h("div", { class: "pg-temp" });
  v.extras.append(tmp);
  const show = () => {
    tmp.replaceChildren(...quads.map((q) => {
      const b = quadBox(q);
      return h("div", { class: "temp-sel", style: { left: px(b[0]), top: px(b[1]), width: px(b[2] - b[0]), height: px(b[3] - b[1]) } });
    }));
  };
  let seq = 0, lastPt = start;
  const query = throttle(async (pt) => {
    const my = ++seq;
    const r = await call("selection", [v.page.src, v.page.index, start, pt]);
    if (my !== seq) return;
    quads = r.quads; text = r.text;
    show();
  }, 50);
  track(v, e, (pt) => { lastPt = pt; query(pt); }, async (pt, moved, ev) => {
    if (!moved) { tmp.remove(); return; }
    const r = await call("selection", [v.page.src, v.page.index, start, pt]);
    quads = r.quads; text = r.text;
    tmp.remove();
    if (mode === "highlight") {
      if (quads.length) return addHighlight(v, quads);
      // No text under the pointer (a picture, a scan, a photo): highlight the dragged box, at least one line high.
      const b = [Math.min(start[0], pt[0]), Math.min(start[1], pt[1]), Math.max(start[0], pt[0]), Math.max(start[1], pt[1])];
      if (b[2] - b[0] <= 4) return;
      if (b[3] - b[1] < 12) { const mid = (b[1] + b[3]) / 2; b[1] = mid - 7; b[3] = mid + 7; }
      addHighlight(v, [[b[0], b[1], b[2], b[1], b[0], b[3], b[2], b[3]]]);
      return;
    }
    if (!quads.length) return;
    show();
    v.extras.append(tmp);
    openSelectionPopover(v, quads, text, ev, tmp);
  });
}

export const MARK_NAMES = () => ({ highlight: t("Highlight"), underline: t("Underline"), strike: t("Strikeout"), squiggly: t("Squiggly"), replace: t("Replace text"), insert: t("Insert text") });

function addHighlight(v, quads, style) {
  const s = state.style.highlight;
  style = style || (s.kind === "insert" ? "highlight" : s.kind);
  const color = style === "highlight" ? s.color : s.colors[style] || s.color;
  const o = { id: newId(), type: "highlight", style: style === "highlight" ? "" : style, quads, color, created: Date.now() };
  editObjects(v.key, MARK_NAMES()[style] || t("Highlight"), (list) => list.push(o));
  // Replace text: type the new words straight away
  if (style === "replace") { select(v.key, o.id); openNote(v, findObject(v.key, o.id), true); }
}

// Insert text: a ^ in the gap between two letters, with the words that go in.
async function addCaret(v, pt) {
  let at = null;
  try { at = await call("caretAt", [v.page.src, v.page.index, pt]); } catch { /* no text here */ }
  const o = { id: newId(), type: "caret", x: at ? at.x : pt[0], top: at ? at.top : pt[1] - 9, bottom: at ? at.bottom : pt[1] + 3, text: "", color: state.style.highlight.colors.insert, created: Date.now() };
  editObjects(v.key, t("Insert text"), (l) => l.push(o));
  select(v.key, o.id);
  openNote(v, findObject(v.key, o.id), true);
}

function openSelectionPopover(v, quads, text, ev, tmp) {
  const act = (fn) => () => { closePopover(); fn(); };
  const pop = h("div", { class: "popover", role: "toolbar" },
    h("button", { onclick: act(async () => { try { await navigator.clipboard.writeText(text); toast(t("Copied")); } catch { toast(t("Copy was blocked by the browser."), "error"); } }) }, icon("copy", 16), t("Copy")),
    h("button", { onclick: act(() => addHighlight(v, quads, "highlight")) }, icon("highlight", 16), t("Highlight")),
    ...["underline", "strike", "squiggly", "replace"].map((k) => h("button", { class: "icon", title: MARK_NAMES()[k], "aria-label": MARK_NAMES()[k], onclick: act(() => addHighlight(v, quads, k)) }, icon(k, 18))),
    h("button", { class: "danger", onclick: act(() => editObjects(v.key, t("Mark for redaction"), (l) => l.push({ id: newId(), type: "redact", quads }))) }, icon("redact", 16), t("Redact")),
  );
  showPopover(pop, ev.clientX, ev.clientY + 14, () => tmp.remove());
}

function showPopover(el, x, y, onClose) {
  closePopover();
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = px(clamp(x - r.width / 2, 8, window.innerWidth - r.width - 8));
  el.style.top = px(clamp(y, 8, window.innerHeight - r.height - 8));
  popover = { el, onClose };
  setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
}

function outside(e) {
  if (popover && !popover.el.contains(e.target)) closePopover();
}

export function closePopover() {
  if (!popover) return;
  document.removeEventListener("pointerdown", outside, true);
  popover.el.remove();
  popover.onClose?.();
  popover = null;
}

/* ---------- drawing ---------- */

function drawInk(v, e, start) {
  const s = state.style.draw;
  const path = [start[0], start[1]];
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${v.page.w} ${v.page.h}`);
  svg.setAttribute("width", v.page.w);
  svg.setAttribute("height", v.page.h);
  svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none";
  const p = document.createElementNS(SVGNS, "path");
  p.setAttribute("fill", "none");
  p.setAttribute("stroke", s.color);
  p.setAttribute("stroke-width", s.width);
  p.setAttribute("stroke-linecap", "round");
  p.setAttribute("stroke-linejoin", "round");
  svg.append(p);
  v.extras.append(svg);
  track(v, e, (pt) => {
    const lx = path[path.length - 2], ly = path[path.length - 1];
    if (Math.hypot(pt[0] - lx, pt[1] - ly) < 1.2 / state.zoom) return;
    path.push(pt[0], pt[1]);
    p.setAttribute("d", smoothPath(path));
  }, (pt, moved) => {
    svg.remove();
    if (path.length === 2) path.push(start[0] + 0.5, start[1] + 0.5);
    editObjects(v.key, t("Draw"), (l) => l.push({ id: newId(), type: "ink", paths: [path.map((n) => Math.round(n * 100) / 100)], stroke: s.color, lineWidth: s.width }));
  });
}

function drawShape(v, e, start, kind) {
  const box = h("div", { class: "drag-box" });
  v.extras.append(box);
  const s = state.style.shape;
  let svg = null, ln = null;
  if (kind === "line" || kind === "arrow") {
    svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("viewBox", `0 0 ${v.page.w} ${v.page.h}`);
    svg.setAttribute("width", v.page.w);
    svg.setAttribute("height", v.page.h);
    svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none";
    ln = document.createElementNS(SVGNS, "line");
    ln.setAttribute("stroke", s.color);
    ln.setAttribute("stroke-width", s.width);
    ln.setAttribute("stroke-linecap", "round");
    svg.append(ln);
    v.extras.append(svg);
    box.remove();
  }
  const rect = (pt) => [Math.min(start[0], pt[0]), Math.min(start[1], pt[1]), Math.abs(pt[0] - start[0]), Math.abs(pt[1] - start[1])];
  track(v, e, (pt, ev) => {
    if (ln) {
      let [x2, y2] = pt;
      if (ev.shiftKey) { // snap to 45 degrees
        const a = Math.round(Math.atan2(y2 - start[1], x2 - start[0]) / (Math.PI / 4)) * (Math.PI / 4), d = Math.hypot(x2 - start[0], y2 - start[1]);
        x2 = start[0] + d * Math.cos(a); y2 = start[1] + d * Math.sin(a);
      }
      ln.setAttribute("x1", start[0]); ln.setAttribute("y1", start[1]); ln.setAttribute("x2", x2); ln.setAttribute("y2", y2);
      ln.dataset.end = `${x2},${y2}`;
      return;
    }
    const [x, y, w, ht] = rect(pt);
    Object.assign(box.style, { left: px(x), top: px(y), width: px(w), height: px(ht) });
  }, (pt, moved) => {
    box.remove();
    svg?.remove();
    if (!moved) {
      if (kind === "redact" || kind === "whiteout") toast(kind === "redact" ? t("Drag over the area you want to remove.") : t("Drag over the area you want to cover."));
      if (kind === "link") toast(t("Drag a box over the words or picture that should be the link."));
      if (kind === "snapshot") toast(t("Drag over the part of the page you want as a picture."));
      return;
    }
    if (ln) {
      const [x2, y2] = (ln.dataset.end || `${pt[0]},${pt[1]}`).split(",").map(Number);
      if (Math.hypot(x2 - start[0], y2 - start[1]) < 3) return;
      return editObjects(v.key, t("Add line"), (l) => l.push({ id: newId(), type: "line", x1: start[0], y1: start[1], x2, y2, stroke: s.color, lineWidth: s.width, arrow: kind === "arrow" }));
    }
    const [x, y, w, ht] = rect(pt);
    if (w < 3 || ht < 3) return;
    if (kind === "snapshot") return emit("snapshot", { key: v.key, rect: [x, y, w, ht] });
    if (kind === "link") {
      const o = { id: newId(), type: "link", x, y, w, h: ht, uri: "", to: null, toY: null };
      editObjects(v.key, t("Add link"), (l) => l.push(o));
      select(v.key, o.id);
      emit("link-added", { key: v.key, id: o.id });
      return;
    }
    const o = { id: newId(), x, y, w, h: ht };
    if (kind === "whiteout") Object.assign(o, { type: "whiteout" });
    else if (kind === "redact") Object.assign(o, { type: "redact" });
    else Object.assign(o, { type: kind, stroke: s.color, fill: s.fill || null, lineWidth: s.width });
    editObjects(v.key, kind === "redact" ? t("Mark for redaction") : kind === "whiteout" ? "White-out" : t("Add shape"), (l) => l.push(o));
    // a new redaction stays unselected, so it shows solid black at once (selected ones turn see-through)
    if (kind !== "redact") select(v.key, o.id);
  });
}

/* ---------- polygons ---------- */

let poly = null; // { v, points: [x, y, ...], svg, shape, rubber }

function polygonClick(v, pt) {
  if (poly && poly.v !== v) finishPolygon();
  if (!poly) {
    const s = state.style.shape;
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("viewBox", `0 0 ${v.page.w} ${v.page.h}`);
    svg.setAttribute("width", v.page.w);
    svg.setAttribute("height", v.page.h);
    svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none";
    const shape = document.createElementNS(SVGNS, "polyline");
    shape.setAttribute("fill", s.fill || "none");
    shape.setAttribute("stroke", s.color);
    shape.setAttribute("stroke-width", s.width);
    shape.setAttribute("stroke-linejoin", "round");
    const rubber = document.createElementNS(SVGNS, "line");
    rubber.setAttribute("stroke", s.color);
    rubber.setAttribute("stroke-width", Math.max(1, s.width / 2));
    rubber.setAttribute("stroke-dasharray", "4 3");
    svg.append(shape, rubber);
    v.extras.append(svg);
    poly = { v, points: [], svg, shape, rubber };
    window.addEventListener("pointermove", polyMove);
    toast(t("Click each corner. Double-click, press Enter or click the first corner to finish; Esc stops."));
  }
  const p = poly.points;
  // a click on the first corner closes the shape
  if (p.length >= 6 && Math.hypot(pt[0] - p[0], pt[1] - p[1]) * state.zoom < 9) return finishPolygon();
  if (p.length >= 2 && Math.hypot(pt[0] - p[p.length - 2], pt[1] - p[p.length - 1]) * state.zoom < 3) return; // the second click of a double-click
  p.push(pt[0], pt[1]);
  drawPoly(pt);
}

function polyMove(e) {
  if (!poly) return;
  const r = poly.v.layer.getBoundingClientRect();
  drawPoly([(e.clientX - r.left) / state.zoom, (e.clientY - r.top) / state.zoom]);
}

function drawPoly(cur) {
  const p = poly.points;
  const pts = [];
  for (let i = 0; i + 1 < p.length; i += 2) pts.push(`${p[i]},${p[i + 1]}`);
  poly.shape.setAttribute("points", pts.join(" "));
  if (p.length >= 2 && cur) {
    poly.rubber.setAttribute("x1", p[p.length - 2]); poly.rubber.setAttribute("y1", p[p.length - 1]);
    poly.rubber.setAttribute("x2", cur[0]); poly.rubber.setAttribute("y2", cur[1]);
  }
}

export function finishPolygon(cancel = false) {
  if (!poly) return false;
  const { v, points, svg } = poly;
  poly = null;
  svg.remove();
  window.removeEventListener("pointermove", polyMove);
  if (cancel || points.length < 6) return true;
  const s = state.style.shape;
  const o = { id: newId(), type: "polygon", points: points.slice(), stroke: s.color, fill: s.fill || null, lineWidth: s.width };
  editObjects(v.key, t("Add shape"), (l) => l.push(o));
  select(v.key, o.id);
  return true;
}
export const drawingPolygon = () => Boolean(poly);

/* ---------- notes ---------- */

function addNote(v, pt) {
  const o = { id: newId(), type: "note", x: pt[0] - 10, y: pt[1] - 10, text: "", created: Date.now() };
  editObjects(v.key, t("Add comment"), (l) => l.push(o));
  select(v.key, o.id);
  openNote(v, findObject(v.key, o.id), true);
}

function openNote(v, o, isNew = false) {
  const hint = o.type === "caret" ? t("The words to insert") : o.type === "highlight" && o.style === "replace" ? t("The new words") : t("Write a comment");
  const ta = h("textarea", { placeholder: hint, "aria-label": hint });
  ta.value = o.text || "";
  const save = () => {
    const text = ta.value.trim();
    if (text !== (o.text || "")) editObjects(v.key, t("Edit comment"), (l) => { const x = l.find((n) => n.id === o.id); if (x) { x.text = text; if (!isNew) x.modified = Date.now(); } });
    closePopover();
  };
  const del = () => { editObjects(v.key, t("Delete comment"), (l) => l.splice(l.findIndex((n) => n.id === o.id), 1)); closePopover(); };
  ta.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && mod(ev)) { ev.preventDefault(); save(); } ev.stopPropagation(); });
  const pop = h("div", { class: "popover note-pop" }, ta, h("div", {},
    h("button", { class: "ghost danger", onclick: del }, t("Delete")),
    h("button", { class: "primary", onclick: save }, t("Save"))));
  const r = v.layer.getBoundingClientRect();
  const b = o.type === "note" ? [o.x, o.y, o.x + 20, o.y + 20] : objectBox(v, o);
  showPopover(pop, r.left + ((b[0] + b[2]) / 2) * state.zoom, r.top + (b[3] + 6) * state.zoom);
  setTimeout(() => ta.focus(), 30);
}

// From the Comments panel: change the words of one of the comments added here.
export function openComment(key, id) {
  const v = views.get(key), o = findObject(key, id);
  if (!v || !o) return;
  if (o.type === "textbox") return editTextbox(v, o);
  openNote(v, o);
}

// Points at a spot on the page for a moment (a comment of the file, which cannot be selected).
export function flashRect(key, b) {
  const v = views.get(key);
  if (!v) return;
  const el = h("div", { class: "flash", style: { left: px(b[0] - 3), top: px(b[1] - 3), width: px(b[2] - b[0] + 6), height: px(b[3] - b[1] + 6) } });
  v.extras.append(el);
  setTimeout(() => el.remove(), 1600);
}

/* ---------- new form fields ---------- */

const FIELD_SIZE = { text: [180, 22], check: [14, 14], radio: [14, 14], choice: [160, 22], date: [110, 22], sign: [200, 50] };
const FIELD_PREFIX = { text: "Text", check: "Check", radio: "Choice", choice: "Dropdown", date: "Date", sign: "Signature" };

// The next free name for a kind of field (Text1, Text2 …), among the fields added here.
export function nextFieldName(kind) {
  const used = new Set(Object.values(state.objects).flat().filter((o) => o.type === "field").map((o) => o.name));
  let k = 1;
  while (used.has(FIELD_PREFIX[kind] + k)) k++;
  return FIELD_PREFIX[kind] + k;
}

// A radio button joins the group of the last one placed, with the next choice (Choice1, Choice2 …).
function radioPlace() {
  const all = Object.values(state.objects).flat().filter((o) => o.type === "field" && o.kind === "radio");
  const last = all[all.length - 1];
  const group = state.style.field.group || last?.group || "Group1";
  const taken = new Set(all.filter((o) => o.group === group).map((o) => o.choice));
  let k = 1;
  while (taken.has("Choice" + k)) k++;
  return { group, choice: "Choice" + k };
}

// Drag a box for the field, or click for its usual size.
function drawField(v, e, start) {
  const kind = state.style.field.kind;
  const box = h("div", { class: "drag-box" });
  v.extras.append(box);
  const rect = (pt) => [Math.min(start[0], pt[0]), Math.min(start[1], pt[1]), Math.abs(pt[0] - start[0]), Math.abs(pt[1] - start[1])];
  track(v, e, (pt) => {
    const [x, y, w, ht] = rect(pt);
    Object.assign(box.style, { left: px(x), top: px(y), width: px(w), height: px(ht) });
  }, (pt, moved) => {
    box.remove();
    let [x, y, w, ht] = rect(pt);
    const [dw, dh] = FIELD_SIZE[kind];
    if (!moved || w < 8 || ht < 8) { w = dw; ht = dh; x = start[0] - (kind === "check" || kind === "radio" ? dw / 2 : 0); y = start[1] - dh / 2; }
    x = clamp(x, 0, Math.max(0, v.page.w - w)); y = clamp(y, 0, Math.max(0, v.page.h - ht));
    const o = { id: newId(), type: "field", kind, x, y, w, h: ht, name: kind === "radio" ? "" : nextFieldName(kind), required: false };
    if (kind === "radio") Object.assign(o, radioPlace());
    if (kind === "choice") o.options = [t("Option 1"), t("Option 2"), t("Option 3")];
    if (kind === "date") o.dateFmt = state.style.field.dateFmt || "dd/mm/yyyy";
    editObjects(v.key, t("Add form field"), (l) => l.push(o));
    select(v.key, o.id);
  });
}

/* ---------- text boxes and callouts ---------- */

const boxStyle = () => state.style.textbox;
// The height of a box for `lines` lines of text, with the border and the inner margin the PDF uses.
const boxHeight = (size, border, lines = 1) => Math.ceil(size * 1.2 * lines + 3 * border + 2);

function newBox(x, y, w, ht, extra = {}) {
  const s = boxStyle();
  return { id: newId(), type: "textbox", x, y, w, h: ht, text: "", size: s.size, color: s.color, fill: s.fill || "", border: s.border, created: Date.now(), ...extra };
}

function placeNew(v, o) {
  const before = clone(state.objects[v.key] || []);
  state.objects[v.key] = [...(state.objects[v.key] || []), o];
  state.selection = { key: v.key, id: o.id };
  drawOverlay(v);
  editTextbox(v, o, before, true);
}

// Drag a box, or click for a box of a standard size, then type.
function drawTextbox(v, e, start) {
  const box = h("div", { class: "drag-box" });
  v.extras.append(box);
  const rect = (pt) => [Math.min(start[0], pt[0]), Math.min(start[1], pt[1]), Math.abs(pt[0] - start[0]), Math.abs(pt[1] - start[1])];
  track(v, e, (pt) => {
    const [x, y, w, ht] = rect(pt);
    Object.assign(box.style, { left: px(x), top: px(y), width: px(w), height: px(ht) });
  }, (pt, moved) => {
    box.remove();
    const s = boxStyle();
    let [x, y, w, ht] = rect(pt);
    if (!moved || w < 24 || ht < 10) { w = 200; ht = boxHeight(s.size, s.border, 2); x = start[0]; y = start[1] - s.size; }
    x = clamp(x, 0, Math.max(0, v.page.w - w)); y = clamp(y, 0, Math.max(0, v.page.h - ht));
    placeNew(v, newBox(x, y, w, ht));
  });
}

// A callout: click the spot it points at; the box goes up and to the right of it, where there is room.
function addCallout(v, pt) {
  const s = boxStyle();
  const w = 170, ht = boxHeight(s.size, s.border, 2);
  let x = pt[0] + 44, y = pt[1] - 56 - ht;
  if (x + w > v.page.w - 8) x = pt[0] - 44 - w;
  if (y < 8) y = pt[1] + 44;
  x = clamp(x, 4, Math.max(4, v.page.w - w - 4)); y = clamp(y, 4, Math.max(4, v.page.h - ht - 4));
  placeNew(v, newBox(x, y, w, ht, { callout: { x: pt[0], y: pt[1] } }));
}

export function editTextbox(v, o, before = null, isNew = false) {
  if (typeof v === "string") v = views.get(v);
  finishEdit();
  closePopover();
  drawOverlay(v);
  const el = v.objs.querySelector(`.obj-tbox[data-id="${o.id}"]`);
  if (!el) return;
  const bw = o.border ?? 1;
  const ta = h("textarea", { class: "obj obj-tbox tb-edit", spellcheck: "true", "aria-label": o.callout ? t("Callout") : t("Text box"), placeholder: t("Type here"), style: {
    left: px(o.x), top: px(o.y), width: px(o.w), height: px(o.h), borderWidth: px(bw), borderColor: o.color, color: o.color,
    background: o.fill || "rgb(255 255 255 / 0.6)", fontSize: px(o.size || 12), padding: px(bw / 2), fontFamily: cssFamily(fontKey("sans", false)),
  } });
  ta.value = o.text || "";
  el.style.visibility = "hidden";
  v.objs.append(ta);
  editing = { key: v.key, id: o.id, textarea: ta, mirror: el, before: before || clone(state.objects[v.key]), isNew, startText: o.text || "" };
  // the box grows with the text, as in other PDF apps; it never shrinks while typing
  const grow = () => {
    const need = ta.scrollHeight + 2 * bw;
    if (need > o.h + 0.5) { o.h = Math.min(need, v.page.h - o.y); ta.style.height = px(o.h); drawSelection(v); }
  };
  ta.addEventListener("input", () => { o.text = ta.value; grow(); });
  ta.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" || (ev.key === "Enter" && mod(ev))) { ev.preventDefault(); finishEdit(); }
    ev.stopPropagation();
  });
  ta.addEventListener("blur", () => setTimeout(() => { if (editing && editing.textarea === ta && document.activeElement !== ta) finishEdit(); }, 120));
  setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); grow(); }, 0);
  emit("editing", true);
}

/* ---------- placing signatures and pictures ---------- */

export function startPlacing(imageId, w, ht) {
  state.placing = { imageId, w, h: ht };
  document.getElementById("app").dataset.placing = "1";
  toast(t("Click on the page where it should go. Press Esc to cancel."));
  emit("placing");
}

export function cancelPlacing() {
  if (!state.placing) return;
  state.placing = null;
  delete document.getElementById("app").dataset.placing;
  for (const v of views.values()) v.extras.querySelector(".ghost-img")?.remove();
  emit("placing");
}

pagesMoveGhost();
function pagesMoveGhost() {
  document.addEventListener("pointermove", (e) => {
    if (!state.placing) return;
    const v = viewFromEvent(e);
    for (const x of views.values()) if (x !== v) x.extras.querySelector(".ghost-img")?.remove();
    if (!v) return;
    const pt = toPage(v, e);
    let g = v.extras.querySelector(".ghost-img");
    const img = images.get(state.placing.imageId);
    if (!g) { g = h("img", { class: "ghost-img", src: img?.url || "", alt: "" }); v.extras.append(g); }
    const { w, h: ht } = placedSize(v, state.placing);
    Object.assign(g.style, { left: px(pt[0] - w / 2), top: px(pt[1] - ht / 2), width: px(w), height: px(ht) });
  });
}

function placedSize(v, p) {
  const maxW = Math.min(p.w, v.page.w * 0.6);
  const scale = Math.min(1, maxW / p.w, (v.page.h * 0.5) / p.h);
  return { w: p.w * scale, h: p.h * scale };
}

function placeImage(v, pt) {
  const p = state.placing;
  const { w, h: ht } = placedSize(v, p);
  const o = { id: newId(), type: "image", image: p.imageId, x: pt[0] - w / 2, y: pt[1] - ht / 2, w, h: ht };
  cancelPlacing();
  editObjects(v.key, t("Add picture"), (l) => l.push(o));
  select(v.key, o.id);
}

/* ---------- forms ---------- */

/* ---------- links: click to follow, with the Select tool ---------- */

async function loadLinks(v) {
  if (v.links || v.loadingLinks) return;
  v.loadingLinks = true;
  try {
    v.links = await call("links", [v.page.src, v.page.index]);
  } catch {
    v.links = [];
  } finally {
    v.loadingLinks = false;
  }
  if (views.get(v.key) === v) drawLinks(v);
}

const SAFE_LINK = /^(https?:|mailto:)/i;

function drawLinks(v) {
  v.linksEl.replaceChildren(...(v.links || []).map((l) => {
    const external = SAFE_LINK.test(l.uri);
    if (!external && l.page < 0) return null;
    const a = h("a", { class: "pg-link", style: { left: px(l.x), top: px(l.y), width: px(l.w), height: px(l.h) } });
    if (external) {
      a.href = l.uri;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.title = l.uri;
    } else {
      a.href = "#";
      const name = () => {
        const i = state.pages.findIndex((p) => p.src === v.page.src && p.index === l.page);
        return i >= 0 ? t("Go to page {0}", { "0": i + 1 }) : t("That page is not in this document any more");
      };
      a.setAttribute("aria-label", name()); // screen readers and keyboard users get the name too
      a.addEventListener("pointerenter", () => { a.title = name(); a.setAttribute("aria-label", a.title); });
      a.addEventListener("click", (e) => {
        e.preventDefault();
        const i = state.pages.findIndex((p) => p.src === v.page.src && p.index === l.page);
        if (i >= 0) scrollToPage(i);
      });
    }
    return a;
  }));
}

async function loadForms(v) {
  const src = state.sources.get(v.page.src);
  if (!src?.hasForm || v.widgets || v.loadingForms) return;
  v.loadingForms = true;
  try {
    v.widgets = await call("widgets", [v.page.src, v.page.index]);
    drawForms(v);
  } finally {
    v.loadingForms = false;
  }
}

function drawForms(v) {
  v.forms.replaceChildren();
  (v.widgets || []).forEach((w) => {
    const [x0, y0, x1, y1] = w.rect;
    const style = { left: px(x0), top: px(y0), width: px(x1 - x0), height: px(y1 - y0) };
    const fs = Math.max(6, Math.min(12, (y1 - y0) * 0.62));
    let el;
    if (w.type === "text") {
      el = w.multiline ? h("textarea", { class: "field" }) : h("input", { class: "field", type: w.password ? "password" : "text" });
      el.value = w.value || "";
      if (w.maxLen > 0) el.maxLength = w.maxLen;
      el.style.fontSize = px(w.multiline ? Math.min(fs, 11) : fs);
      el.addEventListener("input", debounce(() => setField(v, w.i, el.value), 350));
      el.addEventListener("change", () => setField(v, w.i, el.value));
    } else if (w.type === "checkbox" || w.type === "radiobutton") {
      el = h("input", { class: "field field-check" + (w.type === "radiobutton" ? " radio" : ""), type: "checkbox" });
      el.checked = w.checked;
      el.addEventListener("change", () => setField(v, w.i, el.checked));
    } else if (w.type === "combobox" || w.type === "listbox") {
      el = h("select", { class: "field" }, (w.options || []).map((opt) => h("option", { value: opt }, opt)));
      if (!(w.options || []).includes(w.value)) el.prepend(h("option", { value: "" }, ""));
      el.value = w.value || "";
      el.style.fontSize = px(fs);
      el.addEventListener("change", () => setField(v, w.i, el.value));
    } else {
      return; // buttons and signature fields are left as drawn
    }
    if (w.readOnly) el.disabled = true;
    el.title = w.label || w.name || "";
    el.setAttribute("aria-label", w.label || w.name || t("Form field"));
    el.dataset.widget = String(w.i);
    Object.assign(el.style, style);
    v.forms.append(el);
  });
}

async function setField(v, i, value) {
  try {
    const before = v.widgets?.[i]?.value;
    v.widgets = await call("setWidget", [v.page.src, v.page.index, i, value]);
    for (const w of v.widgets) {
      const el = v.forms.querySelector(`[data-widget="${w.i}"]`);
      if (!el || document.activeElement === el) continue;
      if (el.type === "checkbox") el.checked = w.checked; else el.value = w.value || "";
    }
    if (before !== v.widgets[i]?.value) state.dirty = true;
    // other pages may show the same field (same name), so refresh them too
    for (const other of views.values()) if (other !== v && other.page.src === v.page.src && other.widgets) { other.widgets = null; loadForms(other); }
    emit("form-changed");
  } catch (err) {
    toast(t("Could not fill that field: ") + err.message, "error");
  }
}

/* ---------- keyboard ---------- */

function onKey(e) {
  if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
  if (poly) {
    if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); e.stopImmediatePropagation(); finishPolygon(e.key === "Escape"); return; }
    if (e.key === "Backspace") { e.preventDefault(); poly.points.splice(-2, 2); drawPoly(null); return; }
  }
  if (e.key === "Escape") {
    if (state.placing) return cancelPlacing();
    closePopover();
    if (state.selection) return select(null);
    if (state.tool !== "select") return emit("set-tool", "select");
    return emit("escape-idle");
  }
  const s = state.selection;
  if (s && (e.key === "Delete" || e.key === "Backspace")) {
    e.preventDefault();
    return deleteSelected();
  }
  if (s && e.key.startsWith("Arrow")) {
    e.preventDefault();
    const d = e.shiftKey ? 10 : 1;
    const dx = e.key === "ArrowLeft" ? -d : e.key === "ArrowRight" ? d : 0;
    const dy = e.key === "ArrowUp" ? -d : e.key === "ArrowDown" ? d : 0;
    editObjects(s.key, t("Move"), (l) => { const o = l.find((x) => x.id === s.id); if (o) moveObject(o, dx, dy); });
    return;
  }
  if (s && e.key === "Enter") {
    const o = findObject(s.key, s.id);
    if (o && (o.type === "text" || o.type === "edittext")) { e.preventDefault(); startEdit(views.get(s.key), o); }
  }
}

export function deleteSelected() {
  const s = state.selection;
  if (!s) return;
  state.selection = null;
  editObjects(s.key, t("Delete"), (l) => { const i = l.findIndex((x) => x.id === s.id); if (i >= 0) l.splice(i, 1); });
  emit("selection");
}

// Applies a style change to the selected object (font size, colour...).
export function updateSelected(label, fn) {
  const s = state.selection;
  if (!s) return false;
  const o = findObject(s.key, s.id);
  if (!o) return false;
  if (editing && editing.id === o.id && o.type === "textbox") {
    fn(o);
    const bw = o.border ?? 1;
    Object.assign(editing.textarea.style, { fontSize: px(o.size || 12), color: o.color, borderColor: o.color, borderWidth: px(bw), padding: px(bw / 2), background: o.fill || "rgb(255 255 255 / 0.6)" });
    editing.textarea.dispatchEvent(new Event("input"));
    return true;
  }
  if (editing && editing.id === o.id) {
    fn(o);
    const ta = editing.textarea;
    const css = textCss(o);
    const look = { fontSize: px(o.size), fontFamily: css.fontFamily, fontStyle: css.fontStyle, color: o.color };
    Object.assign(ta.style, look);
    Object.assign(editing.mirror.style, look);
    ensureFont(css.key).then(() => ta.dispatchEvent(new Event("input")));
    return true;
  }
  editObjects(s.key, label, (l) => { const x = l.find((n) => n.id === s.id); if (x) fn(x); });
  return true;
}

export const viewFor = (key) => views.get(key);
export const currentKey = () => state.pages[state.currentPage]?.key;
