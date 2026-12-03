// SPDX-License-Identifier: AGPL-3.0-or-later
// The left sidebar of the viewer: page thumbnails you can drag, rotate and delete
// while you read, and the document's own bookmarks.
import { t, tn } from "./i18n.js";
import { state, on, emit, setPages, newKey } from "./state.js";
import { call } from "./rpc.js";
import { $, $$, h, icon, toast, baseName, popupMenu } from "./util.js";
import { thumbs, removePages } from "./organize.js";
import { scrollToPage } from "./viewer.js";

let hooks = { rotate: async () => {}, addFiles: () => {} };
let tab = "pages";
let thumbIO = null;
const outlines = new Map(); // source id -> bookmark tree ([] when it has none)
const THUMB = 112;

export function initSidebar(h0) {
  hooks = { ...hooks, ...h0 };
  $("#tabPages").onclick = () => showTab("pages");
  $("#tabBookmarks").onclick = () => showTab("bookmarks");
  $("#btnAddPages").replaceChildren(icon("plus", 18), t("Add pages"));
  $("#btnAddPages").onclick = () => hooks.addFiles(state.pages.length);
  on((what) => {
    if (what === "pages") { renderThumbs(); loadOutlines(); }
    if (what === "current") markCurrent();
  });
}

function showTab(which) {
  tab = which;
  $("#tabPages").setAttribute("aria-selected", String(which === "pages"));
  $("#tabBookmarks").setAttribute("aria-selected", String(which === "bookmarks"));
  $("#thumbs").hidden = which !== "pages";
  $("#outline").hidden = which !== "bookmarks";
  $("#btnAddPages").hidden = which !== "pages";
  if (which === "bookmarks") renderOutline();
  else markCurrent();
}

/* ---------- thumbnails ---------- */

const indexOf = (key) => state.pages.findIndex((p) => p.key === key);

function renderThumbs() {
  const box = $("#thumbs");
  thumbIO?.disconnect();
  thumbIO = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting && !e.target.dataset.drawn) {
      e.target.dataset.drawn = "1";
      thumbs.draw(e.target.querySelector("canvas"), e.target.dataset.key, THUMB);
    }
  }, { root: box, rootMargin: "200px 0px" });
  box.replaceChildren(...state.pages.map((p, i) => {
    const n = i + 1;
    const tool = (ic, label, fn) => h("button", { type: "button", class: "icon", title: label, "aria-label": t("{label} (page {n})", { label, n }), onclick: (e) => { e.stopPropagation(); fn(); } }, icon(ic, 16));
    const el = h("div", { class: "thumb" + (i === state.currentPage ? " current" : ""), "data-key": p.key, role: "button", tabindex: "0", "aria-label": t("Page {n}", { n }), title: t("Page {n}. Drag to move it, right-click for more.", { n }) },
      h("div", { class: "thumb-img" },
        h("canvas", { style: { width: `${Math.round(THUMB * Math.min(1, p.w / p.h))}px`, height: `${Math.round(THUMB * Math.min(1, p.h / p.w))}px` } }),
        h("div", { class: "thumb-tools" },
          tool("rotl", t("Rotate left"), () => hooks.rotate([p.key], -90)),
          tool("rotr", t("Rotate right"), () => hooks.rotate([p.key], 90)),
          tool("trash", t("Delete page"), () => removePages([p.key])))),
      h("small", {}, String(n)));
    el.addEventListener("pointerdown", (e) => onThumbDown(e, el, p.key));
    el.addEventListener("keydown", (e) => onThumbKey(e, p.key));
    el.addEventListener("contextmenu", (e) => { e.preventDefault(); pageMenu(p.key, { x: e.clientX, y: e.clientY }); });
    thumbIO.observe(el);
    return el;
  }));
  if (!box.hidden) markCurrent();
}

function markCurrent() {
  $$(".thumb").forEach((t, i) => t.classList.toggle("current", i === state.currentPage));
  const cur = $(".thumb.current");
  if (cur && !$("#thumbs").hidden && !cur.matches(":focus-within")) cur.scrollIntoView({ block: "nearest" });
}

// Drag a thumbnail up or down to move the page; a plain click goes to the page.
function onThumbDown(e, el, key) {
  if (e.button !== 0 || e.target.closest("button")) return;
  const box = $("#thumbs");
  const startY = e.clientY;
  let dragging = false, marker = null, target = null;
  const move = (ev) => {
    if (!dragging && Math.abs(ev.clientY - startY) < 6) return;
    if (!dragging) {
      dragging = true;
      el.classList.add("dragging");
      marker = h("div", { class: "thumb-mark" });
      box.append(marker);
    }
    const r = box.getBoundingClientRect();
    if (ev.clientY < r.top + 40) box.scrollTop -= 12;
    if (ev.clientY > r.bottom - 40) box.scrollTop += 12;
    const over = document.elementFromPoint(r.left + r.width / 2, ev.clientY)?.closest(".thumb");
    if (!over) return;
    const or = over.getBoundingClientRect();
    const after = ev.clientY > or.top + or.height / 2;
    target = indexOf(over.dataset.key) + (after ? 1 : 0);
    marker.style.top = `${(after ? or.bottom + 4 : or.top - 6) - r.top + box.scrollTop}px`;
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (!dragging) return scrollToPage(indexOf(key));
    el.classList.remove("dragging");
    marker?.remove();
    if (target == null) return;
    movePage(key, target);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

// Moves one page so it lands before position `to` (an index in the current order).
export function movePage(key, to) {
  const from = indexOf(key);
  if (from < 0) return;
  const pages = [...state.pages];
  const [pg] = pages.splice(from, 1);
  pages.splice(to > from ? to - 1 : to, 0, pg);
  if (pages.every((p, i) => p.key === state.pages[i].key)) return;
  setPages(pages, t("Move page"));
  state.currentPage = pages.indexOf(pg);
  setTimeout(() => { scrollToPage(state.currentPage); $(`.thumb[data-key="${key}"]`)?.focus({ preventScroll: true }); }, 30);
}

function onThumbKey(e, key) {
  const i = indexOf(key);
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); scrollToPage(i); }
  else if (e.key === "Delete") { e.preventDefault(); removePages([key]); }
  else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); pageMenu(key, { anchor: e.currentTarget }); }
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const d = e.key === "ArrowDown" ? 1 : -1;
    if (e.altKey) return movePage(key, d > 0 ? i + 2 : i - 1);
    $$(".thumb")[i + d]?.focus();
  }
}

