// SPDX-License-Identifier: AGPL-3.0-or-later
// The fonts used for text you add or change. The same files are embedded in the PDF, so what you
// see on screen is what you get in the file (kerning and ligatures are off on both sides).
// The list of fonts lives in fontfiles.js, shared with the PDF engine.
import { FAMILIES as ALL, FONT_TABLE, fontKey, slanted, hasBold, hasItalic } from "./fontfiles.js";

export { fontKey, slanted, hasBold, hasItalic };
export { matchFont } from "./fontmatch.js";

export const FONTS = FONT_TABLE;

// What the text tool offers: id, label, and whether a bold cut exists (italic can always be had, slanted
// where the family has no italic cut; not for the handwriting font)
export const FAMILIES = ALL.map((f) => ({ id: f.id, label: f.label, bold: hasBold(f.id), italic: hasItalic(f.id) }));

export const cssFamily = (key) => `"${(FONTS[key] || FONTS.sans).family}", sans-serif`;

const loading = new Map();
const baselines = new Map();

export function ensureFont(key) {
  const f = FONTS[key] || FONTS.sans;
  if (!loading.has(key)) {
    const face = new FontFace(f.family, `url(${new URL("../fonts/" + f.file, import.meta.url).href})`);
    loading.set(key, face.load().then((ff) => { document.fonts.add(ff); return ff; }));
  }
  return loading.get(key);
}

// Distance from the top of a line box (line-height 1.2) to the baseline, as a fraction of the font size.
export function baselineRatio(key) {
  if (baselines.has(key)) return baselines.get(key);
  const box = document.createElement("div");
  box.style.cssText = `position:absolute;left:-9999px;top:0;font:100px/1.2 ${cssFamily(key)};white-space:pre;font-kerning:none`;
  const marker = document.createElement("span");
  marker.style.cssText = "display:inline-block;width:1px;height:0;vertical-align:baseline";
  box.append("Hg", marker);
  document.body.append(box);
  const r = marker.offsetTop / 100;
  box.remove();
  if (document.fonts.check(`100px ${cssFamily(key)}`)) baselines.set(key, r);
  return r;
}

const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d");
export function measure(key, size, str) {
  ctx.font = `${size}px ${cssFamily(key)}`;
  if ("fontKerning" in ctx) ctx.fontKerning = "none";
  return ctx.measureText(str).width;
}

// CSS for a text object: the font of its family and style, slanted by the browser when the family has
// no italic cut (the saved PDF slants it the same way).
export function textCss(o) {
  const key = fontKey(o.family, o.bold, o.italic);
  return { key, fontFamily: cssFamily(key), fontStyle: slanted(o.family, o.bold, o.italic) ? "italic" : "normal" };
}

// An edited line is saved with the document's own font (when that font has every letter; see engine.js)
// unless another font was picked for it, or it is turned.
export const usesOwnFont = (o) => Boolean(o.own && o.useOwn !== false && !o.angle && o.text);
