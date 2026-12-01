// SPDX-License-Identifier: AGPL-3.0-or-later
// Compare two PDFs: the older and the newer version side by side, with every word that changed
// marked (yellow: changed, green: added, red: removed) and a list of the changes to step through.
// It compares the text; pictures, colours and layout are not compared.
import { t, tn } from "./i18n.js";
import { state } from "./state.js";
import { call } from "./rpc.js";
import { $, h, icon, toast, openDialog, closePanel, readFile, clamp, debounce } from "./util.js";
import { busy } from "./dialogs.js";

let hooks = { show: () => {}, hide: () => {} };
let cmp = null; // { a, b, changes, current, sync, panes, io, prevView }
const dpr = () => Math.min(window.devicePixelRatio || 1, 2);

export const isComparing = () => Boolean(cmp);

export function initCompare(h0) {
  hooks = { ...hooks, ...h0 };
}

/* ---------- choosing the two documents ---------- */

// docs: [{ key, name, build: () => Promise<Uint8Array> }], the current document first.
export function compareDialog(docs) {
  const FILE = "file";
  const options = (sel) => [
    ...docs.map((d, i) => h("option", { value: d.key, selected: d.key === sel }, i === 0 ? t("{name} (this tab)", { name: d.name }) : d.name)),
    h("option", { value: FILE, selected: sel === FILE }, t("Choose a file…")),
  ];
  const older = h("select", { id: "cmpOlder", "aria-label": t("Older version") }, options(docs[1]?.key || FILE));
  const newer = h("select", { id: "cmpNewer", "aria-label": t("Newer version") }, options(docs[0]?.key || FILE));
  const body = h("div", { class: "options" },
    h("p", {}, t("See every word that was changed, added or removed between two versions of a document, side by side.")),
    h("label", { class: "stack" }, h("strong", {}, t("Older version")), older),
    h("label", { class: "stack" }, h("strong", {}, t("Newer version")), newer),
    h("p", { class: "muted" }, t("Compares the text. Pictures, colours and layout are not compared. Scans need Searchable (OCR) first.")));
  const go = async () => {
    if (older.value === newer.value && older.value !== FILE) return toast(t("Pick two different documents."));
    const pick = async (key, label) => {
      if (key !== FILE) {
        const d = docs.find((x) => x.key === key);
        return { name: d.name, bytes: await d.build() };
      }
      const f = await chooseFile(label);
      return f ? { name: f.name, bytes: await readFile(f) } : null;
    };
    const a = await pick(older.value, "older");
    if (!a) return;
    const b = await pick(newer.value, "newer");
    if (!b) return;
    close();
    await startCompare(a, b);
  };
  const { close } = openDialog({ panel: "compare", title: t("Compare two PDFs"), body, actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")), h("button", { type: "button", class: "primary", onclick: go }, icon("compare", 18), t("Compare"))] });
}

function chooseFile(which) {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept: ".pdf,application/pdf", hidden: true });
    input.addEventListener("change", () => { const f = input.files[0]; input.remove(); resolve(f || null); });
    input.addEventListener("cancel", () => { input.remove(); resolve(null); });
    document.body.append(input);
    toast(which === "older" ? t("Choose the older version.") : t("Choose the newer version."), "info", 3000);
    input.click();
  });
}

/* ---------- running the comparison ---------- */

