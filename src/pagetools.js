// SPDX-License-Identifier: AGPL-3.0-or-later
// Page tools that change the page list or the pages themselves: duplicate, reverse, interleave and crop.
// Each one is a single undo step.
import { t, tn } from "./i18n.js";
import { state, emit, history, setPages, newKey, pageByKey } from "./state.js";
import { call } from "./rpc.js";
import { h, toast, openDialog, clone, uid, clamp } from "./util.js";
import { thumbs } from "./organize.js";
import { moveObject, setCropPreview } from "./viewer.js";

const MM = 72 / 25.4; // points per millimetre

// The keys in the order the pages have in the document.
function inOrder(keys) {
  const order = state.pages.map((p) => p.key);
  return [...new Set(keys)].filter((k) => order.includes(k)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

// A page of the source document changed size (crop): every entry showing it, and the source's own list.
function setSize(p, r) {
  for (const page of state.pages) if (page.src === p.src && page.index === p.index) { page.w = r.w; page.h = r.h; }
  const info = state.sources.get(p.src);
  if (info?.pages) info.pages[p.index] = { w: r.w, h: r.h };
}

function refresh(key) {
  thumbs.invalidate(key);
  emit("invalidate", key);
}

/* ---------- duplicate ---------- */

// Each copy goes right after its original and is a page of its own: rotating or cropping one leaves the other.
// What you added on the page (text, signatures, drawings) comes along.
export async function duplicatePages(keys) {
  keys = inOrder(keys);
  if (!keys.length) return;
  const pages = [...state.pages];
  for (const key of keys) {
    const p = pageByKey(key);
    const r = await call("duplicatePage", [p.src, p.index]);
    const info = state.sources.get(p.src);
    if (info) {
      if (info.pages) info.pages[r.index] = { w: r.w, h: r.h };
      info.pageCount = Math.max(info.pageCount || 0, r.index + 1);
    }
    const copy = { key: newKey(), src: p.src, index: r.index, w: r.w, h: r.h };
    if (state.objects[key]?.length) state.objects[copy.key] = clone(state.objects[key]).map((o) => ({ ...o, id: uid() }));
    pages.splice(pages.findIndex((x) => x.key === key) + 1, 0, copy);
  }
  setPages(pages, keys.length > 1 ? t("Duplicate {n} pages", { n: keys.length }) : t("Duplicate page"));
  toast(tn(keys.length, "{n} page duplicated. Ctrl+Z takes the copy away again.", "{n} pages duplicated. Ctrl+Z takes the copies away again."));
}

/* ---------- reverse ---------- */

// Two or more pages chosen: only those swap places among themselves. Otherwise the whole document.
export function reversePages(keys = []) {
  const chosen = keys.length > 1 ? new Set(keys) : null;
  const pos = state.pages.map((p, i) => (!chosen || chosen.has(p.key) ? i : -1)).filter((i) => i >= 0);
  if (pos.length < 2) return toast(t("A document with one page has no order to reverse."));
  const picked = pos.map((i) => state.pages[i]).reverse();
  const pages = [...state.pages];
  pos.forEach((i, k) => { pages[i] = picked[k]; });
  setPages(pages, t("Reverse page order"));
  toast(chosen ? tn(pos.length, "The order of the {n} selected page is reversed.", "The order of the {n} selected pages is reversed.") : t("The page order is reversed: the last page comes first. Ctrl+Z puts it back."));
}

/* ---------- interleave ---------- */

// A two-sided paper document scanned in two passes: first all the fronts, then all the backs.
export function interleaveOrder(n, backsReversed) {
  const half = Math.ceil(n / 2);
  const backs = [...Array(n - half).keys()].map((i) => half + i);
  if (backsReversed) backs.reverse();
  const out = [];
  for (let i = 0; i < half; i++) {
    out.push(i);
    if (i < backs.length) out.push(backs[i]);
  }
  return out;
}

export function interleaveDialog() {
  const n = state.pages.length;
  if (n < 3) return toast(t("Interleaving needs at least 3 pages: first the fronts, then the backs."));
  const half = Math.ceil(n / 2);
  let reversed = true;
  const preview = h("p", { class: "muted", "aria-live": "polite" });
  const show = () => {
    const o = interleaveOrder(n, reversed).map((i) => i + 1);
    preview.textContent = t("New order: {pages}", { pages: o.slice(0, 14).join(", ") + (o.length > 14 ? ", …" : "") });
  };
  const box = h("input", { type: "checkbox", checked: true, onchange: (e) => { reversed = e.target.checked; show(); } });
  show();
  const { close } = openDialog({
    panel: "interleave",
    title: t("Interleave fronts and backs"),
    body: h("div", { class: "options" },
      h("p", {}, t("For a two-sided paper document scanned in two passes: first all the fronts, then all the backs. Anchor PDF puts every back right after its front.")),
      h("p", {}, t("Fronts: pages 1 to {half}. Backs: pages {from} to {n}.", { half, from: half + 1, n })),
      h("label", { class: "check" }, box, h("div", {}, t("The backs are in reverse order"),
        h("div", { class: "muted" }, t("Usual when you turn the stack over and scan it again: the back of the last page comes first.")))),
      n % 2 ? h("p", { class: "warn-box" }, t("This document has an odd number of pages, so the last front has no back.")) : null,
      preview),
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: () => {
        const order = interleaveOrder(n, reversed);
        setPages(order.map((i) => state.pages[i]), t("Interleave fronts and backs"));
        close();
        toast(t("Fronts and backs are interleaved. Ctrl+Z puts the old order back."));
      } }, t("Interleave")),
    ],
  });
}

