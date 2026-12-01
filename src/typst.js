// SPDX-License-Identifier: AGPL-3.0-or-later
// Typst, compiled to WebAssembly (typst-engine/ in this repository), turns Typst markup into a PDF on the
// device. It is loaded only when a feature needs it (about 10 MB with its fonts, kept by the service worker afterwards).
// Typst writes tagged PDF by default; "ua-1" asks for PDF/UA-1 and "a-3b" for PDF/A-3b (archiving,
// files may be attached inside).

import { t } from "./i18n.js";

const FONTS = ["Carlito-Regular.ttf", "Carlito-Bold.ttf", "Carlito-Italic.ttf", "Carlito-BoldItalic.ttf",
  "Caladea-Regular.ttf", "Caladea-Bold.ttf", "Caladea-Italic.ttf", "Caladea-BoldItalic.ttf"];
let ready = null;

export function typstEngine() {
  if (!ready) {
    ready = (async () => {
      const mod = await import("../vendor/typst/v1/anchor_typst.js");
      await mod.default({ module_or_path: new URL("../vendor/typst/v1/anchor_typst_bg.wasm", import.meta.url) });
      const engine = new mod.Engine();
      const fonts = await Promise.all(FONTS.map(async (f) => {
        const res = await fetch(new URL(`../vendor/typst/fonts/${f}`, import.meta.url));
        if (!res.ok) throw new Error(`font ${f}: ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      }));
      for (const f of fonts) engine.add_font(f);
      return engine;
    })().catch((e) => {
      ready = null;
      console.warn("Typst engine:", e);
      throw new Error(t("The PDF engine could not be downloaded. It is needed once (about 10 MB) and then works offline: connect to the internet and try again."));
    });
  }
  return ready;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// source: Typst markup; files: { "/path": Uint8Array }; standards: "", "ua-1", "a-3b,ua-1", ...
// Throws an Error whose message lists Typst's problems, one per line.
export async function typstPdf(source, files = {}, standards = "") {
  const engine = await typstEngine();
  engine.clear_files();
  for (const [path, data] of Object.entries(files)) engine.add_file(path, data);
  try {
    return engine.pdf(source, standards, today());
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e?.message || String(e));
  } finally {
    engine.clear_files();
  }
}
