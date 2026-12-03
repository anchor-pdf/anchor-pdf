// SPDX-License-Identifier: AGPL-3.0-or-later
// Bookmarks: the files' own, and the ones added, renamed, moved or deleted here, made from the headings or one per
// combined file. The list in the sidebar is the one the saved PDF gets (export.js turns it into pages).
import { t, tn } from "./i18n.js";
import { state, emit, history } from "./state.js";
import { call } from "./rpc.js";
import { $, h, icon, toast, popupMenu, uid, clone, baseName, clamp, openDialog } from "./util.js";
import { scrollToPoint, viewOf } from "./viewer.js";
import { busy } from "./dialogs.js";

const fileOutlines = new Map(); // source id -> the file's own bookmark tree ([] when it has none)
let query = "";
let focusId = null; // the bookmark picked in the list (new ones go after it)
let renaming = null; // id of the bookmark being renamed

const edited = () => Array.isArray(state.settings.bookmarks);

export async function loadFileOutlines() {
  const used = [...new Set(state.pages.map((p) => p.src))];
  for (const id of used.filter((id) => !fileOutlines.has(id))) {
    try { fileOutlines.set(id, await call("outline", [id])); } catch { fileOutlines.set(id, []); }
  }
}

// The files' own bookmarks on the pages as they are now: [{ src, items }] with items pointing at page keys
// (key null: that page is not in the document any more).
function fileTrees() {
  const out = [];
  const seen = new Set();
  for (const p of state.pages) {
    if (seen.has(p.src)) continue;
    seen.add(p.src);
    const keyOf = (n) => state.pages.find((q) => q.src === p.src && q.index === n)?.key || null;
    const walk = (list, path) => (list || []).map((it, i) => ({
      id: `${p.src}:${path}${i}`, title: it.title, key: it.page >= 0 ? keyOf(it.page) : null, y: Number.isFinite(it.y) ? it.y : null,
      open: Boolean(it.open), children: walk(it.children, `${path}${i}.`),
    }));
    out.push({ src: p.src, items: walk(fileOutlines.get(p.src), "") });
  }
  return out;
}

// Turns the files' bookmarks into a list of our own, the first time something changes. Bookmarks whose page is
// gone hand their children up. idOf: the new id of a bookmark shown before.
function materialize() {
  const ids = new Map();
  const keep = (list) => {
    const out = [];
    for (const it of list) {
      const kids = keep(it.children);
      if (!it.key) { out.push(...kids); continue; }
      const id = uid();
      ids.set(it.id, id);
      const open = openState.has(it.id) ? openState.get(it.id) : it.open;
      out.push({ id, title: it.title, key: it.key, y: it.y, open, children: kids });
    }
    return out;
  };
  return { list: fileTrees().flatMap((f) => keep(f.items)), idOf: (id) => ids.get(id) || null };
}
const shownItems = () => (edited() ? state.settings.bookmarks : fileTrees().flatMap((f) => f.items));

export const bookmarkCount = () => {
  const n = (list) => list.reduce((s, it) => s + 1 + n(it.children || []), 0);
  return edited() ? n(state.settings.bookmarks) : fileTrees().reduce((s, f) => s + n(f.items), 0);
};

// Every change is one undo step. mutate(list, idOf): idOf turns the id of a bookmark on screen into its id in list.
function edit(label, mutate) {
  const was = edited();
  const before = was ? clone(state.settings.bookmarks) : null;
  const { list, idOf } = was ? { list: clone(state.settings.bookmarks), idOf: (id) => id } : materialize();
  if (!was && focusId) focusId = idOf(focusId);
  mutate(list, idOf);
  state.settings.bookmarks = list;
  const after = clone(list);
  history.push({
    label,
    undo: () => { state.settings.bookmarks = before ? clone(before) : null; changed(); },
    redo: () => { state.settings.bookmarks = clone(after); changed(); },
  });
  changed();
}
function changed() {
  state.dirty = true;
  renderOutline();
  emit("bookmarks");
}

function find(list, id, parent = null) {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return { list, i, item: list[i], parent };
    const r = find(list[i].children, id, list[i]);
    if (r) return r;
  }
  return null;
}

/* ---------- where you are ---------- */

const curKey = () => state.pages[clamp(state.currentPage || 0, 0, Math.max(0, state.pages.length - 1))]?.key;

