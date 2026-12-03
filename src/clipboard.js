// SPDX-License-Identifier: AGPL-3.0-or-later
// The clipboard: a picture of part of a page (SnapShot), copying and pasting items between pages, pasting a
// picture or text onto the page, and a new PDF made from a copied picture or text.
import { t } from "./i18n.js";
import { state, editObjects, findObject, images, pageByKey } from "./state.js";
import { call } from "./rpc.js";
import { $, h, uid, clamp, clone, toast, openDialog, readFile, kindOf, normalizeImage, saveFile, baseName } from "./util.js";
import { select, viewOf, flashRect, moveObject, deleteSelected, nextFieldName } from "./viewer.js";
import { buildPdf } from "./export.js";

const MARK = "anchor-pdf:item"; // what the system clipboard holds after an item was copied here
let itemClip = null; // { o, key, pasted }
let hooks = { openFiles: async () => {} };

export function initClipboard(h0) {
  hooks = { ...hooks, ...h0 };
  document.addEventListener("paste", onPaste);
}

const curKey = () => state.pages[clamp(state.currentPage || 0, 0, Math.max(0, state.pages.length - 1))]?.key;

// The top of what you see of a page, in page points (0 when the page starts below the top of the window).
function visibleTop(key) {
  const el = viewOf(key);
  const viewer = $("#viewer");
  if (!el || !viewer) return 0;
  return Math.max(0, (viewer.getBoundingClientRect().top - el.getBoundingClientRect().top) / state.zoom);
}

/* ---------- SnapShot: a picture of part of the page ---------- */

// rect: [x, y, w, h] in page points. The picture shows the page as it will be saved, with what was added here.
export function snapshot({ key, rect }) {
  const p = pageByKey(key);
  if (!p) return;
  const [x, y, w, ht] = rect;
  const blob = (async () => {
    const scale = clamp(2.5, 0.5, 4000 / Math.max(w, ht));
    let src = p.src, index = p.index, tmp = null;
    const extras = (state.objects[key] || []).length || state.settings.background || state.settings.watermark || state.settings.pageNumbers;
    if (extras) {
      const res = await buildPdf({ noSecurity: true }, [p]);
      tmp = await call("open", [res.bytes, "snapshot.pdf"], { transfer: [res.bytes.buffer] });
      src = tmp.id;
      index = 0;
    }
    try {
      const r = await call("render", [src, index, scale, { clip: { x, y, w, h: ht } }]);
      const c = document.createElement("canvas");
      c.width = r.width;
      c.height = r.height;
      c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
      return await new Promise((done) => c.toBlob(done, "image/png"));
    } finally {
      if (tmp) call("close", [tmp.id]).catch(() => {});
    }
  })();
  flashRect(key, [x, y, x + w, y + ht]);
  const asFile = () => blob.then((b) => {
    toast(t("The browser did not let the picture onto the clipboard, so it is saved as a file."), "error", 7000);
    return saveFile(`${baseName(state.fileName)} snapshot.png`, b, "image/png");
  }).catch(() => {});
  try {
    // the picture is still being made: the clipboard takes the promise, which keeps the click's permission
    navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
      .then(() => toast(t("A picture of the area is copied. Paste it anywhere with Ctrl+V."), "ok"), asFile);
  } catch {
    asFile();
  }
}

/* ---------- copying items between pages ---------- */

export function copyItem(cut = false) {
  const sel = state.selection;
  const o = sel && findObject(sel.key, sel.id);
  if (!o || ["delannot", "annotstate"].includes(o.type)) return false;
  const c = clone(o);
  // edited text keeps its words, not the cover over the old ones
  if (c.type === "edittext") { c.type = "text"; delete c.cover; delete c.scan; }
  itemClip = { o: c, key: sel.key, pasted: 0 };
  try { navigator.clipboard.writeText(MARK).catch(() => {}); } catch { /* the item is kept here anyway */ }
  if (cut) deleteSelected();
  toast(cut ? t("Cut. Paste it on any page with Ctrl+V.") : t("Copied. Paste it on any page with Ctrl+V."), "ok");
  return true;
}

function pasteItem() {
  const key = curKey();
  if (!key || !itemClip) return;
  const o = clone(itemClip.o);
  o.id = uid();
  if (o.type === "field") o.name = nextFieldName(o.kind);
  // on the page it came from, each copy lands a little lower and to the right
  if (key === itemClip.key) { itemClip.pasted++; moveObject(o, 12 * itemClip.pasted, 12 * itemClip.pasted); }
  editObjects(key, t("Paste"), (l) => l.push(o));
  select(key, o.id);
}

// The Paste button: an item copied here, else what the clipboard holds (the browser may ask first).
export async function pasteFromButton() {
  if (!state.pages.length) return;
  let items = null;
  try { items = await navigator.clipboard.read(); } catch { items = null; }
  if (!items) {
    if (itemClip) return pasteItem();
    return toast(t("Press Ctrl+V to paste: the browser does not let the button read the clipboard."), "info", 6000);
  }
  for (const it of items) {
    if (it.types.includes("text/plain") && itemClip && (await (await it.getType("text/plain")).text()) === MARK) return pasteItem();
  }
  for (const it of items) {
    const type = it.types.find((x) => x.startsWith("image/"));
    if (type) return pasteImage(new File([await it.getType(type)], "clip", { type }));
  }
  for (const it of items) {
    if (!it.types.includes("text/plain")) continue;
    const text = await (await it.getType("text/plain")).text();
    if (text.trim()) return pasteText(text);
  }
  if (itemClip) return pasteItem();
  toast(t("The clipboard is empty. Copy a picture or some text first."), "error");
}

