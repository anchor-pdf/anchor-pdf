// SPDX-License-Identifier: AGPL-3.0-or-later
// Dialogs: download, signature, page numbers, watermark, password, compress, convert, split, about.
import { t, tn, tp, lang } from "./i18n.js";
import { state, emit, images, totalObjects } from "./state.js";
import { call } from "./rpc.js";
import { $, h, icon, toast, openDialog, saveFile, formatBytes, baseName, uid, readFile, kindOf, normalizeImage, clamp } from "./util.js";
import { buildPdf, buildSpec } from "./export.js";
import { ensureFont, cssFamily } from "./fonts.js";
import { startPlacing, scrollToPage } from "./viewer.js";
import { compactRanges, selectedKeys } from "./organize.js";
import { SLOTS, batesNumber, labelFor, dateText } from "./numbering.js";

export const APP_VERSION = "1.23.0";
// where people without a GitHub account can write (help, support, privacy questions)
export const SUPPORT_EMAIL = "support@fairdocks.com";
export const SOURCE_URL = "https://github.com/anchor-pdf/anchor-pdf";
// The commit this copy was built from; the publish workflow fills it in.
export const BUILD = "dev";
export const SOURCE_OF_BUILD = BUILD === "dev" ? SOURCE_URL : `${SOURCE_URL}/tree/${BUILD}`;

// "Report a problem" and "Ask a question" open a ready-made form on GitHub. Only the app version,
// the browser and the system are filled in, never anything from the open PDF.
function environment() {
  const ua = navigator.userAgent;
  const brands = navigator.userAgentData?.brands || [];
  const brand = brands.find((b) => !/not.?a.?brand|chromium/i.test(b.brand));
  const browser = brand ? `${brand.brand} ${brand.version}` : (ua.match(/(Firefox|Edg|Chrome|Version)\/[\d.]+/)?.[0] || "unknown browser").replace("Version/", "Safari ");
  const os = /Windows/.test(ua) ? t("Windows") : /Android/.test(ua) ? t("Android") : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? t("Linux") : t("unknown system");
  const mode = matchMedia("(display-mode: standalone)").matches ? t("installed app") : t("browser tab");
  return t("{browser} on {os}, {mode}", { browser, os, mode });
}
export function feedbackUrl(kind) {
  const q = new URLSearchParams({ template: kind === "bug" ? "bug_report.yml" : "question.yml", version: APP_VERSION, environment: environment() });
  return `${SOURCE_URL}/issues/new?${q}`;
}

/* ---------- busy overlay ---------- */

export function busy(text, fraction = null) {
  const el = $("#busy");
  if (text === false) { el.hidden = true; return; }
  el.hidden = false;
  $("#busyText").textContent = text;
  const pr = $("#busyProgress");
  pr.hidden = fraction == null;
  if (fraction != null) pr.value = fraction;
}

const radio = (name, value, title, desc, checked) =>
  h("label", { class: "option" }, h("input", { type: "radio", name, value, checked }), h("div", {}, h("strong", {}, title), desc ? h("span", {}, desc) : null));

const checkbox = (id, label, checked = false, desc = "") =>
  h("label", { class: "check" }, h("input", { type: "checkbox", id, checked }), h("div", {}, label, desc ? h("div", { class: "muted", style: { fontSize: "calc(13px * var(--text-scale, 1))" } }, desc) : null));

const val = (root, sel) => root.querySelector(sel)?.value;
const checked = (root, name) => root.querySelector(`input[name="${name}"]:checked`)?.value;

/* ---------- download ---------- */

function countTypes() {
  const c = { redact: 0, notes: 0 };
  for (const list of Object.values(state.objects)) for (const o of list || []) {
    if (o.type === "redact") c.redact++;
    if (["highlight", "note", "caret", "textbox", "cloud"].includes(o.type)) c.notes++;
  }
  return c;
}

export function downloadDialog(pages = state.pages, presetName = null) {
  const name = presetName || `${baseName(state.fileName)}.pdf`;
  const handle = pages === state.pages ? state.fileHandle : null;
  const hasForm = pages.some((p) => state.sources.get(p.src)?.hasForm);
  const c = countTypes();
  const files = new Set(pages.map((p) => p.src)).size;
  const bits = [tn(pages.length, "{n} page", "{n} pages")];
  if (files > 1) bits.push(t("from {files} files", { files }));
  const edits = totalObjects();
  if (edits) bits.push(tn(edits, "{n} change", "{n} changes"));
  if (state.settings.pageNumbers) bits.push(t("page numbers"));
  if (state.settings.watermark?.text) bits.push(t("watermark"));
  if (state.settings.background) bits.push(t("background"));
  if (state.settings.security?.userPassword) bits.push(t("password"));
  if (state.settings.security?.restrict) bits.push(t("limits on editing"));
  const ownComments = pages.some((p) => state.sources.get(p.src)?.hasComments);
  const body = h("div", { class: "options" },
    handle ? h("div", { class: "note-box" }, icon("check", 16), " ", ...tp("Save writes into {name} itself. For a separate copy, use Save as or Download a copy.", { name: h("strong", {}, handle.name) })) : null,
    h("label", { class: "row" }, h("span", { class: "muted" }, handle ? t("Name for a copy") : t("File name")), h("input", { type: "text", id: "dlName", value: name, style: { flex: "1" } })),
    h("p", { class: "muted" }, bits.join(" · ")),
    c.redact ? h("div", { class: "warn-box" }, tn(c.redact, "{n} redaction: the text and pictures under the black box will be removed from the file for good. Keep your original if you may need them.", "{n} redactions: the text and pictures under the black boxes will be removed from the file for good. Keep your original if you may need them.")) : null,
    hasForm ? checkbox("dlFlatForms", t("Lock the form"), false, t("Turns filled-in fields into normal page content, so they can no longer be changed.")) : null,
    c.notes || ownComments ? checkbox("dlFlatNotes", t("Merge highlights and comments into the page"), false, t("Other apps will no longer list them as comments.")) : null,
    h("div", { class: "options", role: "radiogroup", "aria-label": t("File size") },
      radio("dlSize", "normal", t("Best quality"), t("Keeps every picture as it is."), true),
      radio("dlSize", "medium", t("Smaller file"), t("Large photos are saved at up to 2000 pixels. Fine for screens and printing."), false),
      radio("dlSize", "strong", t("Smallest file"), t("Photos at up to 1400 pixels, more compression. Good for e-mail."), false)),
  );
  const read = () => {
    let fname = (val(body, "#dlName") || name).trim();
    if (!/\.pdf$/i.test(fname)) fname += ".pdf";
    return { fname, opts: { compress: checked(body, "dlSize"), flattenForms: body.querySelector("#dlFlatForms")?.checked, flattenAnnots: body.querySelector("#dlFlatNotes")?.checked } };
  };
  const download = h("button", { type: "button", class: handle ? "ghost" : "primary", onclick: async () => {
    const { fname, opts } = read();
    close();
    await exportAndSave(fname, opts, pages);
  } }, icon("download", 18), handle ? t("Download a copy") : t("Download"));
  const saveAsBtn = canSaveAs() ? h("button", { type: "button", class: handle ? "secondary" : "secondary", onclick: async () => {
    const { fname, opts } = read();
    close();
    const nh = await saveAs(opts, pages, fname);
    if (nh && pages === state.pages) { state.fileHandle = nh; state.fileName = nh.name; emit("file-handle"); }
  } }, t("Save as…")) : null;
  const saveBtn = handle ? h("button", { type: "button", class: "primary", onclick: async () => {
    const { opts } = read();
    close();
    await saveToHandle(handle, opts, pages);
  } }, icon("check", 18), t("Save")) : null;
  const { close } = openDialog({
    title: handle ? t("Save PDF") : pages === state.pages ? t("Download PDF") : t("Download these pages"),
    body,
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")), download, saveAsBtn, saveBtn].filter(Boolean),
  });
  setTimeout(() => { const i = $("#dlName"); i.focus(); i.setSelectionRange(0, i.value.replace(/\.pdf$/i, "").length); }, 30);
}

