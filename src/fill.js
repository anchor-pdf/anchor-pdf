// SPDX-License-Identifier: AGPL-3.0-or-later
// Filling in paper-style forms and signing: marks (check, cross, dot, line, box), today's date, your name
// and initials, stamps (Approved, Paid…, or your own picture), putting an item on every page, and clearing
// a fillable form. Everything stays on this device; the name and initials are kept in this browser only.
import { t, tn, lang, LOCALES } from "./i18n.js";
import { state, emit, history } from "./state.js";
import { call } from "./rpc.js";
import { h, icon, toast, openDialog, clone, uid, clamp, readFile, normalizeImage } from "./util.js";
import { thumbs } from "./organize.js";
import { addImageObject } from "./dialogs.js";
import { ensureFont } from "./fonts.js";

/* ---------- the Fill in tool ---------- */

export const FILL_KINDS = [
  ["check", "check", () => t("Check mark")],
  ["cross", "x", () => t("Cross")],
  ["dot", "dot", () => t("Dot")],
  ["line", "minus", () => t("Line")],
  ["box", "square", () => t("Box")],
  ["date", "calendar", () => t("Today's date")],
  ["name", "user", () => t("Your name")],
  ["initials", "initials", () => t("Your initials")],
];

const NAME_KEY = "anchor-pdf:fill-name";
const INITIALS_KEY = "anchor-pdf:fill-initials";
const get = (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } };
const put = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* private mode */ } };
export const savedName = () => get(NAME_KEY);
export const savedInitials = () => get(INITIALS_KEY);

export function dateText(fmt = "short", when = new Date()) {
  const loc = LOCALES[lang] || "en-GB";
  if (fmt === "iso") return when.toISOString().slice(0, 10);
  if (fmt === "long") return new Intl.DateTimeFormat(loc, { day: "numeric", month: "long", year: "numeric" }).format(when);
  return new Intl.DateTimeFormat(loc, { day: "2-digit", month: "2-digit", year: "numeric" }).format(when);
}

// The object(s) a click at `pt` adds, in the viewer's object format (page points, top-left origin).
// Marks are drawn as lines and shapes, so they stay sharp and keep their colour in the file.
export function fillObjects(pt, style, newId) {
  const s = style.size || 14, [cx, cy] = pt, c = style.color || "#111111";
  const lw = Math.max(1, Math.round(s * 0.12 * 10) / 10);
  const r2 = (n) => Math.round(n * 100) / 100;
  switch (style.kind) {
    case "check": {
      const a = [cx - 0.42 * s, cy - 0.02 * s], m = [cx - 0.12 * s, cy + 0.32 * s], b = [cx + 0.45 * s, cy - 0.4 * s];
      // the corner point twice, so the smoothing of freehand lines keeps it sharp
      return [{ id: newId(), type: "ink", paths: [[...a, ...m, ...m, ...b].map(r2)], stroke: c, lineWidth: lw }];
    }
    case "cross": {
      const d = 0.36 * s;
      return [{ id: newId(), type: "ink", paths: [[cx - d, cy - d, cx + d, cy + d].map(r2), [cx + d, cy - d, cx - d, cy + d].map(r2)], stroke: c, lineWidth: lw }];
    }
    case "dot": {
      const d = 0.24 * s;
      return [{ id: newId(), type: "ellipse", x: cx - d, y: cy - d, w: 2 * d, h: 2 * d, stroke: c, fill: c, lineWidth: 0.5 }];
    }
    case "line":
      return [{ id: newId(), type: "line", x1: cx - 0.9 * s, y1: cy, x2: cx + 0.9 * s, y2: cy, stroke: c, lineWidth: lw, arrow: false }];
    case "box": {
      const d = 0.4 * s;
      return [{ id: newId(), type: "rect", x: cx - d, y: cy - d, w: 2 * d, h: 2 * d, stroke: c, fill: null, lineWidth: Math.max(0.8, lw * 0.75) }];
    }
    default: {
      const text = style.kind === "date" ? dateText(style.dateFmt) : style.kind === "name" ? savedName() : savedInitials();
      if (!text) return null;
      const size = Math.max(8, s);
      return [{ id: newId(), type: "text", x: cx, y: cy - size * 0.6, size, family: style.family || "sans", bold: false, color: c, text }];
    }
  }
}