async function startCompare(a, b) {
  let ida = null, idb = null;
  try {
    busy(t("Reading both documents…"));
    const ia = await call("open", [a.bytes, a.name, "application/pdf"], { transfer: [a.bytes.buffer] });
    ida = ia.id;
    if (ia.needsPassword) throw new Error(t("{name} has a password: open it in a tab first", { name: a.name }));
    const ib = await call("open", [b.bytes, b.name, "application/pdf"], { transfer: [b.bytes.buffer] });
    idb = ib.id;
    if (ib.needsPassword) throw new Error(t("{name} has a password: open it in a tab first", { name: b.name }));
    busy(t("Comparing word by word…"));
    const r = await call("compare", [ida, idb]);
    busy(false);
    const wordsA = r.pagesA.reduce((n, p) => n + p.words, 0), wordsB = r.pagesB.reduce((n, p) => n + p.words, 0);
    if (!wordsA || !wordsB) {
      toast(t("{0} has no text to compare. If it is a scan, open it and use Searchable (OCR) first.", { "0": !wordsA ? a.name : b.name }), "error", 9000);
      call("close", [ida]); call("close", [idb]);
      return;
    }
    show({ id: ida, name: a.name, pages: r.pagesA }, { id: idb, name: b.name, pages: r.pagesB }, r);
  } catch (err) {
    busy(false);
    if (ida) call("close", [ida]);
    if (idb) call("close", [idb]);
    toast(t("Could not compare: ") + err.message, "error", 8000);
  }
}

/* ---------- the side-by-side view ---------- */

const LABEL = { changed: t("Changed"), added: t("Added"), removed: t("Removed") };

function show(a, b, r) {
  closeCompare(false);
  const changes = r.changes;
  cmp = { a, b, changes, current: -1, sync: true, mode: r.mode, prevView: state.view };
  const n = { changed: 0, added: 0, removed: 0 };
  changes.forEach((c) => n[c.type]++);
  const root = $("#comparer");
  const counter = h("span", { class: "cmp-count" });
  const sync = h("input", { type: "checkbox", checked: true, onchange: () => { cmp.sync = sync.checked; } });
  const summary = r.mode === "different"
    ? t("These documents have almost no text in common.")
    : changes.length
      ? tn(changes.length, "{n} difference: {changed} changed, {added} added, {removed} removed", "{n} differences: {changed} changed, {added} added, {removed} removed", { changed: n.changed, added: n.added, removed: n.removed }) + (r.mode === "lines" ? t(" (compared line by line)") : "")
      : t("No differences in the text.");
  root.replaceChildren(
    h("header", { class: "cmp-head" },
      h("div", { class: "cmp-names" },
        h("span", { class: "cmp-tag old" }, t("Older")), h("strong", { title: a.name }, a.name),
        h("span", { class: "cmp-tag new" }, t("Newer")), h("strong", { title: b.name }, b.name)),
      h("span", { class: "cmp-sum" }, summary),
      h("span", { class: "grow" }),
      changes.length ? h("div", { class: "cmp-nav" },
        h("button", { type: "button", class: "ghost icon", title: t("Previous difference (Shift+F3)"), "aria-label": t("Previous difference"), onclick: () => focusChange(cmp.current - 1) }, icon("prev", 18)),
        counter,
        h("button", { type: "button", class: "ghost icon", title: t("Next difference (F3)"), "aria-label": t("Next difference"), onclick: () => focusChange(cmp.current + 1) }, icon("chevron", 18))) : null,
      h("label", { class: "check cmp-sync", title: t("Scroll both documents together") }, sync, t("Scroll together")),
      h("button", { type: "button", class: "secondary", onclick: () => closeCompare() }, icon("x", 16), t("Close"))),
    h("div", { class: "cmp-panes" }, pane(a, "a"), pane(b, "b")),
  );
  cmp.counter = counter;
  cmp.panes = { a: root.querySelector('[data-side="a"]'), b: root.querySelector('[data-side="b"]') };
  hooks.show();
  renderList(); // the list panel first: it takes width from the two columns
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!cmp) return;
    layout();
    for (const side of ["a", "b"]) cmp.panes[side].addEventListener("scroll", () => onScroll(side), { passive: true });
    if (changes.length) focusChange(0); else updateCounter();
  }));
  window.addEventListener("resize", onResize);
  document.addEventListener("panelchange", onResize);
  document.addEventListener("keydown", onKey);
}

function pane(doc, side) {
  const pages = doc.pages.map((p, i) => h("div", { class: "cmp-page", "data-i": i },
    h("canvas", {}), h("div", { class: "cmp-marks" }), h("span", { class: "cmp-num" }, String(i + 1))));
  return h("div", { class: "cmp-pane", "data-side": side, tabindex: "0", "aria-label": side === "a" ? t("Older version") : t("Newer version") }, h("div", { class: "cmp-pages" }, pages));
}