// The top of what you see of the current page, in page points (null at the very top: the whole page).
function viewTop(key) {
  const el = viewOf(key);
  const viewer = $("#viewer");
  if (!el || !viewer) return null;
  const y = (viewer.getBoundingClientRect().top - el.getBoundingClientRect().top) / state.zoom;
  const p = state.pages.find((q) => q.key === key);
  return y > 4 && p ? Math.round(Math.min(y, p.h - 20)) : null;
}

function goTo(it) {
  const i = state.pages.findIndex((p) => p.key === it.key);
  if (i >= 0) scrollToPoint(i, it.y);
}

/* ---------- actions ---------- */

// A bookmark for the page you are on (and the spot you see), after the one picked in the list, then rename it.
export function addBookmark({ child = false } = {}) {
  const key = curKey();
  if (!key) return;
  const n = state.pages.findIndex((p) => p.key === key) + 1;
  const it = { id: uid(), title: t("Page {n}", { n }), key, y: viewTop(key), open: true, children: [] };
  edit(t("Add bookmark"), (list) => {
    const at = focusId ? find(list, focusId) : null;
    if (at && child) { at.item.children.push(it); at.item.open = true; }
    else if (at) at.list.splice(at.i + 1, 0, it);
    else {
      // in page order among the top level
      const order = (b) => state.pages.findIndex((p) => p.key === b.key) * 1e5 + (b.y || 0);
      const pos = list.findIndex((b) => order(b) > order(it));
      list.splice(pos < 0 ? list.length : pos, 0, it);
    }
  });
  focusId = it.id;
  emit("show-bookmarks");
  startRename(it.id);
}

function rename(id, title) {
  title = title.replace(/\s+/g, " ").trim();
  const cur = find(shownItems(), id)?.item;
  if (!title || !cur || cur.title === title) return renderOutline();
  edit(t("Rename bookmark"), (list, idOf) => { const f = find(list, idOf(id)); if (f) f.item.title = title; });
}

function remove(id) {
  if (!find(shownItems(), id)) return;
  edit(t("Delete bookmark"), (list, idOf) => { const f = find(list, idOf(id)); if (f) f.list.splice(f.i, 1); });
  focusId = null;
  renderOutline();
}

// Moves within the list: up, down, under the one above (in), or a level up (out).
function move(id, how) {
  edit(t("Move bookmark"), (list, idOf) => {
    const f = find(list, idOf(id));
    if (!f) return;
    const { list: l, i, item, parent } = f;
    if (how === "up" && i > 0) { l.splice(i, 1); l.splice(i - 1, 0, item); }
    if (how === "down" && i < l.length - 1) { l.splice(i, 1); l.splice(i + 1, 0, item); }
    if (how === "in" && i > 0) { l.splice(i, 1); l[i - 1].children.push(item); l[i - 1].open = true; }
    if (how === "out" && parent) {
      const p = find(list, parent.id);
      l.splice(i, 1);
      p.list.splice(p.i + 1, 0, item);
    }
  });
  document.querySelector(`#outline .ol-item[data-id="${CSS.escape(focusId || "")}"]`)?.focus();
}

function pointHere(id) {
  const key = curKey();
  if (!key) return;
  edit(t("Point the bookmark at this page"), (list, idOf) => { const f = find(list, idOf(id)); if (f) { f.item.key = key; f.item.y = viewTop(key); } });
}

