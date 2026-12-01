// SPDX-License-Identifier: AGPL-3.0-or-later
// "Make searchable": reads scanned pages with Tesseract (on this device) and adds an
// invisible text layer, so you can search, select and copy the words.
import { t, tn } from "./i18n.js";
import { state, emit } from "./state.js";
import { call } from "./rpc.js";
import { h, icon, toast, openDialog } from "./util.js";
import { busy } from "./dialogs.js";

const LANGS = [
  ["eng", t("English")], ["nld", t("Nederlands")], ["fra", t("Français")], ["deu", t("Deutsch")], ["tur", t("Türkçe")], ["ron", t("Română")],
];

function guessLangs() {
  const map = { nl: "nld", fr: "fra", de: "deu", tr: "tur", ro: "ron" };
  const out = new Set(["eng"]);
  for (const l of navigator.languages || []) { const k = map[l.slice(0, 2)]; if (k) out.add(k); }
  return out;
}

async function pagesWithoutText() {
  const out = [];
  for (const p of state.pages) {
    const t = await call("text", [p.src, [p.index]]);
    if (t.replace(/\s+/g, "").length < 20) out.push(p);
  }
  return out;
}

export async function ocrDialog() {
  busy(t("Checking which pages are scans…"));
  let empty;
  try { empty = await pagesWithoutText(); } finally { busy(false); }
  const chosen = guessLangs();
  const langs = h("div", { class: "langs" }, LANGS.map(([code, label]) =>
    h("label", { class: "check" }, h("input", { type: "checkbox", value: code, checked: chosen.has(code) }), label)));
  const radio = (value, title, desc, checked) => h("label", { class: "option" }, h("input", { type: "radio", name: "ocrPages", value, checked }), h("div", {}, h("strong", {}, title), h("span", {}, desc)));
  const body = h("div", { class: "options" },
    h("p", {}, t("Scanned pages are only pictures of text. This reads the words on your device and adds them invisibly, so you can search, select and copy them. The page looks exactly the same.")),
    h("div", {}, h("strong", {}, t("Languages in the document")), langs),
    h("div", { class: "options", role: "radiogroup" },
      radio("empty", t("Pages without text ({length})", { length: empty.length }), empty.length ? t("Pages that already have text are skipped.") : t("Every page already has text."), empty.length > 0),
      radio("current", t("Only page {0}", { "0": state.currentPage + 1 }), "", false),
      radio("all", t("All {length} pages", { length: state.pages.length }), t("Also re-reads pages that already have some text."), empty.length === 0)),
    h("p", { class: "muted" }, "Takes about 2 to 8 seconds per page. Works best on straight, clear scans of printed text; handwriting is usually not recognised."));
  const go = async () => {
    const codes = [...langs.querySelectorAll("input:checked")].map((i) => i.value);
    if (!codes.length) return toast(t("Pick at least one language."));
    const which = body.querySelector('input[name="ocrPages"]:checked').value;
    const pages = which === "empty" ? empty : which === "current" ? [state.pages[state.currentPage]] : state.pages;
    if (!pages.length) return toast(t("There are no pages to read."));
    close();
    await runOcr(pages, codes);
  };
  const { close } = openDialog({ panel: "ocr", title: t("Make scanned pages searchable"), body, actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")), h("button", { type: "button", class: "primary", onclick: go }, icon("ocr", 18), t("Read the text"))] });
}

let cancelled = false;

async function runOcr(pages, codes) {
  cancelled = false;
  busy(t("Loading the text reader…"), 0);
  const cancelBtn = h("button", { class: "ghost", style: { marginTop: "4px" }, onclick: () => { cancelled = true; cancelBtn.textContent = t("Stopping…"); } }, t("Stop"));
  document.querySelector(".busy-card").append(cancelBtn);
  let worker;
  let current = 0;
  try {
    const mod = await import("../vendor/tesseract/tesseract.esm.min.js");
    const createWorker = mod.createWorker || mod.default?.createWorker;
    const base = new URL("../vendor/tesseract/", import.meta.url).href;
    worker = await createWorker(codes, 1, {
      workerPath: base + "worker.min.js",
      corePath: base + "core",
      langPath: base + "lang",
      workerBlobURL: false,
      cacheMethod: "none",
      gzip: true,
      logger: (m) => {
        if (m.status === "recognizing text") busy(t("Reading page {current} of {length}…", { current, length: pages.length }), (current - 1 + m.progress) / pages.length);
      },
    });
    let words = 0;
    for (const p of pages) {
      if (cancelled) break;
      current++;
      busy(t("Reading page {current} of {length}…", { current, length: pages.length }), (current - 1) / pages.length);
      const scale = Math.min(300 / 72, 4200 / Math.max(p.w, p.h)); // about 300 dpi, capped for huge pages
      const img = await call("renderPng", [p.src, p.index, scale]);
      const { data } = await worker.recognize(img.png, {}, { blocks: true, text: false });
      const list = [];
      for (const block of data.blocks || []) for (const para of block.paragraphs || []) for (const line of para.lines || []) {
        const bl = line.baseline;
        for (const w of line.words || []) {
          if (!w.text?.trim() || w.confidence < 20) continue;
          let baseline = null;
          if (bl && bl.has_baseline !== false && bl.x1 !== bl.x0) {
            const cx = (w.bbox.x0 + w.bbox.x1) / 2;
            baseline = bl.y0 + ((bl.y1 - bl.y0) * (cx - bl.x0)) / (bl.x1 - bl.x0);
            if (baseline < w.bbox.y0 || baseline > w.bbox.y1 + 2) baseline = null;
          }
          list.push({ text: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, baseline });
        }
      }
      const r = await call("addTextLayer", [p.src, p.index, list, img.width, img.height]);
      words += r.words;
      emit("invalidate", p.key);
    }
    busy(false);
    state.dirty = true;
    const done = cancelled ? current - 1 : current;
    toast(words ? tn(done, "Done: {words} words found on {n} page. You can now search (Ctrl+F), copy them, and change a line with Edit text.", "Done: {words} words found on {n} pages. You can now search (Ctrl+F), copy them, and change a line with Edit text.", { words }) : t("No text was found. Is the scan clear and in one of the chosen languages?"), words ? "ok" : "info", 7000);
    if (words) emit("ocr-done");
  } catch (err) {
    busy(false);
    console.error(err);
    toast(t("Text recognition failed: ") + err.message, "error", 8000);
  } finally {
    cancelBtn.remove();
    try { await worker?.terminate(); } catch { /* already gone */ }
  }
}
