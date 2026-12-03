// SPDX-License-Identifier: AGPL-3.0-or-later
// Page size: pages on A4, Letter or a size of your own, the content shrunk or enlarged to fit, or kept at its size
// with more (or less) paper around it. What you added on the pages, and the bookmarks, move with the content.
import { t, tn } from "./i18n.js";
import { state, emit, history } from "./state.js";
import { call } from "./rpc.js";
import { h, toast, openDialog, clamp, clone, usCustomary } from "./util.js";
import { thumbs } from "./organize.js";
import { moveBookmarks } from "./bookmarks.js";
import { busy } from "./dialogs.js";

// [id, name, width, height] in points, portrait
const SIZES = () => [
  ["a4", "A4", 595.28, 841.89],
  ["letter", t("US Letter"), 612, 792],
  ["a3", "A3", 841.89, 1190.55],
  ["a5", "A5", 419.53, 595.28],
  ["legal", t("US Legal"), 612, 1008],
  ["custom", t("A size of your own"), 0, 0],
];
const MM = 72 / 25.4;

// The name of a size, when a page has one of the usual ones (either way round, within a millimetre).
export function sizeName(w, ht) {
  const [a, b] = [Math.min(w, ht), Math.max(w, ht)];
  const s = SIZES().find(([id, , sw, sh]) => id !== "custom" && Math.abs(sw - a) < 3 && Math.abs(sh - b) < 3);
  return s ? s[1] : "";
}
const show = (w, ht, inch) => inch
  ? `${(w / 72).toFixed(2)} × ${(ht / 72).toFixed(2)} in`
  : `${Math.round(w / MM)} × ${Math.round(ht / MM)} mm`;

export function pageSizeDialog() {
  if (!state.pages.length) return;
  const inch = usCustomary();
  const cur = state.pages[state.currentPage || 0];
  const n = state.pages.length;
  const sizes = SIZES();
  const sel = h("select", { "aria-label": t("Size") }, sizes.map(([id, name, w, ht]) => h("option", { value: id }, id === "custom" ? name : `${name} (${show(w, ht, inch)})`)));
  sel.value = inch ? "letter" : "a4";
  const unit = inch ? "in" : "mm";
  const toPt = (v) => (inch ? v * 72 : v * MM);
  const num = (v) => h("input", { type: "number", min: inch ? "1" : "25", max: inch ? "200" : "5000", step: inch ? "0.01" : "1", value: String(v), style: { width: "6em" } });
  const cw = num(inch ? 8.5 : 210), ch = num(inch ? 11 : 297);
  const custom = h("div", { class: "row", hidden: true }, h("label", {}, t("Width"), h("span", { class: "ps-unit" }, cw, unit)), h("label", {}, t("Height"), h("span", { class: "ps-unit" }, ch, unit)));
  sel.addEventListener("change", () => { custom.hidden = sel.value !== "custom"; });
  const radio = (name, value, label, checked) => h("label", { class: "check" }, h("input", { type: "radio", name, value, checked: checked || null }), label);
  const from = h("input", { type: "number", min: "1", max: String(n), value: String((state.currentPage || 0) + 1), style: { width: "5em" }, "aria-label": t("From page") });
  const to = h("input", { type: "number", min: "1", max: String(n), value: String((state.currentPage || 0) + 1), style: { width: "5em" }, "aria-label": t("To page") });
  const body = h("div", { class: "options ps-options" },
    h("p", { class: "muted" }, t("This page: {size}", { size: show(cur.w, cur.h, inch) + (sizeName(cur.w, cur.h) ? ` (${sizeName(cur.w, cur.h)})` : "") })),
    h("label", { class: "field" }, t("New size"), sel),
    custom,
    h("fieldset", {}, h("legend", {}, t("Turned")),
      radio("ps-orient", "auto", t("As each page is now (upright or sideways)"), true),
      radio("ps-orient", "portrait", t("Upright (portrait)")),
      radio("ps-orient", "landscape", t("Sideways (landscape)"))),
    h("fieldset", {}, h("legend", {}, t("What is on the page")),
      radio("ps-mode", "fit", t("Shrink or enlarge it to fit the new size"), true),
      radio("ps-mode", "center", t("Keep its size and centre it (more or less paper around it)"))),
    h("fieldset", {}, h("legend", {}, t("Pages")),
      radio("ps-pages", "all", tn(n, "All {n} page", "All {n} pages"), true),
      radio("ps-pages", "this", t("This page ({n})", { n: (state.currentPage || 0) + 1 })),
      h("div", { class: "row" }, radio("ps-pages", "range", t("Pages")), from, h("span", {}, t("to")), to)),
    h("p", { class: "muted" }, t("Comments, links and form fields move with the content. Ctrl+Z puts the old size back.")));
  const value = (name) => body.querySelector(`input[name="${name}"]:checked`)?.value;
  const { close } = openDialog({
    panel: "pagesize",
    title: t("Page size"),
    body,
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: async () => {
        let w, ht;
        if (sel.value === "custom") { w = toPt(Number(cw.value)); ht = toPt(Number(ch.value)); }
        else [, , w, ht] = sizes.find((s) => s[0] === sel.value);
        if (!(w >= 36 && ht >= 36 && w <= 14400 && ht <= 14400)) return toast(t("Choose a size between 13 mm and 5 m."), "error");
        const pages = value("ps-pages");
        let keys = state.pages.map((p) => p.key);
        if (pages === "this") keys = [state.pages[state.currentPage || 0].key];
        if (pages === "range") {
          const a = clamp(Math.round(Number(from.value) || 1), 1, n), b = clamp(Math.round(Number(to.value) || a), a, n);
          keys = state.pages.slice(a - 1, b).map((p) => p.key);
        }
        close();
        await resizePages(keys, { w, h: ht, orient: value("ps-orient"), mode: value("ps-mode") }, sel.value === "custom" ? show(w, ht, inch) : sizes.find((s) => s[0] === sel.value)[1]);
      } }, t("Change the size")),
    ],
  });
}