export async function exportAndSave(fname, opts = {}, pages = state.pages) {
  try {
    busy(t("Building your PDF…"));
    const t0 = performance.now();
    const { bytes, report } = await buildPdf(opts, pages);
    busy(t("Saving…"));
    await saveFile(fname, bytes);
    busy(false);
    if (pages === state.pages) { state.dirty = false; emit("saved"); }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    toast(t("Saved {fname} ({1}, {secs} s).", { fname, "1": formatBytes(bytes.length), secs }), "ok");
    return { bytes, report };
  } catch (err) {
    busy(false);
    if (err.cancelled) { toast(err.message); return null; }
    console.error(err);
    toast(t("Could not build the PDF: ") + err.message, "error", 8000);
    return null;
  }
}

/* ---------- saving straight into files (Edge and Chrome, in their own window or tab) ---------- */

// Native open and save pickers exist only in Chromium browsers, and only outside embedded frames.
// Under test automation the classic file input is used, because robots cannot click native pickers.
const topLevel = () => { try { return window.self === window.top; } catch { return false; } };
export const canPickFiles = () => typeof window.showOpenFilePicker === "function" && topLevel() && !navigator.webdriver;
export const canSaveAs = () => typeof window.showSaveFilePicker === "function" && topLevel() && !navigator.webdriver;

async function mayWrite(handle) {
  const opts = { mode: "readwrite" };
  if (typeof handle.queryPermission !== "function") return true; // the write itself will tell
  try {
    if ((await handle.queryPermission?.(opts)) === "granted") return true;
    return (await handle.requestPermission?.(opts)) === "granted";
  } catch {
    return false;
  }
}

// Writes the PDF into `handle`. Returns true when it was saved.
export async function saveToHandle(handle, opts = {}, pages = state.pages) {
  if (!(await mayWrite(handle))) {
    toast(t("The browser did not allow saving into that file. Use Download a copy instead."), "error", 8000);
    return false;
  }
  try {
    busy(t("Saving {name}…", { name: handle.name }));
    const t0 = performance.now();
    const { bytes } = await buildPdf(opts, pages);
    const w = await handle.createWritable();
    await w.write(bytes);
    await w.close();
    busy(false);
    if (pages === state.pages) { state.dirty = false; emit("saved"); }
    toast(t("Saved {name} ({1}, {2} s).", { name: handle.name, "1": formatBytes(bytes.length), "2": ((performance.now() - t0) / 1000).toFixed(1) }), "ok");
    return true;
  } catch (err) {
    busy(false);
    console.error(err);
    toast(t("Could not save into {name}: {message}. Your changes are still here; use Download a copy.", { name: handle.name, message: err.message }), "error", 10000);
    return false;
  }
}

// Asks where to save, then saves there. Returns the new file's handle, or null.
export async function saveAs(opts = {}, pages = state.pages, suggestedName = "document.pdf") {
  let handle;
  try {
    handle = await window.showSaveFilePicker({ suggestedName, types: [{ description: t("PDF document"), accept: { "application/pdf": [".pdf"] } }] });
  } catch (err) {
    if (err?.name !== "AbortError") toast(t("Could not choose where to save: ") + err.message, "error");
    return null;
  }
  return (await saveToHandle(handle, opts, pages)) ? handle : null;
}

// Ctrl+S and the Save button: straight into the opened file, after one question when redactions are about to become final.
export function quickSave() {
  const handle = state.fileHandle;
  if (!handle) return downloadDialog();
  const { redact } = countTypes();
  if (!redact) return saveToHandle(handle);
  const { close } = openDialog({
    title: t("Save with the redactions?"),
    body: h("p", {}, tn(redact, "The text and pictures under {n} black box will be removed from {file} for good. Keep a copy of the original if you may need it.", "The text and pictures under {n} black boxes will be removed from {file} for good. Keep a copy of the original if you may need it.", { file: handle.name })),
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "secondary", onclick: () => { close(); downloadDialog(); } }, t("Save a copy instead")),
      h("button", { type: "button", class: "primary", onclick: () => { close(); saveToHandle(handle); } }, t("Save")),
    ],
  });
}

/* ---------- password prompt when opening ---------- */

export function askPassword(name, wrong = false) {
  return new Promise((resolve) => {
    const input = h("input", { type: "password", id: "pw", autocomplete: "off", style: { width: "100%" } });
    let answered = false;
    const ok = () => { answered = true; close(); resolve(input.value); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } });
    const { close } = openDialog({
      title: t("This PDF is password-protected"),
      body: h("div", { class: "options" },
        h("p", {}, ...tp("{name} needs its password to open.", { name: h("strong", {}, name) })),
        wrong ? h("div", { class: "warn-box" }, t("That password did not work. Try again.")) : null,
        input),
      actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Skip this file")), h("button", { type: "button", class: "primary", onclick: ok }, t("Open"))],
      onClose: () => { if (!answered) resolve(null); },
    });
    setTimeout(() => input.focus(), 30);
  });
}

/* ---------- signatures ---------- */

const SIG_KEY = "anchorpdf.signatures";
const loadSigs = () => { try { return JSON.parse(localStorage.getItem(SIG_KEY) || "[]"); } catch { return []; } };
const storeSigs = (list) => { try { localStorage.setItem(SIG_KEY, JSON.stringify(list.slice(0, 6))); return true; } catch { return false; } };