const onResize = debounce(() => {
  if (!cmp) return;
  layout();
  if (cmp.current >= 0) focusChange(cmp.current);
}, 150);

function layout() {
  for (const side of ["a", "b"]) {
    const doc = cmp[side], el = cmp.panes[side];
    const maxW = Math.max(...doc.pages.map((p) => p.w), 1);
    doc.zoom = clamp((el.clientWidth - 36) / maxW, 0.2, 2.5);
    el.querySelectorAll(".cmp-page").forEach((pg, i) => {
      const p = doc.pages[i];
      pg.style.width = `${Math.round(p.w * doc.zoom)}px`;
      pg.style.height = `${Math.round(p.h * doc.zoom)}px`;
      pg.dataset.rendered = "";
    });
    drawMarks(side);
  }
  cmp.io?.disconnect();
  cmp.io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) renderPage(e.target); }), { rootMargin: "150% 0px" });
  document.querySelectorAll("#comparer .cmp-page").forEach((pg) => cmp.io.observe(pg));
}

async function renderPage(pg) {
  if (!cmp || pg.dataset.rendered) return;
  pg.dataset.rendered = "1";
  const side = pg.closest(".cmp-pane").dataset.side;
  const doc = cmp[side];
  const i = Number(pg.dataset.i);
  try {
    const r = await call("render", [doc.id, i, doc.zoom * dpr(), { widgets: true }]);
    if (!cmp || cmp[side] !== doc) return;
    const cv = pg.querySelector("canvas");
    cv.width = r.width; cv.height = r.height;
    cv.getContext("2d").putImageData(new ImageData(r.pixels, r.width, r.height), 0, 0);
  } catch { pg.dataset.rendered = ""; }
}

function drawMarks(side) {
  const doc = cmp[side];
  const z = doc.zoom;
  const pages = cmp.panes[side].querySelectorAll(".cmp-page");
  pages.forEach((pg) => pg.querySelector(".cmp-marks").replaceChildren());
  cmp.changes.forEach((c, k) => {
    const part = c[side];
    for (const bx of part.boxes) {
      const pg = pages[bx.page];
      if (!pg) continue;
      pg.querySelector(".cmp-marks").append(h("div", {
        class: `cmp-mark ${c.type}`, "data-k": k, title: `${LABEL[c.type]}: ${side === "a" ? c.a.text : c.b.text}`.slice(0, 300),
        style: { left: `${(bx.x0 - 1) * z}px`, top: `${(bx.y0 - 1) * z}px`, width: `${(bx.x1 - bx.x0 + 2) * z}px`, height: `${(bx.y1 - bx.y0 + 2) * z}px` },
        onclick: () => focusChange(k),
      }));
    }
    if (!part.boxes.length && part.anchor && pages[part.anchor.page]) {
      const an = part.anchor;
      pages[an.page].querySelector(".cmp-marks").append(h("div", {
        class: `cmp-anchor ${c.type}`, "data-k": k, title: c.type === "added" ? t("Added here in the newer version") : t("Removed from here"),
        style: { left: `${an.x * z - 1}px`, top: `${(an.y0 - 2) * z}px`, height: `${(an.y1 - an.y0 + 4) * z}px` },
        onclick: () => focusChange(k),
      }));
    }
  });
  markCurrent();
}

function markCurrent() {
  document.querySelectorAll("#comparer .cmp-mark.cur, #comparer .cmp-anchor.cur").forEach((el) => el.classList.remove("cur"));
  document.querySelectorAll(`#comparer [data-k="${cmp.current}"]`).forEach((el) => el.classList.add("cur"));
  document.querySelectorAll("#sidepanel .cmp-item").forEach((el) => el.classList.toggle("cur", Number(el.dataset.k) === cmp.current));
}

function updateCounter() {
  if (cmp.counter) cmp.counter.textContent = cmp.changes.length ? t("{i} of {n}", { i: cmp.current + 1, n: cmp.changes.length }) : "";
}