// The options in the bar above the page while Fill in is chosen.
export function fillControls(style, rerender, { swatches, seg, colors }) {
  const parts = [seg(FILL_KINDS.map(([k, ic, label]) => [k, label(), ic]), style.kind, (k) => { style.kind = k; rerender(); }, t("What to place"))];
  parts.push(h("label", {}, t("Size"), h("select", { onchange: (e) => (style.size = Number(e.target.value)) },
    [[10, t("Small")], [14, t("Medium")], [20, t("Large")], [28, t("Extra large")]].map(([v, l]) => h("option", { value: v, selected: v === style.size }, l)))));
  parts.push(swatches(colors, style.color, (c) => { style.color = c; rerender(); }));
  if (style.kind === "date") {
    parts.push(h("label", {}, t("Format"), h("select", { onchange: (e) => (style.dateFmt = e.target.value) },
      ["short", "long", "iso"].map((f) => h("option", { value: f, selected: f === style.dateFmt }, dateText(f))))));
  }
  if (style.kind === "name" || style.kind === "initials") {
    const key = style.kind === "name" ? NAME_KEY : INITIALS_KEY;
    const input = h("input", { type: "text", value: get(key), placeholder: style.kind === "name" ? t("Your name") : t("Initials"), "aria-label": style.kind === "name" ? t("Your name") : t("Your initials"), style: { width: style.kind === "name" ? "180px" : "70px" } });
    input.addEventListener("input", () => put(key, input.value.trim()));
    parts.push(input);
    if (!get(key)) setTimeout(() => input.focus(), 30);
  }
  return parts;
}

/* ---------- stamps ---------- */

// The words are in the interface language; the colours follow common office practice.
const STAMPS = [
  ["approved", () => t("Approved"), "#1e7d32"],
  ["paid", () => t("Paid"), "#1a56db"],
  ["received", () => t("Received"), "#1a56db"],
  ["draft", () => t("Draft"), "#5f6368"],
  ["confidential", () => t("Confidential"), "#c62828"],
  ["rejected", () => t("Rejected"), "#c62828"],
  ["copy", () => stampWord("Copy"), "#5f6368"],
  ["final", () => t("Final"), "#1e7d32"],
];
// "Copy" is a verb in the menus; on a stamp it is the noun, so stamps have their own key ("stamp:Copy")
function stampWord(w) { const k = "stamp:" + w; const v = t(k); return v === k ? w : v; }
const OWN_KEY = "anchorpdf.stamps";
const loadOwn = () => { try { return JSON.parse(localStorage.getItem(OWN_KEY) || "[]"); } catch { return []; } };
const storeOwn = (list) => { try { localStorage.setItem(OWN_KEY, JSON.stringify(list.slice(0, 6))); return true; } catch { return false; } };

