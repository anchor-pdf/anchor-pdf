// SPDX-License-Identifier: AGPL-3.0-or-later
// Page overview: thumbnails, reordering by drag, rotate, delete, insert, extract and split.
import { t, tn } from "./i18n.js";
import { state, on, emit, setPages, newKey, pageByKey } from "./state.js";
import { call } from "./rpc.js";
import { $, h, icon, toast, clamp, baseName } from "./util.js";

/* ---------- thumbnail cache (shared with the sidebar) ---------- */

const cache = new Map(); // key -> { bitmap, version }
const versions = new Map();
const waiting = new Map(); // key -> [resolve]
const queue = [];
let running = false;

export const thumbs = {
  invalidate(key) {
    versions.set(key, (versions.get(key) || 0) + 1);
    cache.delete(key);
  },
  // Draws the page into `canvas`, at most `box` css pixels wide or high.
  async draw(canvas, key, box) {
    const p = pageByKey(key);
    if (!p) return;
    const s = Math.min(box / p.w, box / p.h);
    const cw = Math.max(1, Math.round(p.w * s)), ch = Math.max(1, Math.round(p.h * s));
    canvas.style.width = cw + "px";
    canvas.style.height = ch + "px";
    const bmp = await this.get(key);
    if (!bmp) return;
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d").drawImage(bmp, 0, 0);
  },
  get(key) {
    const c = cache.get(key);
    if (c && c.version === (versions.get(key) || 0)) return Promise.resolve(c.bitmap);
    return new Promise((resolve) => {
      if (!waiting.has(key)) { waiting.set(key, []); queue.push(key); }
      waiting.get(key).push(resolve);
      run();
    });
  },
};

async function run() {
  if (running) return;
  running = true;
  while (queue.length) {
    const key = queue.shift();
    const p = pageByKey(key);
    const done = waiting.get(key) || [];
    waiting.delete(key);
    if (!p) { done.forEach((r) => r(null)); continue; }
    const version = versions.get(key) || 0;
    try {
      const scale = (170 * Math.min(window.devicePixelRatio || 1, 2)) / Math.max(p.w, p.h);
      const r = await call("render", [p.src, p.index, scale, {}]);
      const bitmap = await createImageBitmap(new ImageData(r.pixels, r.width, r.height));
      cache.set(key, { bitmap, version });
      done.forEach((res) => res(bitmap));
    } catch (e) {
      console.error(e);
      done.forEach((res) => res(null));
    }
  }
  running = false;
}

/* ---------- the organizer view ---------- */

let root, grid, bar;
const selected = new Set();
let anchor = null;
let rotateFn = null;
let addFilesFn = null;
let tools = {}; // duplicate, reverse, interleave, crop

export function initOrganizer({ rotate, addFiles, ...more }) {
  rotateFn = rotate;
  addFilesFn = addFiles;
  tools = more;
  root = $("#organizer");
  on((what) => {
    if (state.view !== "organize") return;
    if (what === "pages" || what === "view") render();
  });
}

const SRC_COLORS = ["#1d6b47", "#1a73e8", "#c2410c", "#7c3aed", "#be185d", "#0f766e", "#a16207"];
const srcColor = (src) => {
  const ids = [...new Set(state.pages.map((p) => p.src))];
  return SRC_COLORS[ids.indexOf(src) % SRC_COLORS.length];
};