/* ---------- crop ---------- */

function shiftObjects(key, dx, dy) {
  const list = state.objects[key];
  if (!list?.length) return;
  for (const o of list) {
    moveObject(o, dx, dy);
    if (o.type === "edittext" && o.cover) { o.cover.x += dx; o.cover.y += dy; } // the old words move with the page
  }
  emit("objects", key);
}

async function cropKeys(list, m, dir) {
  for (const d of list) {
    const r = dir > 0 ? await call("cropPage", [d.src, d.index, m]) : await call("setCropBox", [d.src, d.index, d.prev]);
    setSize(d, r);
    shiftObjects(d.key, -dir * m[3], -dir * m[0]);
    refresh(d.key);
  }
  emit("pages");
}

// m: [top, right, bottom, left] in points, as seen on screen.
export async function cropPages(keys, m) {
  const done = [];
  let tooSmall = 0;
  for (const key of inOrder(keys)) {
    const p = pageByKey(key);
    try {
      const r = await call("cropPage", [p.src, p.index, m]);
      done.push({ key, src: p.src, index: p.index, prev: r.prev });
      setSize(p, r);
      shiftObjects(key, -m[3], -m[0]);
      refresh(key);
    } catch {
      tooSmall++;
    }
  }
  emit("pages");
  if (tooSmall) toast(tn(tooSmall, "{n} page is too small for these margins and was left as it was.", "{n} pages are too small for these margins and were left as they were."), "error", 7000);
  if (!done.length) return;
  history.push({ label: t("Crop pages"), undo: () => cropKeys(done, m, -1), redo: () => cropKeys(done, m, 1) });
  toast(tn(done.length, "{n} page cropped. Ctrl+Z brings the edges back.", "{n} pages cropped. Ctrl+Z brings the edges back."));
}

// selected: the pages chosen in Organize, if any.
export function cropDialog({ selected = [] } = {}) {
  const sel = inOrder(selected);
  const current = state.pages[clamp(state.currentPage || 0, 0, state.pages.length - 1)]?.key;
  let scope = sel.length ? "selected" : "this";
  const mm = { top: 10, right: 10, bottom: 10, left: 10 };
  const targets = () => (scope === "all" ? state.pages.map((p) => p.key) : scope === "selected" ? sel : [current]);
  const margins = () => [mm.top, mm.right, mm.bottom, mm.left].map((x) => x * MM);
  const preview = () => setCropPreview({ keys: new Set(targets()), m: margins() });
  const field = (label, k) => {
    const i = h("input", { type: "number", min: 0, max: 500, step: 1, value: mm[k] });
    i.addEventListener("input", () => { mm[k] = clamp(Number(i.value) || 0, 0, 500); preview(); });
    return h("label", {}, label, i);
  };
  const scopeRadio = (value, label) => h("label", { class: "check" },
    h("input", { type: "radio", name: "cropScope", value, checked: scope === value || null, onchange: () => { scope = value; preview(); } }), label);
  preview();
  const { close } = openDialog({
    panel: "crop",
    title: t("Crop pages"),
    body: h("div", { class: "options" },
      h("p", {}, t("Cut away the edges of pages, for example the dark border around a scan. The darker part on the page is what goes.")),
      h("h3", {}, t("Margins in millimetres")),
      h("div", { class: "row" }, field(t("Top"), "top"), field(t("Bottom"), "bottom")),
      h("div", { class: "row" }, field(t("Left"), "left"), field(t("Right"), "right")),
      h("h3", {}, t("Which pages")),
      h("div", { class: "options", role: "radiogroup", "aria-label": t("Which pages") },
        scopeRadio("this", t("This page ({n})", { n: (state.currentPage || 0) + 1 })),
        sel.length ? scopeRadio("selected", tn(sel.length, "The {n} selected page", "The {n} selected pages")) : null,
        scopeRadio("all", t("All pages"))),
      h("p", { class: "muted" }, t("Cropping hides the edges, but what is there stays in the file. To remove something for good, use Redact."))),
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: async () => {
        const keys = targets(), m = margins();
        close();
        await cropPages(keys, m);
      } }, t("Crop")),
    ],
    onClose: () => setCropPreview(null),
  });
}