// Draws a stamp: the word in capitals in a rounded frame, with the date and a name under it if wanted.
export function drawStamp(word, color, { date = "", name = "" } = {}) {
  const s = 4; // pixels per point, so the stamp stays sharp when printed
  const big = 26, small = 11, pad = 10;
  // the app's own Liberation Sans (loaded by ensureFont), so the stamp looks the same on every computer
  const font = (px, bold) => `${px * s}px ${bold ? '"AnchorSansBold"' : '"AnchorSans"'}, Arial, Helvetica, sans-serif`;
  const meas = document.createElement("canvas").getContext("2d");
  const text = word.toLocaleUpperCase(document.documentElement.lang || "en");
  meas.font = font(big, true);
  const w1 = meas.measureText(text).width / s;
  meas.font = font(small, false);
  const sub = [date, name].filter(Boolean).join("  ·  ");
  const w2 = sub ? meas.measureText(sub).width / s : 0;
  const w = Math.ceil(Math.max(w1, w2) + 2 * pad + 8);
  const hgt = Math.ceil(big + 2 * pad + (sub ? small + 6 : 0));
  const c = document.createElement("canvas");
  c.width = w * s; c.height = hgt * s;
  const g = c.getContext("2d");
  g.scale(s, s);
  g.strokeStyle = color; g.fillStyle = color; g.globalAlpha = 0.92;
  g.lineWidth = 2.4;
  const r = 6, x = 1.6, y = 1.6, ww = w - 3.2, hh = hgt - 3.2;
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + ww, y, x + ww, y + hh, r); g.arcTo(x + ww, y + hh, x, y + hh, r); g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + ww, y, r);
  g.closePath(); g.stroke();
  g.lineWidth = 0.8;
  g.strokeRect(x + 3.2, y + 3.2, ww - 6.4, hh - 6.4);
  g.scale(1 / s, 1 / s);
  g.textAlign = "center"; g.textBaseline = "alphabetic";
  g.font = font(big, true);
  g.fillText(text, (w / 2) * s, (pad + big * 0.86) * s);
  if (sub) { g.font = font(small, false); g.fillText(sub, (w / 2) * s, (pad + big + small) * s); }
  return c;
}

const canvasPng = (c) => new Promise((r) => c.toBlob(async (b) => r(new Uint8Array(await b.arrayBuffer())), "image/png"));

// Makes near-white pixels see-through (a scanned company stamp on white paper).
function clearWhite(canvas) {
  const g = canvas.getContext("2d");
  const d = g.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = Math.min(d.data[i], d.data[i + 1], d.data[i + 2]);
    if (v > 225) d.data[i + 3] = 0;
    else if (v > 190) d.data[i + 3] = Math.round(d.data[i + 3] * (225 - v) / 35);
  }
  g.putImageData(d, 0, 0);
}

async function imageCanvas(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement("canvas");
  const k = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
  c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c;
}

export function stampDialog() {
  const opts = { date: true, name: Boolean(savedName()) };
  const grid = h("div", { class: "stamp-grid" });
  const own = h("div", { class: "stamp-grid" });
  const place = async (canvas, widthPt) => { close(); await addImageObject(await canvasPng(canvas), { widthPt }); };
  const extra = () => ({ date: opts.date ? dateText("short") : "", name: opts.name ? savedName() : "" });
  const renderPresets = () => {
    grid.replaceChildren(...STAMPS.map(([id, word, color]) => {
      const c = drawStamp(word(), color, extra());
      const img = h("img", { src: c.toDataURL(), alt: word() });
      return h("button", { type: "button", class: "stamp-btn", "data-stamp": id, title: t("Place the {stamp} stamp", { stamp: word() }), onclick: () => place(c, Math.min(200, c.width / 4)) }, img);
    }));
  };
  const renderOwn = () => {
    const list = loadOwn();
    own.replaceChildren(...list.map((url, i) => h("div", { class: "stamp-own" },
      h("button", { type: "button", class: "stamp-btn", title: t("Place this stamp"), onclick: async () => place(await imageCanvas(url), 140) }, h("img", { src: url, alt: t("Your stamp") })),
      h("button", { type: "button", class: "icon ghost danger", "aria-label": t("Remove this stamp"), title: t("Remove this stamp"), onclick: () => { storeOwn(list.filter((_, k) => k !== i)); renderOwn(); } }, icon("trash", 16)))),
    h("label", { class: "stamp-add btn secondary" }, icon("plus", 18), t("Add your own stamp…"),
      h("input", { type: "file", accept: "image/*", hidden: true, onchange: async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const bytes = await readFile(file);
          const norm = await normalizeImage(bytes, file.type, true);
          const url = URL.createObjectURL(new Blob([norm], { type: "image/png" }));
          const c = await imageCanvas(url);
          URL.revokeObjectURL(url);
          if (clear.checked) clearWhite(c);
          if (!storeOwn([c.toDataURL("image/png"), ...loadOwn()])) toast(t("This browser would not keep the stamp, but you can still place it now."));
          renderOwn();
        } catch (err) {
          toast(t("Could not read that picture: {message}", { message: err.message }), "error");
        }
      } })));
  };
  const check = (label, key) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: opts[key] || null, onchange: (e) => { opts[key] = e.target.checked; renderPresets(); } }), label);
  const clear = h("input", { type: "checkbox", checked: true });
  renderPresets();
  renderOwn();
  Promise.all([ensureFont("sans-bold"), ensureFont("sans")]).then(renderPresets).catch(() => {});
  const { close } = openDialog({
    panel: "stamp",
    title: t("Stamp"),
    body: h("div", { class: "options" },
      h("p", { class: "muted" }, t("Click a stamp, then click on the page where it goes. You can move and resize it afterwards.")),
      h("div", { class: "row" }, check(t("Today's date"), "date"), savedName() ? check(t("My name"), "name") : null),
      grid,
      h("h3", {}, t("Your own stamps")),
      h("p", { class: "muted" }, t("A picture of your company stamp, for example. Kept only in this browser's storage. Never uploaded.")),
      h("label", { class: "check" }, clear, t("Make the white background transparent")),
      own),
  });
}

