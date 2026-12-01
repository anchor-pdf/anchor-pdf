// SPDX-License-Identifier: AGPL-3.0-or-later
// The fonts used for text you add. The same files are embedded in the PDF, so what you
// see on screen is what you get in the file (kerning and ligatures are off on both sides).

export const FONTS = {
  sans: { family: "AnchorSans", file: "LiberationSans-Regular.ttf" },
  "sans-bold": { family: "AnchorSansBold", file: "LiberationSans-Bold.ttf" },
  serif: { family: "AnchorSerif", file: "LiberationSerif-Regular.ttf" },
  "serif-bold": { family: "AnchorSerifBold", file: "LiberationSerif-Bold.ttf" },
  mono: { family: "AnchorMono", file: "LiberationMono-Regular.ttf" },
  "script-1": { family: "AnchorScript1", file: "DancingScript-Medium.ttf" },
  "script-2": { family: "AnchorScript2", file: "GreatVibes-Regular.ttf" },
  "script-3": { family: "AnchorScript3", file: "Caveat-Medium.ttf" },
};

// What the text tool offers. `bold` says whether a bold cut exists.
export const FAMILIES = [
  { id: "sans", label: "Sans", bold: true },
  { id: "serif", label: "Serif", bold: true },
  { id: "mono", label: "Mono", bold: false },
  { id: "script-3", label: "Handwriting", bold: false },
];

export const fontKey = (family, bold) => (bold && FAMILIES.find((f) => f.id === family)?.bold ? `${family}-bold` : family);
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