let quiet = false; // a scroll the code made itself: do not sync it back
function focusChange(k) {
  if (!cmp || !cmp.changes.length) return;
  cmp.current = (k + cmp.changes.length) % cmp.changes.length;
  const c = cmp.changes[cmp.current];
  quiet = true;
  for (const side of ["a", "b"]) {
    const part = c[side];
    const bx = part.boxes[0] || (part.anchor && { page: part.anchor.page, y0: part.anchor.y0, y1: part.anchor.y1 });
    if (!bx) continue;
    const pg = cmp.panes[side].querySelectorAll(".cmp-page")[bx.page];
    if (!pg) continue;
    const el = cmp.panes[side];
    el.scrollTop = pg.offsetTop + bx.y0 * cmp[side].zoom - el.clientHeight / 3;
  }
  setTimeout(() => { quiet = false; }, 120);
  markCurrent();
  updateCounter();
  document.querySelector(`#sidepanel .cmp-item[data-k="${cmp.current}"]`)?.scrollIntoView({ block: "nearest" });
}

// Scroll together: the same page and the same place on it.
function onScroll(side) {
  if (!cmp || !cmp.sync || quiet) return;
  const from = cmp.panes[side], to = cmp.panes[side === "a" ? "b" : "a"];
  const pages = from.querySelectorAll(".cmp-page"), other = to.querySelectorAll(".cmp-page");
  const top = from.scrollTop + 8;
  let i = 0;
  while (i + 1 < pages.length && pages[i + 1].offsetTop <= top) i++;
  const frac = clamp((top - pages[i].offsetTop) / Math.max(1, pages[i].offsetHeight), 0, 1);
  const j = Math.min(i, other.length - 1);
  if (j < 0) return;
  quiet = true;
  to.scrollTop = other[j].offsetTop + frac * other[j].offsetHeight - 8;
  requestAnimationFrame(() => { quiet = false; });
}

function onKey(e) {
  if (!cmp || document.querySelector("dialog[open]")) return;
  if (e.key === "F3" || (e.key === "Enter" && e.target.closest?.(".cmp-pane"))) { e.preventDefault(); focusChange(cmp.current + (e.shiftKey ? -1 : 1)); }
  else if (e.key === "Escape" && !e.target.closest?.("input, select, textarea")) { e.preventDefault(); closeCompare(); }
}

function renderList() {
  if (!cmp.changes.length) return;
  const items = cmp.changes.map((c, k) => {
    const pa = c.a.boxes[0]?.page ?? c.a.anchor?.page, pb = c.b.boxes[0]?.page ?? c.b.anchor?.page;
    const where = pa === pb ? t("Page {0}", { "0": pa + 1 }) : t("Page {0} → {1}", { "0": pa != null ? pa + 1 : "?", "1": pb != null ? pb + 1 : "?" });
    const cut = (t) => (t.length > 140 ? t.slice(0, 140) + "…" : t);
    return h("button", { type: "button", class: `cmp-item ${c.type}`, "data-k": k, onclick: () => focusChange(k) },
      h("span", { class: "cmp-item-head" }, h("span", { class: `cmp-badge ${c.type}` }, LABEL[c.type]), h("span", { class: "muted" }, where)),
      c.a.text ? h("del", {}, cut(c.a.text)) : null,
      c.b.text ? h("ins", {}, cut(c.b.text)) : null);
  });
  openDialog({ panel: "compare-list", title: t("Differences"), body: h("div", { class: "cmp-list" }, items), actions: [], onClose: () => {} });
  markCurrent();
}

export function closeCompare(restore = true) {
  if (!cmp) return;
  const { a, b, prevView } = cmp;
  cmp.io?.disconnect();
  cmp = null;
  window.removeEventListener("resize", onResize);
  document.removeEventListener("panelchange", onResize);
  document.removeEventListener("keydown", onKey);
  call("close", [a.id]);
  call("close", [b.id]);
  $("#comparer").replaceChildren();
  closePanel();
  if (restore) hooks.hide(prevView);
}
