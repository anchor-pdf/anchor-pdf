// SPDX-License-Identifier: AGPL-3.0-or-later
// Every font the app writes with, shared by the page (fonts.js) and the PDF engine (engine.js), so the
// screen and the saved file use the same files. Most families are open "twins" of the fonts that documents
// are usually made with: the same letter widths (metric-compatible), so an edited line keeps its length.

const TYPST = "../vendor/typst/fonts/"; // Carlito and Caladea also serve Write a document: one copy of each

// files: regular, bold, italic, bold italic (null: that cut does not exist; italic is then drawn slanted)
export const FAMILIES = [
  { id: "sans", label: "Sans (Arial)", like: "Arial, Helvetica", files: ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf", "LiberationSans-BoldItalic.ttf"] },
  { id: "serif", label: "Serif (Times)", like: "Times New Roman", files: ["LiberationSerif-Regular.ttf", "LiberationSerif-Bold.ttf", "LiberationSerif-Italic.ttf", "LiberationSerif-BoldItalic.ttf"] },
  { id: "mono", label: "Mono (Courier)", like: "Courier New", files: ["LiberationMono-Regular.ttf", "LiberationMono-Bold.ttf", "LiberationMono-Italic.ttf", "LiberationMono-BoldItalic.ttf"] },
  { id: "carlito", label: "Carlito (Calibri)", like: "Calibri", files: [TYPST + "Carlito-Regular.ttf", TYPST + "Carlito-Bold.ttf", TYPST + "Carlito-Italic.ttf", TYPST + "Carlito-BoldItalic.ttf"] },
  { id: "caladea", label: "Caladea (Cambria)", like: "Cambria", files: [TYPST + "Caladea-Regular.ttf", TYPST + "Caladea-Bold.ttf", TYPST + "Caladea-Italic.ttf", TYPST + "Caladea-BoldItalic.ttf"] },
  { id: "gelasio", label: "Gelasio (Georgia)", like: "Georgia", files: ["Gelasio-Regular.ttf", "Gelasio-Bold.ttf", "Gelasio-Italic.ttf", "Gelasio-BoldItalic.ttf"] },
  { id: "selawik", label: "Selawik (Segoe UI)", like: "Segoe UI", files: ["Selawik-Regular.ttf", "Selawik-Bold.ttf", null, null] },
  { id: "dejavu", label: "DejaVu Sans (Verdana)", like: "Verdana, Tahoma", files: ["DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans-Oblique.ttf", "DejaVuSans-BoldOblique.ttf"] },
  { id: "pagella", label: "Pagella (Palatino)", like: "Palatino, Book Antiqua", files: ["texgyrepagella-regular.otf", "texgyrepagella-bold.otf", "texgyrepagella-italic.otf", "texgyrepagella-bolditalic.otf"] },
  { id: "bonum", label: "Bonum (Bookman)", like: "Bookman Old Style", files: ["texgyrebonum-regular.otf", "texgyrebonum-bold.otf", "texgyrebonum-italic.otf", "texgyrebonum-bolditalic.otf"] },
  { id: "schola", label: "Schola (Century Schoolbook)", like: "Century Schoolbook", files: ["texgyreschola-regular.otf", "texgyreschola-bold.otf", "texgyreschola-italic.otf", "texgyreschola-bolditalic.otf"] },
  { id: "adventor", label: "Adventor (Century Gothic)", like: "Century Gothic, Avant Garde", files: ["texgyreadventor-regular.otf", "texgyreadventor-bold.otf", "texgyreadventor-italic.otf", "texgyreadventor-bolditalic.otf"] },
  { id: "garamond", label: "EB Garamond (Garamond)", like: "Garamond", files: ["EBGaramond-Regular.ttf", "EBGaramond-Bold.ttf", "EBGaramond-Italic.ttf", "EBGaramond-BoldItalic.ttf"] },
  { id: "roboto", label: "Roboto", like: "Roboto", files: ["Roboto-Regular.ttf", "Roboto-Bold.ttf", "Roboto-Italic.ttf", "Roboto-BoldItalic.ttf"] },
  { id: "opensans", label: "Open Sans", like: "Open Sans", files: ["OpenSans-Regular.ttf", "OpenSans-Bold.ttf", "OpenSans-Italic.ttf", "OpenSans-BoldItalic.ttf"] },
  { id: "lato", label: "Lato", like: "Lato", files: ["Lato-Regular.ttf", "Lato-Bold.ttf", "Lato-Italic.ttf", "Lato-BoldItalic.ttf"] },
  { id: "inter", label: "Inter", like: "Inter", files: ["Inter-Regular.ttf", "Inter-Bold.ttf", "Inter-Italic.ttf", "Inter-BoldItalic.ttf"] },
  { id: "montserrat", label: "Montserrat", like: "Montserrat", files: ["Montserrat-Regular.ttf", "Montserrat-Bold.ttf", "Montserrat-Italic.ttf", "Montserrat-BoldItalic.ttf"] },
  { id: "script-3", label: "Handwriting", like: "", files: ["Caveat-Medium.ttf", null, null, null], script: true },
];

// Typed signatures only
const SIGNATURE_FONTS = { "script-1": "DancingScript-Medium.ttf", "script-2": "GreatVibes-Regular.ttf" };

const CUTS = ["", "-bold", "-italic", "-bolditalic"];
const cssName = (key) => "Anchor" + key.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");

// key -> { family (the CSS name it is loaded under), file (relative to fonts/) }
export const FONT_TABLE = {};
for (const f of FAMILIES) f.files.forEach((file, i) => { if (file) FONT_TABLE[f.id + CUTS[i]] = { family: cssName(f.id + CUTS[i]), file }; });
for (const [key, file] of Object.entries(SIGNATURE_FONTS)) FONT_TABLE[key] = { family: cssName(key), file };

export const familyOf = (id) => FAMILIES.find((f) => f.id === id) || FAMILIES[0];

// The font key for a family and style: the cut asked for, else the nearest one that exists
// (bold italic without its own cut becomes bold, drawn slanted).
export function fontKey(family, bold, italic) {
  const f = familyOf(family);
  const want = (bold ? 1 : 0) + (italic ? 2 : 0);
  for (const i of [want, want & 1, 0]) if (f.files[i]) return f.id + CUTS[i];
  return f.id;
}

// True when italic is asked for but the family has no italic cut: the text is then slanted (on screen
// the browser does the same with font-style: italic).
export const slanted = (family, bold, italic) => Boolean(italic) && !/italic$/.test(fontKey(family, bold, italic));
export const hasBold = (family) => Boolean(familyOf(family).files[1]);
export const hasItalic = (family) => !familyOf(family).script;