// Crops transparent edges and returns PNG bytes plus size.
function trimCanvas(c, pad = 6) {
  const ctx = c.getContext("2d");
  const { width: w, height: ht } = c;
  const d = ctx.getImageData(0, 0, w, ht).data;
  let x0 = w, y0 = ht, x1 = -1, y1 = -1;
  for (let y = 0; y < ht; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(ht - 1, y1 + pad);
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext("2d").drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

const canvasPng = (c) => new Promise((r) => c.toBlob(async (b) => r(new Uint8Array(await b.arrayBuffer())), "image/png"));

export async function addImageObject(bytes, { widthPt = null, label = "picture" } = {}) {
  const id = uid();
  const info = await call("registerImage", [id, bytes.slice()]);
  const url = URL.createObjectURL(new Blob([bytes], { type: bytes[0] === 0x89 ? "image/png" : "image/jpeg" }));
  images.set(id, { url, w: info.w, h: info.h });
  const w = widthPt || Math.min(info.w * 0.75, 300);
  startPlacing(id, w, (w * info.h) / info.w);
  return id;
}

export function signatureDialog() {
  let tab = "draw";
  let color = "#111111";
  let typedFont = "script-1";
  const saved = loadSigs();
  const panel = h("div", { class: "options" });
  const tabs = h("div", { class: "tabs", role: "tablist" });
  const remember = checkbox("sigRemember", t("Remember this signature on this device"), false, t("Kept only in this browser's storage. Never uploaded."));
  const body = h("div", { class: "options" }, tabs, panel, remember);

  // Draw
  const pad = h("canvas", { class: "sigpad", "aria-label": t("Draw your signature here") });
  let drawn = false;
  const setupPad = () => {
    const r = pad.getBoundingClientRect();
    const s = 2;
    pad.width = Math.round(r.width * s); pad.height = Math.round(r.height * s);
    const ctx = pad.getContext("2d");
    ctx.scale(s, s);
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    let last = null, lastMid = null, lw = 2.6;
    pad.onpointerdown = (e) => {
      pad.setPointerCapture(e.pointerId);
      last = [e.offsetX, e.offsetY]; lastMid = last; drawn = true;
      ctx.strokeStyle = color; ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(last[0], last[1], lw / 2, 0, Math.PI * 2); ctx.fill();
    };
    pad.onpointermove = (e) => {
      if (!last) return;
      const p = [e.offsetX, e.offsetY];
      const mid = [(last[0] + p[0]) / 2, (last[1] + p[1]) / 2];
      const speed = Math.hypot(p[0] - last[0], p[1] - last[1]);
      lw = clamp(lw * 0.7 + clamp(3.4 - speed * 0.08, 1.4, 3.4) * 0.3, 1.4, 3.4);
      ctx.lineWidth = lw;
      ctx.beginPath(); ctx.moveTo(lastMid[0], lastMid[1]); ctx.quadraticCurveTo(last[0], last[1], mid[0], mid[1]); ctx.stroke();
      last = p; lastMid = mid;
    };
    pad.onpointerup = pad.onpointercancel = () => { last = null; };
  };

  // Type
  const nameInput = h("input", { type: "text", placeholder: t("Your name"), style: { width: "100%" } });
  const typedBox = h("div", { class: "sig-typed" });
  const drawTyped = () => {
    const name = nameInput.value.trim() || t("Your name");
    typedBox.replaceChildren(...["script-1", "script-2", "script-3"].map((f) =>
      h("button", { type: "button", "aria-pressed": String(f === typedFont), style: { fontFamily: cssFamily(f), color }, onclick: () => { typedFont = f; drawTyped(); } }, name)));
  };
  nameInput.addEventListener("input", drawTyped);

  // Upload
  let uploaded = null;
  const upInput = h("input", { type: "file", accept: "image/*" });
  const upPreview = h("div", { class: "saved-sigs" });
  const removeBg = checkbox("sigBg", t("Make the white background transparent"), true);
  upInput.addEventListener("change", async () => {
    const f = upInput.files[0];
    if (!f) return;
    uploaded = await readFile(f);
    upPreview.replaceChildren(h("div", { class: "sig" }, h("img", { src: URL.createObjectURL(f), alt: "" })));
  });

  const colors = h("div", { class: "swatches" }, ["#111111", "#1d3fbf", "#0b6b3a"].map((c) =>
    h("button", { type: "button", class: "swatch", style: { background: c }, "aria-label": c === "#111111" ? t("Black") : c === "#1d3fbf" ? t("Blue") : t("Green"), "aria-pressed": String(c === color), onclick: (e) => {
      color = c;
      colors.querySelectorAll(".swatch").forEach((s) => s.setAttribute("aria-pressed", "false"));
      e.currentTarget.setAttribute("aria-pressed", "true");
      drawTyped();
    } })));

  const show = () => {
    tabs.replaceChildren(...[["draw", "Draw"], ["type", "Type"], ["upload", "Upload image"], ...(saved.length ? [["saved", `Saved (${saved.length})`]] : [])].map(([id, label]) =>
      h("button", { type: "button", role: "tab", "aria-selected": String(id === tab), onclick: () => { tab = id; show(); } }, label)));
    if (tab === "draw") {
      panel.replaceChildren(pad, h("div", { class: "row" }, colors, h("button", { type: "button", class: "ghost", onclick: () => { drawn = false; setupPad(); } }, t("Clear"))));
      requestAnimationFrame(setupPad);
    } else if (tab === "type") {
      Promise.all(["script-1", "script-2", "script-3"].map(ensureFont)).then(drawTyped);
      panel.replaceChildren(nameInput, typedBox, h("div", { class: "row" }, colors));
      drawTyped();
      setTimeout(() => nameInput.focus(), 30);
    } else if (tab === "upload") {
      panel.replaceChildren(h("p", { class: "muted" }, t("A photo or scan of your signature on white paper works best.")), upInput, upPreview, removeBg);
    } else {
      panel.replaceChildren(h("p", { class: "muted" }, t("Click one to place it.")), h("div", { class: "saved-sigs" }, saved.map((url, i) =>
        h("div", { class: "sig" },
          h("button", { type: "button", class: "ghost", style: { width: "100%", height: "100%", padding: "0" }, onclick: async () => { close(); const b = await (await fetch(url)).arrayBuffer(); addImageObject(new Uint8Array(b), { widthPt: 160 }); } }, h("img", { src: url, alt: t("Saved signature") })),
          h("button", { type: "button", class: "del", "aria-label": t("Forget this signature"), onclick: () => { saved.splice(i, 1); storeSigs(saved); show(); } }, "✕")))));
    }
  };

  const use = async () => {
    let canvas = null;
    if (tab === "draw") {
      if (!drawn) return toast(t("Draw your signature first."));
      canvas = trimCanvas(pad);
    } else if (tab === "type") {
      const name = nameInput.value.trim();
      if (!name) return toast(t("Type your name first."));
      await ensureFont(typedFont);
      const c = document.createElement("canvas");
      const ctx = c.getContext("2d");
      const size = 120;
      ctx.font = `${size}px ${cssFamily(typedFont)}`;
      c.width = Math.ceil(ctx.measureText(name).width + size); c.height = Math.ceil(size * 1.7);
      ctx.font = `${size}px ${cssFamily(typedFont)}`;
      ctx.fillStyle = color;
      ctx.textBaseline = "middle";
      ctx.fillText(name, size / 2, c.height / 2);
      canvas = trimCanvas(c);
    } else if (tab === "upload") {
      if (!uploaded) return toast(t("Choose an image first."));
      const bmp = await createImageBitmap(new Blob([uploaded]), { imageOrientation: "from-image" });
      const c = document.createElement("canvas");
      const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      if (body.querySelector("#sigBg")?.checked) {
        const img = ctx.getImageData(0, 0, c.width, c.height);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          d[i + 3] = lum > 200 ? 0 : lum > 150 ? Math.round(((200 - lum) / 50) * d[i + 3]) : d[i + 3];
        }
        ctx.putImageData(img, 0, 0);
      }
      canvas = trimCanvas(c, 2) || c;
    }
    if (!canvas) return toast(t("Nothing to place yet."));
    const png = await canvasPng(canvas);
    if (body.querySelector("#sigRemember")?.checked) {
      const url = canvas.toDataURL("image/png");
      if (!storeSigs([url, ...saved])) toast(t("This browser would not store the signature, but you can still use it now."));
    }
    close();
    const ratio = canvas.width / canvas.height;
    addImageObject(png, { widthPt: ratio > 2 ? 170 : 120 });
  };

  const { close } = openDialog({
    panel: "sign",
    title: t("Your signature"),
    body,
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")), h("button", { type: "button", class: "primary", onclick: use }, icon("sign", 18), t("Place on page"))],
  });
  show();
}

export async function pickImage() {
  const input = $("#imagePicker");
  input.value = "";
  input.onchange = async () => {
    const f = input.files[0];
    if (!f) return;
    try {
      let bytes = await readFile(f);
      const kind = kindOf(f, bytes);
      if (!["jpeg", "png"].includes(kind)) bytes = await normalizeImage(bytes, f.type);
      else if (kind === "jpeg") {
        const { jpegOrientation } = await import("./util.js");
        if (jpegOrientation(bytes) !== 1) bytes = await normalizeImage(bytes, f.type);
      }
      await addImageObject(bytes);
    } catch (err) {
      toast(t("That image could not be read: ") + err.message, "error");
    }
  };
  input.click();
}

/* ---------- page numbers ---------- */

// Page numbers, or a header and footer: words in any of six places, with the page number, the number of pages,
// the date, the file name and a Bates number. opts.mode "slots" opens on the header and footer; opts.bates puts
// a Bates number bottom right when no place has words yet.
export function pageNumbersDialog(opts = {}) {
  const cur = state.settings.pageNumbers;
  const blank = Object.fromEntries(SLOTS.map((k) => [k, ""]));
  const s = { mode: "simple", position: "bottom-center", format: "{n}", start: 1, from: 1, size: 10, margin: 28, color: "#000000", dateFmt: "short", ...(cur ? structuredClone(cur) : {}) };
  s.slots = { ...blank, ...(s.slots || {}) };
  s.bates = { prefix: "", start: 1, digits: 6, suffix: "", ...(s.bates || {}) };
  const empty = () => !Object.values(s.slots).some(Boolean);
  if (opts.mode === "slots" || opts.bates) {
    if (s.mode !== "slots" && empty() && cur) s.slots[s.position] = s.format; // the page number comes along
    s.mode = "slots";
  }
  if (opts.bates && !Object.values(s.slots).some((v) => v.includes("{bates}"))) s.slots["bottom-right"] = (s.slots["bottom-right"] ? s.slots["bottom-right"] + " " : "") + "{bates}";
  const original = cur ? structuredClone(cur) : null;
  const preview = () => { state.settings.pageNumbers = structuredClone(s); emit("settings"); };
  const num = (label, obj, key, min, max) => {
    const i = h("input", { type: "number", min, max, value: obj[key] });
    i.addEventListener("input", () => { obj[key] = clamp(Number(i.value) || min, min, max); preview(); example(); });
    return h("label", {}, label, i);
  };
  const POS = { "top-left": t("Top left"), "top-center": t("Top centre"), "top-right": t("Top right"), "bottom-left": t("Bottom left"), "bottom-center": t("Bottom centre"), "bottom-right": t("Bottom right") };

  // the simple page number
  const posGrid = h("div", { class: "seg", style: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }, role: "radiogroup", "aria-label": t("Position") },
    SLOTS.map((p) => h("button", { type: "button", "aria-pressed": String(p === s.position), onclick: (e) => {
      s.position = p;
      posGrid.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
      e.currentTarget.setAttribute("aria-pressed", "true");
      preview();
    } }, POS[p])));
  const pageOf = t("Page {n} of {total}");
  const formats = [["{n}", "1"], ["{n} / {total}", "1 / 12"], [pageOf, t("Page {n} of {total}", { n: 1, total: 12 })], ["- {n} -", "- 1 -"], ["{n}.", "1."]];
  if (!formats.some(([v]) => v === s.format)) formats.push([s.format, s.format.replace(/\{n\}/g, "1").replace(/\{total\}/g, "12")]);
  const fmt = h("select", { "aria-label": t("Format") }, formats.map(([v, l]) => h("option", { value: v, selected: v === s.format }, l)));
  fmt.addEventListener("change", () => { s.format = fmt.value; preview(); });

  // the header and the footer
  let lastSlot = null;
  const inputs = {};
  const slotInput = (slot) => {
    const i = h("input", { type: "text", value: s.slots[slot] || "", "aria-label": POS[slot], spellcheck: "false" });
    i.addEventListener("input", () => { s.slots[slot] = i.value; preview(); });
    i.addEventListener("focus", () => { lastSlot = slot; });
    inputs[slot] = i;
    return i;
  };
  const insert = (tok) => {
    const slot = lastSlot || "bottom-center";
    const i = inputs[slot];
    const a = i.selectionStart ?? i.value.length, b = i.selectionEnd ?? a;
    i.value = i.value.slice(0, a) + tok + i.value.slice(b);
    s.slots[slot] = i.value;
    i.focus();
    i.setSelectionRange(a + tok.length, a + tok.length);
    preview();
  };
  const TOKENS = [["{n}", t("Page number")], ["{total}", t("Number of pages")], ["{date}", t("Date")], ["{file}", t("File name")], ["{bates}", t("Bates number")]];
  const ex = h("span", { class: "muted" });
  const example = () => { ex.textContent = t("Example: {example}", { example: batesNumber(s.bates, 0) }); };
  example();
  const text = (label, obj, key) => {
    const i = h("input", { type: "text", value: obj[key] || "", maxlength: "40" });
    i.addEventListener("input", () => { obj[key] = i.value; preview(); example(); });
    return h("label", {}, label, i);
  };
  const dateSel = h("select", { "aria-label": t("Date") }, ["short", "long", "iso"].map((f) => h("option", { value: f, selected: f === s.dateFmt }, dateText(f))));
  dateSel.addEventListener("change", () => { s.dateFmt = dateSel.value; preview(); });

  const simple = h("div", { class: "options" },
    posGrid,
    h("div", { class: "row" }, h("label", {}, t("Format"), fmt), num(t("Size"), s, "size", 5, 40), num(t("Distance from edge"), s, "margin", 4, 120)),
    h("div", { class: "row" }, num(t("Start counting at"), s, "start", 0, 9999), num(t("First numbered page"), s, "from", 1, state.pages.length)));
  const slots = h("div", { class: "options" },
    h("div", { class: "hf-grid" },
      h("span"), h("span", { class: "muted" }, t("Left")), h("span", { class: "muted" }, t("Centre")), h("span", { class: "muted" }, t("Right")),
      h("span", { class: "muted" }, t("Header")), slotInput("top-left"), slotInput("top-center"), slotInput("top-right"),
      h("span", { class: "muted" }, t("Footer")), slotInput("bottom-left"), slotInput("bottom-center"), slotInput("bottom-right")),
    h("div", { class: "hf-tokens", role: "group", "aria-label": t("Add to the place you clicked") },
      h("span", { class: "muted" }, t("Add to the place you clicked:")),
      TOKENS.map(([tok, label]) => h("button", { type: "button", class: "secondary", onmousedown: (e) => e.preventDefault(), onclick: () => insert(tok) }, label))),
    h("fieldset", { class: "hf-bates" }, h("legend", {}, t("Bates number")),
      h("div", { class: "row" }, text(t("Prefix"), s.bates, "prefix"), num(t("First number"), s.bates, "start", 0, 999999999), num(t("Digits"), s.bates, "digits", 1, 12), text(t("Suffix"), s.bates, "suffix")),
      ex),
    h("div", { class: "row" }, h("label", {}, t("Date"), dateSel), num(t("Size"), s, "size", 5, 40), num(t("Distance from edge"), s, "margin", 4, 120)),
    h("div", { class: "row" }, num(t("Start counting at"), s, "start", 0, 9999), num(t("First numbered page"), s, "from", 1, state.pages.length)));
  const title = () => (s.mode === "slots" ? t("Header & footer") : t("Page numbers"));
  const add = h("button", { type: "button", class: "primary", onclick: () => { done = true; state.dirty = true; close(); emit("settings-changed"); } });
  const body = h("div", { class: "options" });
  const modeSeg = h("span", { class: "seg wide", role: "radiogroup", "aria-label": t("What to add") });
  const show = () => {
    modeSeg.replaceChildren(...[["simple", t("Page numbers")], ["slots", t("Header & footer")]].map(([m, label]) =>
      h("button", { type: "button", "aria-pressed": String(s.mode === m), onclick: () => {
        if (m === "slots" && s.mode !== "slots" && empty()) { s.slots[s.position] = s.format; inputs[s.position].value = s.format; }
        s.mode = m; show(); preview();
      } }, label)));
    body.replaceChildren(h("p", { class: "muted" }, t("You see them on the pages while you change these settings. They are added to the file when you download.")), modeSeg, s.mode === "slots" ? slots : simple);
    add.textContent = s.mode === "slots" ? t("Add header and footer") : t("Add page numbers");
    const hd = document.querySelector("#sidepanel h2");
    if (hd) hd.textContent = title();
  };
  preview();
  let done = false;
  const { close } = openDialog({
    panel: "numbers",
    title: title(),
    body,
    actions: [
      cur ? h("button", { type: "button", class: "ghost danger", onclick: () => { state.settings.pageNumbers = null; emit("settings"); done = true; close(); toast(t("Page numbers removed.")); } }, t("Remove")) : null,
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      add,
    ].filter(Boolean),
    onClose: () => { if (!done) { state.settings.pageNumbers = original; emit("settings"); } },
  });
  show();
}