/* ---------- pasting what other programs copied ---------- */

async function onPaste(e) {
  if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
  const dt = e.clipboardData;
  if (!dt) return;
  const text = dt.getData("text/plain") || "";
  const file = [...dt.files].find((f) => f.type.startsWith("image/")) || [...dt.items].find((i) => i.kind === "file" && i.type.startsWith("image/"))?.getAsFile() || null;
  if (!state.pages.length || state.view === "welcome") {
    if (!file && !text.trim()) return;
    e.preventDefault();
    return openClip(file, text);
  }
  if (state.view !== "edit") return;
  if (text === MARK && itemClip) { e.preventDefault(); return pasteItem(); }
  if (file) { e.preventDefault(); return pasteImage(file); }
  if (text.trim()) { e.preventDefault(); return pasteText(text); }
}

async function pasteImage(file) {
  try {
    let bytes = await readFile(file);
    if (!["jpeg", "png"].includes(kindOf(file, bytes))) bytes = await normalizeImage(bytes, file.type || "image/png");
    const id = uid();
    const info = await call("registerImage", [id, bytes.slice()]);
    images.set(id, { url: URL.createObjectURL(new Blob([bytes], { type: bytes[0] === 0x89 ? "image/png" : "image/jpeg" })), w: info.w, h: info.h });
    const key = curKey();
    const p = pageByKey(key);
    let w = Math.min(info.w * 0.75, p.w * 0.6), ht = (w * info.h) / info.w;
    if (ht > p.h * 0.6) { ht = p.h * 0.6; w = (ht * info.w) / info.h; }
    const o = { id: uid(), type: "image", image: id, x: (p.w - w) / 2, y: clamp(visibleTop(key) + 36, 0, Math.max(0, p.h - ht)), w, h: ht };
    editObjects(key, t("Paste picture"), (l) => l.push(o));
    select(key, o.id);
    toast(t("Picture pasted. Drag it where you want it."), "ok");
  } catch (err) {
    toast(t("That image could not be read: ") + err.message, "error");
  }
}

// Words wrap to the width of the page; empty lines stay.
function wrap(text, max) {
  const out = [];
  for (const para of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = "";
    for (const word of para.split(/[ \t]+/)) {
      if (line && (line + " " + word).length > max) { out.push(line); line = word; } else line = line ? line + " " + word : word;
    }
    out.push(line);
  }
  return out;
}

function pasteText(text) {
  const key = curKey();
  const p = pageByKey(key);
  const s = state.style.text;
  const lines = wrap(text.trim(), Math.max(20, Math.floor((p.w - 144) / (s.size * 0.5)))).slice(0, 300);
  const o = { id: uid(), type: "text", x: 72, y: clamp(visibleTop(key) + 48, 0, Math.max(0, p.h - s.size * 1.2 * lines.length)), size: s.size, family: s.family, bold: s.bold, color: s.color, text: lines.join("\n") };
  editObjects(key, t("Paste text"), (l) => l.push(o));
  select(key, o.id);
  toast(t("Text pasted. Double-click it to change the words."), "ok");
}

/* ---------- a new PDF from the clipboard ---------- */

const textFile = (text) => new File([text], t("Clipboard text") + ".txt", { type: "text/plain" });

function openClip(file, text) {
  const f = file ? new File([file], t("Clipboard picture") + "." + (file.type.split("/")[1] || "png").replace("jpeg", "jpg"), { type: file.type }) : textFile(text);
  return hooks.openFiles([f], { newTab: state.pages.length > 0 });
}

export async function pdfFromClipboard() {
  let items = null;
  try { items = await navigator.clipboard.read(); } catch { items = null; }
  if (!items) return waitForPaste();
  for (const it of items) {
    const type = it.types.find((x) => x.startsWith("image/"));
    if (type) return openClip(new File([await it.getType(type)], "clip", { type }), "");
  }
  for (const it of items) {
    if (!it.types.includes("text/plain")) continue;
    const text = await (await it.getType("text/plain")).text();
    if (text.trim()) return openClip(null, text);
  }
  toast(t("The clipboard is empty. Copy a picture or some text first."), "error");
}

// Without permission to read the clipboard, Ctrl+V still works.
function waitForPaste() {
  let done = false;
  const onKeyPaste = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const dt = e.clipboardData;
    const file = [...(dt?.files || [])].find((f) => f.type.startsWith("image/")) || null;
    const text = dt?.getData("text/plain") || "";
    if (!file && !text.trim()) return toast(t("The clipboard is empty. Copy a picture or some text first."), "error");
    done = true;
    close();
    openClip(file, text);
  };
  document.addEventListener("paste", onKeyPaste, true);
  const { close } = openDialog({
    title: t("PDF from the clipboard"),
    body: h("p", {}, t("Press Ctrl+V now to make a PDF of the picture or text you copied.")),
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel"))],
    onClose: () => { document.removeEventListener("paste", onKeyPaste, true); if (!done) toast(t("Nothing pasted.")); },
  });
}