/* ---------- one item on every page ---------- */

// Copies an item (a signature, initials, a stamp) to every other page at the same place, as one undo step.
export function copyToAllPages(key, id) {
  const o = (state.objects[key] || []).find((x) => x.id === id);
  if (!o) return;
  const added = [];
  for (const p of state.pages) {
    if (p.key === key) continue;
    const c = { ...clone(o), id: uid() };
    if (c.x != null && c.w != null) { c.x = clamp(c.x, 0, Math.max(0, p.w - c.w)); c.y = clamp(c.y, 0, Math.max(0, p.h - (c.h || 0))); }
    added.push([p.key, c]);
  }
  if (!added.length) return toast(t("This document has only one page."));
  const apply = () => { for (const [k, c] of added) { state.objects[k] = [...(state.objects[k] || []), clone(c)]; emit("objects", k); } };
  const remove = () => { for (const [k, c] of added) { state.objects[k] = (state.objects[k] || []).filter((x) => x.id !== c.id); emit("objects", k); } };
  apply();
  history.push({ label: t("Put on every page"), undo: remove, redo: apply });
  toast(tn(added.length, "Copied to {n} other page. Ctrl+Z takes it away again.", "Copied to {n} other pages. Ctrl+Z takes them away again."));
}

/* ---------- clearing a form ---------- */

export const hasForm = () => state.pages.some((p) => state.sources.get(p.src)?.hasForm);

export async function clearForm() {
  const srcs = [...new Set(state.pages.map((p) => p.src))].filter((id) => state.sources.get(id)?.hasForm);
  if (!srcs.length) return toast(t("This document has no form fields to clear."));
  const before = [];
  for (const id of srcs) before.push({ id, list: await call("resetForm", [id]) });
  const n = before.reduce((s, b) => s + b.list.length, 0);
  if (!n) return toast(t("The form is already empty."));
  const refresh = () => {
    for (const p of state.pages) if (srcs.includes(p.src)) { thumbs.invalidate(p.key); emit("invalidate", p.key); }
  };
  refresh();
  history.push({
    label: t("Clear the form"),
    undo: async () => { for (const b of before) await call("setWidgets", [b.id, b.list]); refresh(); },
    redo: async () => { for (const b of before) await call("resetForm", [b.id]); refresh(); },
  });
  toast(tn(n, "{n} field cleared. Ctrl+Z fills it in again.", "{n} fields cleared. Ctrl+Z fills them in again."));
}