export function render() {
  for (const k of [...selected]) if (!pageByKey(k)) selected.delete(k);
  const n = state.pages.length;
  const multi = new Set(state.pages.map((p) => p.src)).size > 1;
  const btn = (ic, label, fn, opts = {}) => h("button", { class: opts.cls || "", onclick: fn, disabled: opts.disabled, title: opts.title || label }, icon(ic, 18), label);
  const none = selected.size === 0;
  bar = h("div", { class: "org-bar" },
    h("span", { class: "count" }, tn(n, "{n} page", "{n} pages") + (selected.size ? t(" · {count} selected", { count: selected.size }) : t(" · click to select, drag to move"))),
    btn("plus", t("Add files"), () => addFilesFn(null)),
    btn("blank", t("Blank page"), insertBlank),
    btn("rotl", "", () => rotateSelected(-90), { disabled: none, title: t("Rotate left") }),
    btn("rotr", "", () => rotateSelected(90), { disabled: none, title: t("Rotate right") }),
    btn("trash", t("Delete"), deleteSelected, { disabled: none, cls: "danger" }),
    btn("extract", t("Extract"), extractSelected, { disabled: none, title: t("Download the selected pages as a new PDF") }),
    btn("copy", t("Duplicate"), () => tools.duplicate([...selected]), { disabled: none, title: t("Duplicate the selected pages") }),
    btn("reverse", t("Reverse"), () => tools.reverse([...selected]), { title: selected.size > 1 ? t("Reverse the order of the selected pages") : t("Reverse the order of all pages") }),
    btn("interleave", t("Interleave…"), () => tools.interleave(), { title: t("Fronts first, then backs: put every back after its front") }),
    btn("crop", t("Crop…"), () => tools.crop({ selected: [...selected] }), { title: t("Cut away the edges of pages") }),
    btn("split", t("Split…"), () => emit("open-split")),
    h("button", { class: "ghost", onclick: () => { if (selected.size === n) selected.clear(); else state.pages.forEach((p) => selected.add(p.key)); render(); } }, selected.size === n ? t("Select none") : t("Select all")),
    h("button", { class: "primary", onclick: () => emit("set-view", "edit") }, t("Done")),
  );
  grid = h("div", { class: "grid", role: "listbox", "aria-label": t("Pages"), "aria-multiselectable": "true" });
  state.pages.forEach((p, i) => {
    const canvas = h("canvas");
    const card = h("div", { class: "card" + (selected.has(p.key) ? " selected" : ""), "data-key": p.key, role: "option", "aria-selected": String(selected.has(p.key)), tabindex: "0" },
      h("div", { class: "thumbbox" }, canvas),
      h("small", {}, multi ? h("span", { class: "src-dot", style: { background: srcColor(p.src) } }) : null, `${i + 1}`, multi ? ` · ${state.sources.get(p.src)?.name || ""}` : ""),
      h("div", { class: "card-actions" },
        h("button", { title: t("Rotate right"), "aria-label": t("Rotate right"), onclick: (e) => { e.stopPropagation(); rotateFn([p.key], 90); } }, icon("rotr", 16)),
        h("button", { title: t("Delete page"), "aria-label": t("Delete page"), class: "danger", onclick: (e) => { e.stopPropagation(); removePages([p.key]); } }, icon("trash", 16)),
      ),
    );
    card.addEventListener("pointerdown", (e) => onCardDown(e, card, p.key));
    card.addEventListener("keydown", (e) => onCardKey(e, p.key));
    grid.append(card);
    thumbs.draw(canvas, p.key, 160);
  });
  root.replaceChildren(h("h1", { class: "sr-only" }, t("Organize") + (state.fileName ? ": " + state.fileName : "")), bar, grid);
}

function onCardKey(e, key) {
  const i = state.pages.findIndex((p) => p.key === key);
  if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(key, e); }
  if (e.key === "Delete") removePages(selected.size ? [...selected] : [key]);
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && e.altKey) {
    e.preventDefault();
    const j = clamp(i + (e.key === "ArrowLeft" ? -1 : 1), 0, state.pages.length - 1);
    const pages = [...state.pages];
    const [m] = pages.splice(i, 1);
    pages.splice(j, 0, m);
    setPages(pages, t("Move page"));
    setTimeout(() => grid.querySelector(`[data-key="${key}"]`)?.focus(), 0);
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    grid.children[clamp(i + (e.key === "ArrowLeft" ? -1 : 1), 0, state.pages.length - 1)]?.focus();
  }
}

function toggle(key, e) {
  const keys = state.pages.map((p) => p.key);
  if (e.shiftKey && anchor) {
    const a = keys.indexOf(anchor), b = keys.indexOf(key);
    selected.clear();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(keys[i]);
  } else if (e.ctrlKey || e.metaKey) {
    selected.has(key) ? selected.delete(key) : selected.add(key);
    anchor = key;
  } else {
    const only = selected.size === 1 && selected.has(key);
    selected.clear();
    if (!only) selected.add(key);
    anchor = key;
  }
  render();
  grid.querySelector(`[data-key="${key}"]`)?.focus();
}

