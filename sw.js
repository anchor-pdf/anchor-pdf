// SPDX-License-Identifier: AGPL-3.0-or-later
// Offline support: keeps the app's own files in the browser's cache. It never sees your PDFs.
const VERSION = "anchor-pdf-1.23.0";
// The PDF and OCR engines and the fonts (everything in vendor/ and fonts/) change far less often than the app.
// They live in a cache of their own, named after a fingerprint of those files, so an app update does not
// download them again. tests/offline.py checks that the fingerprint matches the files.
const ASSETS = "anchor-pdf-assets-b6faa6ab9125";
const CORE = [
  "./", "index.html", "manifest.webmanifest", "icons/icon-16.png", "icons/icon-32.png", "icons/icon-192.png",
  "src/app.css", "src/theme.js", "src/main.js", "src/state.js", "src/util.js", "src/rpc.js", "src/fonts.js", "src/fontfiles.js", "src/fontmatch.js", "src/fontmetrics.js", "src/viewer.js",
  "src/organize.js", "src/sidebar.js", "src/pagetools.js", "src/fill.js", "src/geom.js", "src/comments.js", "src/numbering.js", "src/formfields.js", "src/xfdf.js", "src/formscan.js", "src/review.js", "src/viewtools.js", "src/bookmarks.js", "src/clipboard.js", "src/links.js", "src/pagesize.js", "src/doctools.js", "src/print.js", "src/recent.js", "src/compare.js", "src/diff.js", "src/xlsx.js", "src/pptx.js", "src/esign.js", "src/safe.js", "src/commands.js", "src/palette.js", "src/sigcheck.js", "src/rating.js",
  "src/einvoice.js",
  "src/typst.js",
  "src/writer.js", "src/i18n.js", "src/locales/nl.js", "src/locales/fr.js", "src/locales/de.js", "src/locales/tr.js", "src/locales/ro.js", "src/locales/es.js", "src/locales/it.js", "src/locales/pl.js", "src/locales/pt.js", "src/pades.js", "src/asn1.js", "src/dialogs.js", "src/export.js", "src/ocr.js", "src/docx.js", "src/engine.js", "src/worker.js",
];
const CORE_ASSETS = [
  "vendor/mupdf/mupdf.js", "vendor/mupdf/mupdf-wasm.js", "vendor/mupdf/mupdf-wasm.wasm", "vendor/fflate/fflate.js",
  "fonts/LiberationSans-Regular.ttf", "fonts/LiberationSans-Bold.ttf",
];
// Loaded only when a feature needs it (the Typst engine and its fonts, about 25 MB): kept across app updates
// in a cache of its own, outside the fingerprint above, so a new Typst build (a new folder, v2) never makes
// everyone fetch MuPDF again, and an update of the app never fetches Typst again.
const LAZY = "anchor-pdf-lazy";
const isLazy = (url) => /\/vendor\/typst\//.test(new URL(url).pathname);
const isAsset = (url) => !isLazy(url) && /\/(vendor|fonts)\//.test(new URL(url).pathname);

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    // An update must never mix old and new files, so it skips the browser's own HTTP cache ("reload").
    // The very first install may use it: the page that registered this worker has just loaded the same files.
    const cache = self.registration.active ? "reload" : "default";
    await (await caches.open(VERSION)).addAll(CORE.map((u) => new Request(u, { cache })));
    const assets = await caches.open(ASSETS);
    const missing = [];
    for (const u of CORE_ASSETS) if (!(await assets.match(u))) missing.push(new Request(u, { cache }));
    await assets.addAll(missing);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== ASSETS && k !== LAZY).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Cache first; anything not cached at install (more fonts, the OCR engine and languages) is kept the first time it is used.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok && res.type === "basic") {
        const copy = res.clone();
        caches.open(isLazy(req.url) ? LAZY : isAsset(req.url) ? ASSETS : VERSION).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() => (req.mode === "navigate" ? caches.match("index.html") : Response.error())))
  );
});