export async function bookmarksFromHeadings() {
  if (!state.pages.length) return;
  const bySrc = new Map();
  state.pages.forEach((p) => { if (!bySrc.has(p.src)) bySrc.set(p.src, new Set()); bySrc.get(p.src).add(p.index); });
  const found = [];
  busy(t("Looking for headings…"));
  try {
    for (const [src, set] of bySrc) {
      const list = await call("headings", [src, [...set].sort((a, b) => a - b)]);
      for (const hd of list) {
        const i = state.pages.findIndex((p) => p.src === src && p.index === hd.page);
        if (i >= 0) found.push({ i, key: state.pages[i].key, y: hd.y, title: hd.title, level: hd.level });
      }
    }
  } catch (err) {
    busy(false);
    return toast(t("Could not read the headings: ") + err.message, "error");
  }
  busy(false);
  if (!found.length) return toast(t("No headings found. Headings are lines in bigger or bold letters; a scan needs Searchable (OCR) first."), "error", 8000);
  found.sort((a, b) => a.i - b.i || a.y - b.y);
  const tree = [], stack = [];
  for (const f of found) {
    const it = { id: uid(), title: f.title, key: f.key, y: f.y, open: f.level === 1, children: [] };
    while (stack.length && stack[stack.length - 1].level >= f.level) stack.pop();
    (stack.length ? stack[stack.length - 1].it.children : tree).push(it);
    stack.push({ level: f.level, it });
  }
  const apply = (replace) => {
    edit(t("Bookmarks from the headings"), (list) => { if (replace) list.splice(0, list.length); list.push(...tree); });
    emit("show-bookmarks");
    toast(tn(found.length, "{n} bookmark made from the headings.", "{n} bookmarks made from the headings."), "ok");
  };
  if (!bookmarkCount()) return apply(true);
  const { close } = openDialog({
    title: t("Bookmarks from the headings"),
    body: h("p", {}, tn(found.length, "Found {n} heading. The document already has bookmarks: replace them, or add the new ones after them?", "Found {n} headings. The document already has bookmarks: replace them, or add the new ones after them?")),
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "secondary", onclick: () => { close(); apply(false); } }, t("Add after them")),
      h("button", { type: "button", class: "primary", onclick: () => { close(); apply(true); } }, t("Replace them")),
    ],
  });
}

// One bookmark per combined file, named after it, with that file's bookmarks under it (Foxit: Make Binder).
export function bookmarkPerFile() {
  const files = [];
  const seen = new Set();
  for (const p of state.pages) if (!seen.has(p.src)) { seen.add(p.src); files.push({ src: p.src, key: p.key }); }
  if (files.length < 2) return toast(t("This document comes from one file. Add files first (Pages › Add files), then make a bookmark for each."), "error", 7000);
  edit(t("A bookmark for each file"), (list) => {
    const srcOf = new Map(state.pages.map((p) => [p.key, p.src]));
    const groups = files.map((f) => ({ src: f.src, it: { id: uid(), title: baseName(state.sources.get(f.src)?.name || ""), key: f.key, y: null, open: true, children: [] } }));
    const rest = [];
    for (const b of list) {
      const g = groups.find((x) => x.src === srcOf.get(b.key));
      if (g) g.it.children.push(b); else rest.push(b);
    }
    list.splice(0, list.length, ...groups.map((g) => g.it), ...rest);
  });
  emit("show-bookmarks");
  toast(tn(files.length, "{n} bookmark, one per file.", "{n} bookmarks, one per file."), "ok");
}

function deleteAll() {
  if (!bookmarkCount()) return;
  edit(t("Delete all bookmarks"), (list) => list.splice(0, list.length));
  toast(t("All bookmarks deleted. Ctrl+Z brings them back."), "ok");
}

function setOpenAll(open) {
  if (!edited()) {
    const walk = (l) => l.forEach((it) => { openState.set(it.id, open); walk(it.children); });
    fileTrees().forEach((f) => walk(f.items));
  } else {
    const walk = (l) => l.forEach((it) => { it.open = open; walk(it.children); });
    walk(state.settings.bookmarks);
  }
  renderOutline();
}
const openState = new Map(); // folding of the files' own bookmarks, on screen only

/* ---------- the list in the sidebar ---------- */

