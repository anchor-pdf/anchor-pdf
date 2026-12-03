// SPDX-License-Identifier: AGPL-3.0-or-later
// The PDF worker: owns MuPDF and every open document, so the page never freezes
// while files are opened, rendered or saved.
import * as mupdf from "../vendor/mupdf/mupdf.js";
import { createEngine } from "./engine.js";
import { zipSync } from "../vendor/fflate/fflate.js";
import { buildDocx } from "./docx.js";
import { pagesToSheets, buildXlsx } from "./xlsx.js";
import { buildPptx } from "./pptx.js";
import { compareWords } from "./diff.js";

// The page's security policy does not reach into workers, so the worker guards itself: it only
// fetches from the app's own address. (Fonts and the PDF engine come from there.)
const ownOrigin = self.location.origin;
const realFetch = self.fetch.bind(self);
let blocked = 0;
try { performance.setResourceTimingBufferSize(5000); } catch { /* older browsers keep the default */ }
self.fetch = (input, init) => {
  const href = input instanceof URL ? input.href : typeof input === "string" ? input : input.url;
  const url = new URL(href, self.location.href);
  if (url.origin !== ownOrigin && url.protocol !== "blob:" && url.protocol !== "data:") {
    blocked++;
    return Promise.reject(new Error("Blocked: Anchor PDF only loads its own files"));
  }
  return realFetch(input, init);
};

const fontCache = new Map();
const engine = createEngine(mupdf, {
  async loadFont(file) {
    if (!fontCache.has(file)) {
      const res = await fetch(new URL("../fonts/" + file, import.meta.url));
      if (!res.ok) throw new Error("Could not load font " + file);
      fontCache.set(file, new Uint8Array(await res.arrayBuffer()));
    }
    return fontCache.get(file);
  },
  warn: (m) => console.warn(m),
});

const progress = (id) => (p) => self.postMessage({ id, progress: p });

// Extra jobs built on top of the engine
const jobs = {
  ...engine,

  // Every address this worker has loaded, for the "Nothing leaves your device" panel.
  network() {
    return { urls: performance.getEntriesByType("resource").map((e) => e.name), blocked };
  },

  // Several output files at once, returned as one zip: [{ name, spec }]
  async buildMany(list, id) {
    const files = {};
    let i = 0;
    for (const item of list) {
      const { bytes } = await engine.build(item.spec);
      files[item.name] = bytes;
      progress(id)({ done: ++i, total: list.length });
    }
    return zipSync(files, { level: 0 });
  },

  // Page images as one zip (or one image when a single page is asked for).
  pageImagesZip(src, indexes, format, dpi, quality, base, id) {
    const files = {};
    indexes.forEach((idx, k) => {
      const [bytes] = engine.pageImages(src, [idx], format, dpi, quality);
      files[`${base}-page-${String(k + 1).padStart(3, "0")}.${format}`] = bytes;
      progress(id)({ done: k + 1, total: indexes.length });
    });
    if (indexes.length === 1) return Object.values(files)[0];
    return zipSync(files, { level: 0 });
  },

  // Every picture of the document as a file, in one zip (or the picture itself when there is one).
  imagesZip(src, indexes, base) {
    const list = engine.extractImages(src, indexes);
    if (!list.length) return null;
    if (list.length === 1) return { name: `${base}-${list[0].name}`, bytes: list[0].bytes, count: 1 };
    const files = {};
    for (const it of list) files[`${base}-${it.name}`] = it.bytes;
    return { name: `${base} pictures.zip`, bytes: zipSync(files, { level: 0 }), count: list.length };
  },

  // Word export: rebuilds paragraphs and pictures from the page text.
  docx(src, indexes, id) {
    return buildDocx(engine.docxData(src, indexes, progress(id)));
  },

  // Excel export: tables rebuilt from where the words sit. Returns the file and how much was found.
  xlsx(src, indexes, opts) {
    const sheets = pagesToSheets(engine.words(src, indexes), opts || {});
    const cells = sheets.reduce((n, s) => n + s.rows.reduce((m, r) => m + r.filter(Boolean).length, 0), 0);
    const numbers = sheets.reduce((n, s) => n + s.rows.reduce((m, r) => m + r.filter((c) => c && c.v != null).length, 0), 0);
    return { bytes: buildXlsx(sheets), cells, numbers };
  },

  // PowerPoint export: one slide per page, editable text over a picture of the rest.
  pptx(src, indexes, opts, id) {
    return buildPptx(engine.slidesData(src, indexes, opts?.dpi || 150, progress(id)), { title: opts?.title || "" });
  },

  // Compares the text of two documents word by word.
  compare(a, b) {
    const pa = engine.words(a), pb = engine.words(b);
    const flat = (pages) => pages.flatMap((p) => p.words);
    const result = compareWords(flat(pa), flat(pb));
    return { ...result, pagesA: pa.map((p) => ({ w: p.w, h: p.h, words: p.words.length })), pagesB: pb.map((p) => ({ w: p.w, h: p.h, words: p.words.length })) };
  },
};

self.onmessage = async (e) => {
  const { id, method, args } = e.data;
  try {
    if (!jobs[method]) throw new Error("Unknown method " + method);
    const needsId = ["buildMany", "pageImagesZip", "docx", "pptx"].includes(method);
    const result = await (method === "build" ? engine.build(args[0], progress(id)) : jobs[method](...args, ...(needsId ? [id] : [])));
    const transfer = [];
    const collect = (v) => {
      if (!v) return;
      if (v instanceof Uint8Array || v instanceof Uint8ClampedArray) transfer.push(v.buffer);
      else if (typeof v === "object" && !Array.isArray(v)) Object.values(v).forEach((x) => (x instanceof Uint8Array || x instanceof Uint8ClampedArray) && transfer.push(x.buffer));
    };
    collect(result);
    self.postMessage({ id, result }, [...new Set(transfer)]);
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};

self.postMessage({ ready: true });