// Moves what was added on a page with its content: x' = s x + ox, y' = s y + oy (points on screen).
export function scaleObjects(list, s, ox, oy) {
  const X = (x) => x * s + ox, Y = (y) => y * s + oy;
  for (const o of list || []) {
    if (typeof o.x === "number") o.x = X(o.x);
    if (typeof o.y === "number") o.y = Y(o.y);
    for (const k of ["x1", "x2"]) if (typeof o[k] === "number") o[k] = X(o[k]);
    for (const k of ["y1", "y2", "top", "bottom"]) if (typeof o[k] === "number") o[k] = Y(o[k]);
    for (const k of ["w", "h", "size", "lineWidth", "border"]) if (typeof o[k] === "number") o[k] *= s;
    if (o.quads) o.quads = o.quads.map((q) => q.map((v, i) => (i % 2 ? Y(v) : X(v))));
    if (o.paths) o.paths = o.paths.map((p) => p.map((v, i) => (i % 2 ? Y(v) : X(v))));
    if (o.points) o.points = o.points.map((v, i) => (i % 2 ? Y(v) : X(v)));
    if (o.callout) o.callout = { x: X(o.callout.x), y: Y(o.callout.y) };
    if (o.cover) o.cover = { ...o.cover, x: X(o.cover.x), y: Y(o.cover.y), w: o.cover.w * s, h: o.cover.h * s };
  }
}

// The files of the chosen pages are copied with those pages at the new size; every page of such a file moves to
// its copy (so its form, attachments and bookmarks stay whole). Undo puts the old files back.
export async function resizePages(keys, opts, label) {
  const chosen = state.pages.filter((p) => keys.includes(p.key));
  if (!chosen.length) return;
  const bySrc = new Map();
  for (const p of chosen) { if (!bySrc.has(p.src)) bySrc.set(p.src, new Set()); bySrc.get(p.src).add(p.index); }
  const before = { pages: state.pages.map((p) => ({ ...p })), objects: clone(state.objects), bookmarks: clone(state.settings.bookmarks ?? null), attachments: clone(state.settings.attachments ?? null) };
  const results = new Map();
  busy(t("Changing the page size…"));
  try {
    for (const [src, set] of bySrc) {
      const r = await call("resizePages", [src, [...set].sort((a, b) => a - b), opts]);
      const old = state.sources.get(src) || {};
      state.sources.set(r.id, { ...r, size: old.size, password: undefined });
      results.set(src, { id: r.id, changes: new Map(r.changes.map((c) => [c.index, c])) });
    }
  } catch (err) {
    busy(false);
    return toast(t("Could not change the page size: ") + err.message, "error");
  }
  busy(false);
  let resized = 0;
  for (const p of state.pages) {
    const r = results.get(p.src);
    if (!r) continue;
    const c = r.changes.get(p.index);
    if (c) {
      // a copy of a resized page (Duplicate) shows the same page, so it changes too
      scaleObjects(state.objects[p.key], c.s, c.ox, c.oy);
      moveBookmarks(p.key, c.s, c.oy);
      p.w = c.w; p.h = c.h;
      resized++;
    }
    p.src = r.id;
  }
  // attachments taken out are remembered per file
  const att = state.settings.attachments;
  if (att?.removed?.length) att.removed = att.removed.map((x) => { const [src, ...rest] = x.split("|"); return results.has(src) ? [results.get(src).id, ...rest].join("|") : x; });
  const after = { pages: state.pages.map((p) => ({ ...p })), objects: clone(state.objects), bookmarks: clone(state.settings.bookmarks ?? null), attachments: clone(state.settings.attachments ?? null) };
  const put = (snap) => {
    state.pages = snap.pages.map((p) => ({ ...p }));
    state.objects = clone(snap.objects);
    state.settings.bookmarks = clone(snap.bookmarks);
    state.settings.attachments = clone(snap.attachments);
    refresh();
  };
  history.push({ label: t("Page size"), undo: () => put(before), redo: () => put(after) });
  refresh();
  toast(tn(resized, "{n} page is now {size}.", "{n} pages are now {size}.", { size: label }), "ok");
}

function refresh() {
  for (const p of state.pages) { thumbs.invalidate(p.key); emit("invalidate", p.key); }
  emit("pages");
  for (const p of state.pages) emit("objects", p.key);
  emit("bookmarks");
}