function onCardDown(e, card, key) {
  if (e.button !== 0 || e.target.closest("button")) return;
  const start = [e.clientX, e.clientY];
  let dragging = false, marker = null, target = null;
  const moving = () => (selected.has(key) ? state.pages.filter((p) => selected.has(p.key)).map((p) => p.key) : [key]);
  const onMove = (ev) => {
    if (!dragging && Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) < 6) return;
    if (!dragging) {
      dragging = true;
      for (const k of moving()) grid.querySelector(`[data-key="${k}"]`)?.classList.add("dragging");
      marker = h("div", { class: "insert-mark" });
      grid.append(marker);
    }
    // auto-scroll near the edges
    const r = root.getBoundingClientRect();
    if (ev.clientY < r.top + 60) root.scrollTop -= 14;
    if (ev.clientY > r.bottom - 60) root.scrollTop += 14;
    const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".card");
    if (!el) return;
    const er = el.getBoundingClientRect();
    const after = ev.clientX > er.left + er.width / 2;
    const idx = state.pages.findIndex((p) => p.key === el.dataset.key) + (after ? 1 : 0);
    target = idx;
    const gr = grid.getBoundingClientRect();
    Object.assign(marker.style, { left: `${(after ? er.right + 7 : er.left - 11) - gr.left}px`, top: `${er.top - gr.top + 10}px`, height: `${er.height - 30}px`, bottom: "auto" });
  };
  const onUp = (ev) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    if (!dragging) return toggle(key, ev);
    marker?.remove();
    if (target == null) return render();
    const keys = moving();
    const moved = state.pages.filter((p) => keys.includes(p.key));
    const before = state.pages.slice(0, target).filter((p) => !keys.includes(p.key)).length;
    const rest = state.pages.filter((p) => !keys.includes(p.key));
    rest.splice(before, 0, ...moved);
    if (rest.some((p, i) => p.key !== state.pages[i].key)) setPages(rest, keys.length > 1 ? t("Move pages") : t("Move page"));
    else render();
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

function rotateSelected(d) {
  rotateFn([...selected], d);
}

export function removePages(keys) {
  if (keys.length >= state.pages.length) return toast(t("A document needs at least one page."));
  setPages(state.pages.filter((p) => !keys.includes(p.key)), keys.length > 1 ? t("Delete {length} pages", { length: keys.length }) : t("Delete page"));
  keys.forEach((k) => selected.delete(k));
  toast(tn(keys.length, "{n} page deleted. Ctrl+Z brings it back.", "{n} pages deleted. Ctrl+Z brings them back."));
}

function deleteSelected() {
  removePages([...selected]);
}

async function insertBlank() {
  const keys = state.pages.map((p) => p.key);
  const lastSel = Math.max(-1, ...[...selected].map((k) => keys.indexOf(k)));
  const ref = state.pages[lastSel >= 0 ? lastSel : state.pages.length - 1];
  const info = await call("blank", [ref.w, ref.h]);
  state.sources.set(info.id, { ...info, name: "Blank page" });
  const pages = [...state.pages];
  const page = { key: newKey(), src: info.id, index: 0, w: info.pages[0].w, h: info.pages[0].h };
  pages.splice((lastSel >= 0 ? lastSel : pages.length - 1) + 1, 0, page);
  setPages(pages, t("Insert blank page"));
}

async function extractSelected() {
  const pages = state.pages.filter((p) => selected.has(p.key));
  const nums = state.pages.map((p, i) => (selected.has(p.key) ? i + 1 : null)).filter(Boolean);
  emit("download-pages", { pages, name: `${baseName(state.fileName)} (pages ${compactRanges(nums)}).pdf` });
}

export function compactRanges(nums) {
  const out = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(i === j ? `${nums[i]}` : `${nums[i]}-${nums[j]}`);
    i = j;
  }
  return out.join(", ");
}

export const selectedKeys = () => [...selected];