// Page labels: the numbers PDF readers show in their page box, such as i to iv for the front pages and then
// 1, 2, 3. The pages themselves do not change.
export function pageLabelsDialog() {
  const n = state.pages.length;
  const cur = state.settings.pageLabels;
  let ranges = cur?.length ? structuredClone(cur) : (state.currentPage > 0 ? [{ from: 1, style: "r", prefix: "", start: 1 }, { from: state.currentPage + 1, style: "D", prefix: "", start: 1 }] : [{ from: 1, style: "D", prefix: "", start: 1 }]);
  const STYLES = [["D", "1, 2, 3"], ["r", "i, ii, iii"], ["R", "I, II, III"], ["a", "a, b, c"], ["A", "A, B, C"], ["", t("No number")]];
  const list = h("div", { class: "pl-list" });
  const shown = h("p", { class: "pl-shown" });
  const had = h("p", { class: "muted" });
  const sorted = () => [...ranges].sort((a, b) => a.from - b.from);
  const update = () => {
    const sample = Array.from({ length: Math.min(n, 12) }, (_, i) => `${i + 1}: ${labelFor(sorted(), i) || "–"}`);
    shown.textContent = t("Readers will show: {list}", { list: sample.join(" · ") + (n > 12 ? " …" : "") });
  };
  const render = () => {
    list.replaceChildren(...ranges.map((r, k) => {
      const from = h("input", { type: "number", min: 1, max: n, value: r.from, disabled: k === 0, "aria-label": t("From page") });
      from.addEventListener("input", () => { r.from = clamp(Number(from.value) || 1, 2, n); update(); });
      const style = h("select", { "aria-label": t("Numbers") }, STYLES.map(([v, l]) => h("option", { value: v, selected: v === r.style }, l)));
      style.addEventListener("change", () => { r.style = style.value; update(); });
      const prefix = h("input", { type: "text", value: r.prefix || "", maxlength: "20", "aria-label": t("Prefix") });
      prefix.addEventListener("input", () => { r.prefix = prefix.value; update(); });
      const start = h("input", { type: "number", min: 1, max: 9999, value: r.start || 1, "aria-label": t("Start counting at") });
      start.addEventListener("input", () => { r.start = clamp(Number(start.value) || 1, 1, 9999); update(); });
      return h("div", { class: "pl-row" },
        h("label", {}, t("From page"), from), h("label", {}, t("Numbers"), style), h("label", {}, t("Prefix"), prefix), h("label", {}, t("Start at"), start),
        k > 0 ? h("button", { type: "button", class: "icon ghost danger", title: t("Remove"), "aria-label": t("Remove"), onclick: () => { ranges.splice(k, 1); render(); } }, icon("trash", 16)) : h("span"));
    }));
    update();
  };
  const addRange = h("button", { type: "button", class: "secondary", onclick: () => {
    const last = Math.max(...ranges.map((r) => r.from));
    if (last >= n) return toast(t("Every page already starts a range."));
    ranges.push({ from: Math.min(n, Math.max(last + 1, state.currentPage + 1)), style: "D", prefix: "", start: 1 });
    render();
  } }, icon("plus", 18), t("Add a range"));
  const src = state.pages[0]?.src;
  if (src) call("pageLabels", [src]).then((l) => { if (l.length) had.textContent = t("This file already numbers its pages: {list}", { list: l.slice(0, 8).join(", ") + (l.length > 8 ? " …" : "") }); }).catch(() => {});
  render();
  let done = false;
  const { close } = openDialog({
    panel: "labels",
    title: t("Page labels"),
    body: h("div", { class: "options" },
      h("p", { class: "muted" }, t("PDF readers show these in their page box instead of 1, 2, 3: for example i to iv for the front pages, then 1, 2, 3. The pages themselves do not change.")),
      had, list, addRange, shown),
    actions: [
      cur?.length ? h("button", { type: "button", class: "ghost danger", onclick: () => { state.settings.pageLabels = null; done = true; close(); emit("settings-changed"); } }, t("Remove")) : null,
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: () => { state.settings.pageLabels = sorted().map((r, k) => ({ ...r, from: k === 0 ? 1 : r.from })); state.dirty = true; done = true; close(); emit("settings-changed"); toast(t("Page labels are added to the file when you download.")); } }, t("Save labels")),
    ].filter(Boolean),
  });
}