export async function insertBlankAt(at) {
  const ref = state.pages[Math.max(0, Math.min(at - 1, state.pages.length - 1))];
  const info = await call("blank", [ref.w, ref.h]);
  state.sources.set(info.id, { ...info, name: "Blank page" });
  const pages = [...state.pages];
  pages.splice(at, 0, { key: newKey(), src: info.id, index: 0, w: info.pages[0].w, h: info.pages[0].h });
  setPages(pages, t("Insert blank page"));
}

function pageMenu(key, where) {
  const i = indexOf(key);
  if (i < 0) return;
  popupMenu([
    { icon: "rotl", label: t("Rotate left"), run: () => hooks.rotate([key], -90) },
    { icon: "rotr", label: t("Rotate right"), run: () => hooks.rotate([key], 90) },
    "-",
    { icon: "copy", label: t("Duplicate page"), run: () => hooks.duplicate?.([key]) },
    { icon: "crop", label: t("Crop…"), run: () => hooks.crop?.({ selected: [key] }) },
    "-",
    { icon: "blank", label: t("Insert a blank page after"), run: () => insertBlankAt(i + 1) },
    { icon: "plus", label: t("Add files after this page…"), run: () => hooks.addFiles(i + 1) },
    { icon: "extract", label: t("Download only this page"), run: () => emit("download-pages", { pages: [state.pages[i]], name: `${baseName(state.fileName)} (page ${i + 1}).pdf` }) },
    "-",
    { icon: "trash", label: t("Delete page"), danger: true, keys: "Del", run: () => removePages([key]) },
  ], where);
}

/* ---------- bookmarks ---------- */

async function loadOutlines() {
  const used = [...new Set(state.pages.map((p) => p.src))];
  const missing = used.filter((id) => !outlines.has(id));
  for (const id of missing) {
    try { outlines.set(id, await call("outline", [id])); } catch { outlines.set(id, []); }
  }
  const any = used.some((id) => outlines.get(id)?.length);
  $("#tabBookmarks").hidden = !any;
  $("#sidebar").classList.toggle("has-tabs", any);
  if (!any && tab === "bookmarks") showTab("pages");
  if (tab === "bookmarks") renderOutline();
}

function renderOutline() {
  const box = $("#outline");
  const used = [...new Set(state.pages.map((p) => p.src))];
  const multi = used.filter((id) => outlines.get(id)?.length).length > 1;
  const parts = [];
  for (const src of used) {
    const items = outlines.get(src) || [];
    if (!items.length) continue;
    if (multi) parts.push(h("div", { class: "ol-src" }, state.sources.get(src)?.name || ""));
    parts.push(tree(items, src, 0));
  }
  box.replaceChildren(...(parts.length ? parts : [h("p", { class: "muted", style: { padding: "8px" } }, t("This document has no bookmarks."))]));
}

function tree(items, src, depth) {
  return h("ul", { class: "ol", role: depth ? "group" : "tree" }, items.map((it) => {
    const i = state.pages.findIndex((p) => p.src === src && p.index === it.page);
    const go = h("button", { type: "button", class: "ol-item", role: "treeitem", title: i >= 0 ? t("{title} (page {1})", { title: it.title, "1": i + 1 }) : t("This page is not in the document any more"), disabled: i < 0 ? true : null, onclick: () => scrollToPage(i) }, it.title);
    if (!it.children.length) return h("li", {}, h("div", { class: "ol-row" }, h("span", { class: "ol-gap" }), go));
    const open = it.open || depth === 0;
    const kids = tree(it.children, src, depth + 1);
    kids.hidden = !open;
    const toggle = h("button", { type: "button", class: "ol-tog icon ghost", "aria-expanded": String(open), "aria-label": open ? t("Collapse") : t("Expand"), onclick: () => {
      kids.hidden = !kids.hidden;
      toggle.setAttribute("aria-expanded", String(!kids.hidden));
      toggle.setAttribute("aria-label", kids.hidden ? t("Expand") : t("Collapse"));
    } }, icon("chevron", 14));
    return h("li", {}, h("div", { class: "ol-row" }, toggle, go), kids);
  }));
}

// The test suite and the find bar use this to check the tree is there.
export const hasBookmarks = () => !$("#tabBookmarks").hidden;