export function renderOutline() {
  const box = $("#outline");
  if (!box) return;
  const hadFocus = box.contains(document.activeElement) && document.activeElement.classList.contains("ol-item") ? document.activeElement.dataset.id : null;
  const multi = !edited() && fileTrees().filter((f) => f.items.length).length > 1;
  const search = h("input", { type: "search", class: "ol-search", placeholder: t("Search bookmarks"), "aria-label": t("Search bookmarks"), value: query,
    oninput: (e) => { query = e.target.value; renderList(); } });
  const more = h("button", { type: "button", class: "ghost icon", title: t("More for bookmarks"), "aria-label": t("More for bookmarks"), "aria-haspopup": "menu", onclick: () => popupMenu([
    { icon: "plus", label: t("Add a bookmark for this page"), keys: "Ctrl+B", run: () => addBookmark() },
    { icon: "headings", label: t("Bookmarks from the headings"), run: () => bookmarksFromHeadings() },
    { icon: "files", label: t("A bookmark for each file"), run: () => bookmarkPerFile(), disabled: new Set(state.pages.map((p) => p.src)).size < 2 },
    "-",
    { icon: "expand", label: t("Expand all"), run: () => setOpenAll(true) },
    { icon: "collapse", label: t("Collapse all"), run: () => setOpenAll(false) },
    "-",
    { icon: "trash", label: t("Delete all bookmarks"), danger: true, run: () => deleteAll(), disabled: !bookmarkCount() },
  ], { anchor: more, align: "right" }) }, icon("menu", 18));
  const bar = h("div", { class: "ol-bar" },
    h("button", { type: "button", class: "ghost ol-add", title: t("Add a bookmark for this page (Ctrl+B)"), onclick: () => addBookmark() }, icon("plus", 16), t("Add")),
    search, more);
  const listBox = h("div", { class: "ol-list" });
  box.replaceChildren(bar, listBox);
  renderList();

  function renderList() {
    const parts = [];
    const q = query.trim().toLowerCase();
    if (edited()) {
      if (state.settings.bookmarks.length) parts.push(tree(state.settings.bookmarks, 0, q));
    } else {
      for (const f of fileTrees()) {
        if (!f.items.length) continue;
        if (multi && !q) parts.push(h("div", { class: "ol-src" }, state.sources.get(f.src)?.name || ""));
        parts.push(tree(f.items, 0, q));
      }
    }
    const shown = parts.filter((x) => x.childElementCount !== 0 || x.classList.contains("ol-src"));
    if (!bookmarkCount()) {
      listBox.replaceChildren(h("div", { class: "ol-empty" },
        h("p", { class: "muted" }, t("No bookmarks yet. Add one for the page you are on, or make them from the document's headings.")),
        h("button", { type: "button", class: "secondary", onclick: () => bookmarksFromHeadings() }, icon("headings", 16), t("From the headings"))));
    } else if (q && !shown.some((x) => x.querySelector?.(".ol-item"))) {
      listBox.replaceChildren(h("p", { class: "muted ol-none" }, t("No bookmark has these words.")));
    } else listBox.replaceChildren(...shown);
    if (hadFocus) listBox.querySelector(`.ol-item[data-id="${CSS.escape(hadFocus)}"]`)?.focus();
    if (renaming) {
      const el = listBox.querySelector(`.ol-item[data-id="${CSS.escape(renaming)}"]`);
      if (el) beginRename(el, renaming);
    }
  }
}

// Shows a bookmark when it or one of those under it matches the search.
function matches(it, q) {
  return !q || it.title.toLowerCase().includes(q) || it.children.some((c) => matches(c, q));
}

function tree(items, depth, q) {
  return h("ul", { class: "ol", role: depth ? "group" : "tree", "aria-label": depth ? null : t("Bookmarks") }, items.filter((it) => matches(it, q)).map((it) => {
    const i = it.key ? state.pages.findIndex((p) => p.key === it.key) : -1;
    const go = h("button", { type: "button", class: "ol-item" + (it.id === focusId ? " picked" : ""), role: "treeitem", "data-id": it.id,
      "aria-selected": String(it.id === focusId),
      title: i >= 0 ? t("{title} (page {1})", { title: it.title, "1": i + 1 }) + "\n" + t("F2 renames, Delete removes, right-click for more") : t("This page is not in the document any more"),
      disabled: i < 0 ? true : null,
      onclick: () => { focusId = it.id; markPicked(); goTo(it); },
      ondblclick: () => startRename(it.id),
      oncontextmenu: (e) => { e.preventDefault(); focusId = it.id; markPicked(); itemMenu(it, { x: e.clientX, y: e.clientY }); },
      onkeydown: (e) => onItemKey(e, it),
    }, it.title);
    // the menu and fold buttons are for the mouse; the keyboard has the same on the bookmark itself (context
    // menu key, arrow keys), so the tree holds only bookmarks for screen readers
    const menuBtn = i < 0 ? h("span", { class: "ol-gap" }) : h("button", { type: "button", class: "ol-more ghost icon", tabindex: "-1", "aria-hidden": "true", title: t("More"), onclick: (e) => { focusId = it.id; markPicked(); itemMenu(it, { anchor: e.currentTarget }); } }, icon("menu", 14));
    if (!it.children.length) return h("li", { role: "none" }, h("div", { class: "ol-row", role: "none" }, h("span", { class: "ol-gap" }), go, menuBtn));
    const open = q ? true : edited() ? it.open : openState.has(it.id) ? openState.get(it.id) : (it.open || depth === 0);
    const kids = tree(it.children, depth + 1, q);
    kids.hidden = !open;
    go.setAttribute("aria-expanded", String(open));
    const fold = (now) => {
      kids.hidden = !now;
      toggle.setAttribute("aria-expanded", String(now));
      go.setAttribute("aria-expanded", String(now));
      toggle.title = now ? t("Collapse") : t("Expand");
      if (edited()) { const f = find(state.settings.bookmarks, it.id); if (f) f.item.open = now; } else openState.set(it.id, now);
    };
    const toggle = h("button", { type: "button", class: "ol-tog icon ghost", tabindex: "-1", "aria-hidden": "true", "aria-expanded": String(open), title: open ? t("Collapse") : t("Expand"), onclick: () => fold(kids.hidden) }, icon("chevron", 14));
    go._fold = fold;
    return h("li", { role: "none" }, h("div", { class: "ol-row", role: "none" }, toggle, go, menuBtn), kids);
  }));
}