/* ---------- watermark ---------- */

export function watermarkDialog() {
  const cur = state.settings.watermark;
  const s = { text: t("CONFIDENTIAL"), size: 60, opacity: 0.25, angle: 45, color: "#cc1a1a", ...(cur || {}) };
  const original = cur ? { ...cur } : null;
  const preview = () => { state.settings.watermark = { ...s }; emit("settings"); };
  const text = h("textarea", { rows: 2, style: { width: "100%" } });
  text.value = s.text;
  text.addEventListener("input", () => { s.text = text.value; preview(); });
  const range = (label, key, min, max, step, fmt) => {
    const out = h("span", {}, fmt(s[key]));
    const i = h("input", { type: "range", min, max, step, value: s[key], style: { width: "160px" } });
    i.addEventListener("input", () => { s[key] = Number(i.value); out.textContent = fmt(s[key]); preview(); });
    return h("label", {}, h("span", {}, label, " ", out), i);
  };
  const color = h("input", { type: "color", value: s.color, "aria-label": t("Colour") });
  color.addEventListener("input", () => { s.color = color.value; preview(); });
  ensureFont("sans-bold").then(preview);
  preview();
  let done = false;
  const { close } = openDialog({
    panel: "watermark",
    title: t("Watermark"),
    body: h("div", { class: "options" },
      h("label", { class: "row" }, h("span", { class: "muted" }, t("Text")), text),
      h("div", { class: "row" },
        range(t("Size"), "size", 12, 160, 1, (v) => `${v} pt`),
        range(t("Opacity"), "opacity", 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`),
        range(t("Angle"), "angle", -90, 90, 5, (v) => `${v}°`),
        h("label", {}, t("Colour"), color))),
    actions: [
      cur ? h("button", { type: "button", class: "ghost danger", onclick: () => { state.settings.watermark = null; emit("settings"); done = true; close(); } }, t("Remove")) : null,
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: () => { done = true; state.dirty = true; close(); emit("settings-changed"); } }, t("Add watermark")),
    ].filter(Boolean),
    onClose: () => { if (!done) { state.settings.watermark = original; emit("settings"); } },
  });
}

/* ---------- password ---------- */

export function protectDialog() {
  const cur = state.settings.security;
  const p1 = h("input", { type: "password", autocomplete: "new-password", "aria-label": t("Password"), style: { width: "100%" } });
  const p2 = h("input", { type: "password", autocomplete: "new-password", "aria-label": t("Repeat the password"), style: { width: "100%" } });
  const show = h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => { p1.type = p2.type = e.target.checked ? "text" : "password"; } }), t("Show password"));
  const body = h("div", { class: "options" },
    cur?.userPassword ? h("div", { class: "note-box" }, icon("lock", 16), cur.fromSource ? t(" This file came with a password, and the downloaded copy keeps it.") : t(" The downloaded file will be locked with a password.")) : null,
    h("p", {}, t("Anyone who opens the downloaded PDF will need this password. It is encrypted with AES-256, the strongest PDF encryption.")),
    h("div", { class: "warn-box" }, t("There is no way to recover a forgotten password, not even for us. Store it somewhere safe.")),
    h("label", { class: "row" }, h("span", { class: "muted" }, t("Password")), p1),
    h("label", { class: "row" }, h("span", { class: "muted" }, t("Repeat")), p2),
    show);
  const { close } = openDialog({
    panel: "protect",
    title: cur?.userPassword ? t("Password protection") : t("Protect with a password"),
    body,
    actions: [
      cur?.userPassword ? h("button", { type: "button", class: "ghost danger", onclick: () => {
        // limits on editing stay when only the password to open goes
        state.settings.security = cur.restrict ? { ownerPassword: cur.ownerPassword, permissions: cur.permissions, restrict: cur.restrict } : null;
        state.dirty = true; emit("settings-changed"); close(); toast(t("The downloaded file will have no password."));
      } }, icon("unlock", 18), t("Remove password")) : null,
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: () => {
        if (p1.value.length < 4) return toast(t("Use at least 4 characters (12 or more is much safer)."));
        if (p1.value !== p2.value) return toast(t("The two passwords are not the same."));
        if (cur?.restrict && p1.value === cur.ownerPassword) return toast(t("Use another password than the one that changes the limits, or the limits do not hold."));
        state.settings.security = cur?.restrict ? { userPassword: p1.value, ownerPassword: cur.ownerPassword, permissions: cur.permissions, restrict: cur.restrict } : { userPassword: p1.value, ownerPassword: p1.value };
        state.dirty = true;
        emit("settings-changed");
        close();
        toast(t("Password set. It is applied when you download."), "ok");
      } }, icon("lock", 18), cur?.userPassword ? t("Change password") : t("Set password")),
    ].filter(Boolean),
  });
  setTimeout(() => p1.focus(), 30);
}

/* ---------- compress ---------- */

export function compressDialog() {
  const before = [...new Set(state.pages.map((p) => p.src))].reduce((n, id) => n + (state.sources.get(id)?.size || 0), 0);
  const result = h("div");
  let built = null;
  const body = h("div", { class: "options" },
    h("p", { class: "muted" }, "Most of a PDF's size is usually photos. Anchor PDF shrinks large photos and cleans up the file; text stays sharp."),
    h("div", { class: "options", role: "radiogroup" },
      radio("cmp", "normal", t("Clean up only"), t("Removes unused parts and compresses the structure. No quality loss."), false),
      radio("cmp", "medium", t("Recommended"), t("Photos at up to 2000 pixels, JPEG quality 75."), true),
      radio("cmp", "strong", t("Strongest"), t("Photos at up to 1400 pixels, JPEG quality 60. Best for e-mail."), false),
      radio("cmp", "fit", t("Smaller than a size"), t("For e-mail or an upload form with a limit: tries each level, gentlest first, until it fits."), false)),
    h("label", { class: "field" }, h("span", { class: "muted" }, t("Size limit")),
      h("select", { id: "cmpLimit", onchange: () => { const r = body.querySelector('input[name="cmp"][value="fit"]'); if (r) r.checked = true; } },
        [2, 5, 10, 20].map((mb) => h("option", { value: mb, selected: mb === 5 || null }, t("Smaller than {mb} MB", { mb }))))),
    result);
  const dl = h("button", { type: "button", class: "primary", hidden: true, onclick: async () => {
    const name = `${baseName(state.fileName)} (compressed).pdf`;
    await saveFile(name, built);
    toast(t("Saved {name}.", { name }), "ok");
    close();
  } }, icon("download", 18), t("Download"));
  const go = h("button", { type: "button", class: "secondary", onclick: async () => {
    try {
      busy(t("Compressing…"));
      const level = checked(body, "cmp");
      const limit = level === "fit" ? Number(body.querySelector("#cmpLimit").value) * 1000 * 1000 : 0;
      let bytes = null, report = null;
      for (const l of limit ? ["normal", "medium", "strong", "smaller", "smallest"] : [level]) {
        const out = await buildPdf({ compress: l });
        if (!bytes || out.bytes.length < bytes.length) ({ bytes, report } = out);
        if (!limit || bytes.length <= limit) break;
      }
      busy(false);
      if (limit && bytes.length > limit) toast(t("It could not get under {0} MB: {1} is the smallest it gets with readable text.", { "0": limit / 1e6, "1": formatBytes(bytes.length) }), "error", 8000);
      built = bytes;
      const saved = before ? 1 - bytes.length / before : 0;
      result.replaceChildren(h("div", { class: "result" },
        before ? h("div", {}, h("strong", {}, formatBytes(before)), h("span", {}, "before")) : null,
        h("div", {}, h("strong", {}, formatBytes(bytes.length)), h("span", {}, "after")),
        before ? h("div", {}, h("strong", {}, saved > 0 ? `−${Math.round(saved * 100)}%` : "±0%"), h("span", {}, saved > 0.02 ? "smaller" : t("already compact"))) : null,
      ), report?.changed ? h("p", { class: "muted" }, tn(report.changed, "{n} photo made smaller.", "{n} photos made smaller.")) : null);
      dl.hidden = false;
      go.textContent = t("Try again");
    } catch (err) {
      busy(false);
      toast(t("Compression failed: ") + err.message, "error");
    }
  } }, icon("compress", 18), t("Compress"));
  const { close } = openDialog({ panel: "compress", title: t("Make the file smaller"), body, actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Close")), go, dl] });
}

/* ---------- convert ---------- */

async function withBuilt(fn) {
  const { bytes } = await buildPdf({ noSecurity: true });
  const info = await call("open", [bytes, "export.pdf", "application/pdf"]);
  try { return await fn(info); } finally { call("close", [info.id]); }
}

export function convertDialog({ onImagesToPdf }) {
  const base = baseName(state.fileName);
  const body = h("div", { class: "options" },
    h("div", { class: "options", role: "radiogroup" },
      radio("cv", "docx", t("Word document (.docx)"), t("Keeps the text, its styles and the pictures, so you can edit it in Word. Complex layouts and tables are simplified."), true),
      radio("cv", "xlsx", t("Excel spreadsheet (.xlsx)"), t("Rebuilds tables from the page: rows, columns, amounts as numbers and dates as dates. Best for statements, invoices and price lists."), false),
      radio("cv", "pptx", t("PowerPoint (.pptx)"), "One slide per page. The text becomes editable text boxes in the same place; pictures and drawings stay behind them.", false),
      radio("cv", "png", t("Images (PNG)"), t("One sharp image per page, in a .zip when there are several pages."), false),
      radio("cv", "jpg", t("Images (JPG)"), t("Smaller images, good for photos and sharing."), false),
      radio("cv", "txt", t("Plain text (.txt)"), t("Only the text, for copying into other apps."), false)),
    h("div", { id: "cvXlsxOpts", hidden: true }, checkbox("cvSheetPerPage", t("One sheet per page"), false, t("Otherwise every page goes onto one sheet, one table after the other."))),
    h("div", { class: "row" },
      h("label", {}, t("Image resolution"), h("select", { id: "cvDpi" }, [[96, "96 dpi (screen)"], [150, "150 dpi (good)"], [300, "300 dpi (print)"]].map(([v, l]) => h("option", { value: v, selected: v === 150 }, l)))),
      h("label", {}, t("Pages"), h("select", { id: "cvPages" }, h("option", { value: "all" }, t("All {length} pages", { length: state.pages.length })), h("option", { value: "current" }, t("Only page {0}", { "0": state.currentPage + 1 }))))),
    h("hr", { style: { border: 0, borderTop: "1px solid var(--line)", width: "100%" } }),
    h("div", { class: "row" }, h("span", { class: "muted", style: { flex: 1 } }, t("Want the opposite? Photos and scans become PDF pages as soon as you open them.")), h("button", { type: "button", class: "secondary", onclick: () => { close(); onImagesToPdf(); } }, t("Images to PDF"))));
  body.addEventListener("change", () => { body.querySelector("#cvXlsxOpts").hidden = checked(body, "cv") !== "xlsx"; });
  const go = async () => {
    const kind = checked(body, "cv");
    const dpi = Number(val(body, "#cvDpi"));
    const which = val(body, "#cvPages");
    const perPage = body.querySelector("#cvSheetPerPage")?.checked;
    let doneMsg = t("Done. Check your downloads.");
    close();
    try {
      busy(t("Converting…"), 0);
      await withBuilt(async (info) => {
        const idx = which === "current" ? [state.currentPage] : [...Array(info.pageCount).keys()];
        if (kind === "docx") {
          const bytes = await call("docx", [info.id, idx], { onProgress: (p) => busy(t("Reading page {done} of {total}…", { done: p.done, total: p.total }), p.done / p.total) });
          await saveFile(`${base}.docx`, bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        } else if (kind === "xlsx") {
          busy(t("Finding the tables…"));
          const r = await call("xlsx", [info.id, idx, { oneSheet: !perPage }]);
          if (!r.cells) throw new Error(t("no text was found. If this is a scan, use Searchable (OCR) first"));
          await saveFile(`${base}.xlsx`, r.bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
          doneMsg = t("Saved {base}.xlsx: {cells} cells, {numbers} of them numbers or dates. Check the columns before you rely on them.", { base, cells: r.cells, numbers: r.numbers });
        } else if (kind === "pptx") {
          const bytes = await call("pptx", [info.id, idx, { dpi: Math.max(dpi, 150), title: base }], { onProgress: (p) => busy(t("Slide {done} of {total}…", { done: p.done, total: p.total }), p.done / p.total) });
          await saveFile(`${base}.pptx`, bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
        } else if (kind === "txt") {
          const text = await call("text", [info.id, idx]);
          await saveFile(`${base}.txt`, new TextEncoder().encode(text.replace(/\f/g, "\n")), "text/plain");
        } else {
          const bytes = await call("pageImagesZip", [info.id, idx, kind, dpi, 85, base], { onProgress: (p) => busy(t("Page {done} of {total}…", { done: p.done, total: p.total }), p.done / p.total) });
          const single = idx.length === 1;
          await saveFile(single ? `${base}-page-${idx[0] + 1}.${kind}` : `${base}-${kind}.zip`, bytes, single ? (kind === "png" ? "image/png" : "image/jpeg") : "application/zip");
        }
      });
      busy(false);
      toast(doneMsg, "ok", doneMsg.length > 40 ? 7000 : 4200);
    } catch (err) {
      busy(false);
      toast(t("Conversion failed: ") + err.message, "error");
    }
  };
  const { close } = openDialog({ panel: "convert", title: t("Convert"), body, actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")), h("button", { type: "button", class: "primary", onclick: go }, icon("convert", 18), t("Convert"))] });
}

/* ---------- split ---------- */

function parseRanges(text, max) {
  const groups = [];
  for (const part of text.split(/[,;]+/)) {
    const m = part.trim().match(/^(\d+)\s*(?:-\s*(\d+|end))?$/i);
    if (!m) { if (part.trim()) return null; continue; }
    const a = Number(m[1]), b = m[2] ? (m[2].toLowerCase() === "end" ? max : Number(m[2])) : a;
    if (a < 1 || b > max || a > b) return null;
    groups.push([a, b]);
  }
  return groups.length ? groups : null;
}

export function splitDialog() {
  const n = state.pages.length;
  const sel = selectedKeys();
  const base = baseName(state.fileName);
  const every = h("input", { type: "number", min: 1, max: n, value: Math.max(1, Math.min(2, n)) });
  const ranges = h("input", { type: "text", placeholder: t("for example 1-3, 4, 5-{n}", { n }), style: { width: "100%" } });
  const body = h("div", { class: "options" },
    h("div", { class: "options", role: "radiogroup" },
      radio("sp", "each", t("Every page as its own PDF"), t("{n} files in one .zip", { n }), true),
      radio("sp", "every", t("Every few pages"), null, false),
      radio("sp", "ranges", t("Choose the page ranges"), t("Each range becomes one PDF."), false)),
    h("div", { class: "row" }, h("label", {}, t("Pages per file"), every)),
    h("label", { class: "row" }, h("span", { class: "muted" }, t("Ranges")), ranges),
    sel.length ? h("p", { class: "muted" }, tn(sel.length, "Tip: to save only the selected page, use Extract instead.", "Tip: to save only the {n} selected pages, use Extract instead.")) : null);
  every.addEventListener("focus", () => body.querySelector('input[value="every"]').checked = true);
  ranges.addEventListener("focus", () => body.querySelector('input[value="ranges"]').checked = true);
  const go = async () => {
    const mode = checked(body, "sp");
    let groups;
    if (mode === "each") groups = state.pages.map((_, i) => [i + 1, i + 1]);
    else if (mode === "every") {
      const k = clamp(Number(every.value) || 1, 1, n);
      groups = [];
      for (let i = 1; i <= n; i += k) groups.push([i, Math.min(n, i + k - 1)]);
    } else {
      groups = parseRanges(ranges.value, n);
      if (!groups) return toast(t("Write ranges like 1-3, 5, 7-{n} (pages 1 to {n2}).", { n, n2: n }));
    }
    close();
    try {
      busy(t("Splitting…"), 0);
      const list = [];
      for (const [a, b] of groups) {
        const pages = state.pages.slice(a - 1, b);
        list.push({ name: `${base} (${a === b ? t("page {a}", { a }) : t("pages {a}-{b}", { a, b })}).pdf`, spec: await buildSpec({}, pages) });
      }
      const zip = await call("buildMany", [list], { onProgress: (p) => busy(t("File {done} of {total}…", { done: p.done, total: p.total }), p.done / p.total) });
      await saveFile(`${base} (split).zip`, zip, "application/zip");
      busy(false);
      toast(t("{length} PDFs saved in one .zip file.", { length: list.length }), "ok");
    } catch (err) {
      busy(false);
      toast(t("Split failed: ") + err.message, "error");
    }
  };
  const { close } = openDialog({ panel: "split", title: t("Split into several PDFs"), body, actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")), h("button", { type: "button", class: "primary", onclick: go }, icon("split", 18), t("Split"))] });
}

/* ---------- find and redact ---------- */

export function redactSearchConfirm(count, onYes) {
  const { close } = openDialog({
    title: t("Redact every match?"),
    body: h("div", { class: "options" }, h("p", {}, tn(count, "{n} match will be marked with a black box. When you download, the text under it is removed from the file for good.", "{n} matches will be marked with black boxes. When you download, the text under them is removed from the file for good."))),
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")), h("button", { type: "button", class: "primary", onclick: () => { close(); onYes(); } }, t("Mark them"))],
  });
}

/* ---------- about ---------- */

export function aboutDialog() {
  openDialog({
    title: t("About Anchor PDF"),
    wide: true,
    body: h("div", { class: "options about" },
      h("p", {}, h("strong", {}, t("Anchor PDF {APP_VERSION}", { APP_VERSION })), t(" is a free, open-source PDF editor that runs entirely in your browser.")),
      h("div", { class: "note-box" }, h("strong", {}, t("Your files stay on your device. ")), t("They are opened, changed and saved by this page on your own computer or phone. The page's security policy only lets it load its own files and blocks every connection to other servers. You can check this yourself: open your browser's developer tools, go to the Network tab, and watch nothing leave while you work.")),
      h("dl", {},
        h("dt", {}, t("Version")), h("dd", {}, APP_VERSION, BUILD === "dev" ? null : [" · ", h("a", { href: SOURCE_OF_BUILD, target: "_blank", rel: "noopener" }, t("build {build}", { build: BUILD }))]),
        h("dt", {}, t("Source code")), h("dd", {}, h("a", { href: SOURCE_URL, target: "_blank", rel: "noopener" }, SOURCE_URL)),
        h("dt", {}, t("Problems and ideas")), h("dd", {}, h("a", { href: feedbackUrl("bug"), target: "_blank", rel: "noopener" }, t("Report a problem")), " · ", h("a", { href: feedbackUrl("question"), target: "_blank", rel: "noopener" }, t("Ask a question or suggest an idea")), h("br"), h("span", { class: "muted" }, t("Opens a form on GitHub (free account needed). Please don't attach PDFs with private information.")),
          h("br"), ...t("No GitHub account? E-mail {email}.").split("{email}").flatMap((part, i) => (i ? [h("a", { href: `mailto:${SUPPORT_EMAIL}` }, SUPPORT_EMAIL), part] : [part]))),
        h("dt", {}, t("Licence")), h("dd", {}, "GNU Affero General Public License v3.0 or later (AGPL-3.0). You may use, study, share and change it; changed versions offered to others must share their source too."),
        h("dt", {}, t("PDF engine")), h("dd", {}, t("MuPDF by Artifex Software (AGPL-3.0)")),
        h("dt", {}, t("Text recognition")), h("dd", {}, t("Tesseract and Tesseract.js (Apache-2.0), language data from the Tesseract project (Apache-2.0)")),
        h("dt", {}, t("Fonts")), h("dd", {}, "Liberation fonts by Red Hat (SIL OFL 1.1); Dancing Script, Great Vibes and Caveat (SIL OFL 1.1)"),
        h("dt", {}, t("Zip files")), h("dd", {}, t("fflate (MIT)")),
        h("dt", {}, t("Keyboard")), h("dd", {}, t("Ctrl+K search tools and actions · Ctrl+O open (in a new tab) · Ctrl+Tab next tab · Ctrl+S save (or download) · Ctrl+Shift+S save a copy · Ctrl+P print · Ctrl+F find · Ctrl+Z undo · Ctrl+Shift+Z redo · Page Up/Down and Home/End move through pages · Ctrl+plus/minus zoom · Delete removes the selected item · Esc cancels")))),
    actions: [],
  });
}

/* ---------- document properties ---------- */

const PAPER = [["A3", 297, 420], ["A4", 210, 297], ["A5", 148, 210], [t("Letter"), 216, 279], [t("Legal"), 216, 356]];

function paperName(wmm, hmm) {
  const [a, b] = [Math.min(wmm, hmm), Math.max(wmm, hmm)];
  const hit = PAPER.find(([, x, y]) => Math.abs(a - x) <= 2 && Math.abs(b - y) <= 2);
  return hit ? `${hit[0]}, ${wmm > hmm ? "landscape" : "portrait"}` : "";
}

// PDF dates look like D:20261126101500+01'00'
export function pdfDate(d) {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(d || "");
  if (!m) return d || "";
  const months = [t("Jan"), t("Feb"), t("Mar"), t("Apr"), t("May"), t("Jun"), t("Jul"), t("Aug"), t("Sep"), t("Oct"), t("Nov"), t("Dec")];
  const day = m[3] ? Number(m[3]) + " " : "";
  const month = m[2] ? months[Number(m[2]) - 1] + " " : "";
  return `${day}${month}${m[1]}${m[4] ? `, ${m[4]}:${m[5] || "00"}` : ""}`;
}

export async function propertiesPanel() {
  const used = [...new Set(state.pages.map((p) => p.src))];
  const page = state.pages[state.currentPage] || state.pages[0];
  let pr = {};
  try { pr = await call("props", [page.src]); } catch { pr = {}; }
  const mm = (pt) => Math.round((pt * 25.4) / 72);
  const wmm = mm(page.w), hmm = mm(page.h);
  const size = used.reduce((n, id) => n + (state.sources.get(id)?.size || 0), 0);
  // the word count comes in after the panel opens: on a long document it takes a moment
  const wordsDd = h("dd", { "aria-live": "polite" }, t("Counting…"));
  const charsDd = h("dd", {}, "…");
  const rows = [
    [t("File"), state.fileName],
    [t("Pages"), String(state.pages.length)],
    [t("Page {n} size", { n: state.currentPage + 1 }), `${wmm} × ${hmm} mm${paperName(wmm, hmm) ? ` (${paperName(wmm, hmm)})` : ""}`],
    [t("Words"), wordsDd],
    [t("Characters"), charsDd],
    size ? [t("File size"), formatBytes(size)] : null,
    used.length > 1 ? [t("Made from"), tn(used.length, "{n} file", "{n} files")] : null,
    pr.format ? [t("Format"), pr.format] : null,
    pr.title ? [t("Title"), pr.title] : null,
    pr.author ? [t("Author"), pr.author] : null,
    pr.subject ? [t("Subject"), pr.subject] : null,
    pr.keywords ? [t("Keywords"), pr.keywords] : null,
    pr.creator ? [t("Made with"), pr.creator] : null,
    pr.producer ? [t("PDF made by"), pr.producer] : null,
    pr.created ? [t("Created"), pdfDate(pr.created)] : null,
    pr.modified ? [t("Changed"), pdfDate(pr.modified)] : null,
    [t("Password"), pr.encryption && pr.encryption !== "None" ? `${t("Yes")} (${pr.encryption})` : t("No")],
    [t("Form fields"), used.some((id) => state.sources.get(id)?.hasForm) ? t("Yes") : t("No")],
  ].filter(Boolean);
  const { close } = openDialog({
    panel: "props",
    title: t("Document properties"),
    body: h("div", { class: "options about" }, h("dl", {}, rows.flatMap(([k, v]) => [h("dt", {}, k), v instanceof Node ? v : h("dd", {}, v)])),
      used.length > 1 ? h("p", { class: "muted" }, t("Details shown for the file of page {0}.", { "0": state.currentPage + 1 })) : null),
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Close"))],
  });
  countWords(wordsDd, charsDd, page);
}

// Words and characters of the whole document, and of the page in view.
async function countWords(wordsDd, charsDd, page) {
  const nf = new Intl.NumberFormat(lang);
  const bySrc = new Map();
  for (const p of state.pages) { if (!bySrc.has(p.src)) bySrc.set(p.src, []); bySrc.get(p.src).push(p.index); }
  let words = 0, chars = 0, withSpaces = 0, here = null;
  try {
    for (const [src, idx] of bySrc) {
      const r = await call("textStats", [src, idx]);
      words += r.words; chars += r.chars; withSpaces += r.withSpaces;
    }
    here = await call("textStats", [page.src, [page.index]]);
  } catch {
    wordsDd.textContent = t("Could not be counted.");
    charsDd.textContent = "";
    return;
  }
  if (!wordsDd.isConnected) return;
  if (!words) {
    wordsDd.textContent = t("No text found. A scan? Make it searchable (OCR) first.");
    charsDd.textContent = "0";
    return;
  }
  wordsDd.textContent = t("{n} (this page: {k})", { n: nf.format(words), k: nf.format(here.words) });
  charsDd.textContent = t("{n} with spaces, {k} without", { n: nf.format(withSpaces), k: nf.format(chars) });
}

/* ---------- using Anchor PDF as the computer's PDF viewer ---------- */

// The last step of "Make Anchor PDF my PDF app": what to click in Windows' own Default apps page.
export function defaultAppGuide({ openSettings }) {
  const { close } = openDialog({
    panel: "help",
    title: t("Last step, in Windows Settings"),
    body: h("div", { class: "options help" },
      h("button", { type: "button", class: "primary", onclick: () => openSettings() }, icon("open", 18), t("Open Windows Settings")),
      h("ol", {},
        h("li", {}, t("Your browser asks to open Settings: choose Open.")),
        h("li", {}, t("In the first box, type .pdf.")),
        h("li", {}, t("Click the app shown under it (often Microsoft Edge).")),
        h("li", {}, t("Choose Anchor PDF and confirm."))),
      h("p", { class: "muted" }, t("On Windows 10, scroll down to the link for choosing default apps by file type, then find .pdf.")),
      h("p", { class: "muted" }, t("Anchor PDF not in the list? Install it first: the install icon at the right of the address bar.")),
    ),
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Close"))],
  });
}

export function viewerHelpPanel({ desktopInstall = null, makeDefault = null } = {}) {
  const { close } = openDialog({
    panel: "help",
    title: t("Use it as your PDF viewer"),
    body: h("div", { class: "options help" },
      h("p", {}, t("Anchor PDF can be the app that opens when you double-click a PDF, with every tool at hand.")),
      // Windows lets only the user choose a default app, in its own Settings window: this button takes the shortest way there
      makeDefault ? h("button", { type: "button", class: "primary", onclick: () => { close(); makeDefault(); } }, icon("open", 18), t("Make Anchor PDF my PDF app")) : null,
      makeDefault ? h("p", { class: "muted" }, t("Windows lets only you change a default app, so the last clicks happen in its own Settings window.")) : null,
      h("h3", {}, t("On Windows, with Edge or Chrome")),
      h("ol", {},
        h("li", {}, t("Open Anchor PDF's website in Microsoft Edge (part of Windows) or Google Chrome.")),
        h("li", {}, t("Install it: the install icon at the right of the address bar, or this menu › Install Anchor PDF as an app.")),
        h("li", {}, t("In File Explorer, right-click any PDF › Open with › Choose another app.")),
        h("li", {}, t("Pick Anchor PDF, tick Always, and confirm. The first time, the app asks to open files: choose Allow."))),
      h("p", {}, t("Opened this way, or with the Open button in Edge or Chrome, Save writes your changes straight back into the PDF, like a desktop app. Save as and Download a copy are in the menu.")),
      h("h3", {}, t("Firefox")),
      h("p", {}, t("Firefox can pin Anchor PDF to the taskbar as a web app, but it cannot make a web app open PDF files with a double-click, and it cannot save back into the file you opened: changes are saved as a download. Use Edge for the full desktop experience.")),
      h("h3", {}, t("Claude desktop app")),
      h("p", {}, t("Inside Claude you can install this preview as its own app window. It opens files with the Open button or by drag and drop, and it can print, but it cannot be your default PDF app.")),
      desktopInstall ? h("button", { type: "button", class: "secondary", onclick: () => { close(); desktopInstall(); } }, icon("app", 18), t("Install as an app in Claude")) : null,
      h("div", { class: "note-box" }, t("However you open them, your files stay on your computer: the app has no server to send them to.")),
    ),
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Close"))],
  });
}