function markPicked() {
  for (const el of document.querySelectorAll("#outline .ol-item")) {
    el.classList.toggle("picked", el.dataset.id === focusId);
    el.setAttribute("aria-selected", String(el.dataset.id === focusId));
  }
}

function itemMenu(it, where) {
  popupMenu([
    { icon: "edit", label: t("Rename"), keys: "F2", run: () => startRename(it.id) },
    { icon: "plus", label: t("Add a bookmark under this one"), run: () => { focusId = it.id; addBookmark({ child: true }); } },
    { icon: "target", label: t("Point it at the page you see"), run: () => pointHere(it.id) },
    "-",
    { icon: "up", label: t("Move up"), keys: "Alt+↑", run: () => move(it.id, "up") },
    { icon: "down", label: t("Move down"), keys: "Alt+↓", run: () => move(it.id, "down") },
    { icon: "indent", label: t("Put it under the one above"), keys: "Alt+→", run: () => move(it.id, "in") },
    { icon: "outdent", label: t("Move it a level up"), keys: "Alt+←", run: () => move(it.id, "out") },
    "-",
    { icon: "trash", label: t("Delete"), keys: "Del", danger: true, run: () => remove(it.id) },
  ], where);
}

function onItemKey(e, it) {
  const all = [...document.querySelectorAll("#outline .ol-item")].filter((el) => el.offsetParent !== null);
  const at = all.indexOf(e.currentTarget);
  if (e.altKey && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
    e.preventDefault();
    return move(it.id, { ArrowUp: "up", ArrowDown: "down", ArrowRight: "in", ArrowLeft: "out" }[e.key]);
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); all[clamp(at + (e.key === "ArrowDown" ? 1 : -1), 0, all.length - 1)]?.focus(); return; }
  const el = e.currentTarget;
  if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && el._fold) {
    e.preventDefault();
    const open = el.getAttribute("aria-expanded") === "true";
    if (e.key === "ArrowRight" && !open) el._fold(true);
    else if (e.key === "ArrowLeft" && open) el._fold(false);
    return;
  }
  if (e.key === "F2") { e.preventDefault(); return startRename(it.id); }
  if (e.key === "Delete") { e.preventDefault(); return remove(it.id); }
  if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); focusId = it.id; markPicked(); return itemMenu(it, { anchor: e.currentTarget }); }
}

// Renaming happens in place: Enter keeps the new name, Esc keeps the old one.
function startRename(id) {
  renaming = id;
  renderOutline();
}

function beginRename(el, id) {
  const f = find(shownItems(), id);
  renaming = null;
  if (!f) return;
  const input = h("input", { type: "text", class: "ol-edit", value: f.item.title, "aria-label": t("Name of the bookmark") });
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    if (keep) rename(id, input.value); else renderOutline();
    document.querySelector(`#outline .ol-item[data-id="${CSS.escape(focusId || id)}"]`)?.focus();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
  el.replaceWith(input);
  input.focus();
  input.select();
}

/* ---------- changes elsewhere ---------- */

// Pages that get a new size: their bookmarks keep pointing at the same spot.
export function moveBookmarks(key, s, oy) {
  if (!edited()) return;
  const walk = (l) => l.forEach((it) => { if (it.key === key && Number.isFinite(it.y)) it.y = it.y * s + oy; walk(it.children); });
  walk(state.settings.bookmarks);
}

// The test suite reads the list through this.
export const bookmarkTitles = () => [...document.querySelectorAll("#outline .ol-item")].map((b) => b.textContent);
