// SPDX-License-Identifier: AGPL-3.0-or-later
// Which of the app's fonts comes closest to a font used in a PDF, for Edit text.
// 1. By name: the open twin with the same letter widths (Carlito for Calibri, Liberation Sans for Arial...).
// 2. Otherwise by the letters on the line: within serif, sans serif or monospaced, the family whose letters
//    add up to the same width as the document's, so the edited line keeps its length.
// Only a guess about the look: when the PDF carries the font itself, the edited line is written with that
// font (engine.js), and this match is what you see while typing.
import { FAMILIES, fontKey } from "./fontfiles.js";
import { WIDTHS } from "./fontmetrics.js";

const TWINS = [
  [/^(couriernew|courier|cousine|liberationmono|nimbusmono|freemono|texgyrecursor)/, "mono"],
  [/^(arialnarrow|helveticanarrow|helveticacondensed|liberationsansnarrow|nimbussansnarrow)/, "sans"],
  [/^(arial|helvetica|arimo|liberationsans|nimbussans|freesans|texgyreheros)/, "sans"],
  [/^(timesnewroman|times|tinos|liberationserif|nimbusroman|freeserif|texgyretermes)/, "serif"],
  [/^(calibri|carlito)/, "carlito"],
  [/^(cambria|caladea)/, "caladea"],
  [/^(georgia|gelasio)/, "gelasio"],
  [/^(segoeui|selawik)/, "selawik"],
  [/^(verdana|tahoma|dejavusans(?!mono)|bitstreamverasans(?!mono))/, "dejavu"],
  [/^(palatino|bookantiqua|texgyrepagella|pagella|urwpalladio|p052)/, "pagella"],
  [/^(bookman|texgyrebonum|bonum|urwbookman)/, "bonum"],
  [/^(centuryschoolbook|newcenturyschlbk|ncsr|texgyreschola|schola|c059)/, "schola"],
  [/^(centurygothic|avantgarde|itcavantgarde|texgyreadventor|adventor|urwgothic)/, "adventor"],
  [/^(ebgaramond|garamond|adobegaramond|stempelgaramond|itcgaramond|monotypegaramond)/, "garamond"],
  [/^roboto(?!mono|slab|condensed|flex|serif)/, "roboto"],
  [/^opensans/, "opensans"],
  [/^lato/, "lato"],
  [/^inter(?!state)/, "inter"],
  [/^montserrat/, "montserrat"],
];

const MONO = /mono|code|courier|consol|typewriter|fixed|cmtt|sftt|lmmono|menlo|monaco|andale|inconsolata/;
const SANS = /sans|grotesk|grotesque|gothic|helvet|arial|avenir|futura|gill|frutiger|univers|myriad|segoe|verdana|tahoma|trebuchet|calibri|candara|corbel|franklin|din|proxima|gotham|nunito|poppins|raleway|ubuntu|fira|aptos|lexend|manrope|rubik|karla|mulish|barlow|heebo|oswald|cmss|lmsans|sfss|sourcesans|notosans|ibmplexsans|worksans|publicsans|museo|bahnschrift|leelawadee|nirmala/;
const SERIF = /serif|roman|times|garamond|georgia|baskerville|bodoni|caslon|palatino|antiqua|minion|merriweather|playfair|lora|crimson|charter|cambria|century|didot|cheltenham|clarendon|rockwell|slab|sabon|utopia|janson|perpetua|constantia|sylfaen|bembo|goudy|plantin|tiempos|spectral|cormorant|cmr|cmbx|cmti|cmsl|lmroman|sfrm|sfbx|sfti|bookman|optima|cochin|hoefler|kepler|literata|alegreya|gentium|libertine|vollkorn|scala|warnock/;

const CLASS = {
  mono: ["mono"],
  sans: ["sans", "carlito", "selawik", "dejavu", "adventor", "roboto", "opensans", "lato", "inter", "montserrat"],
  serif: ["serif", "caladea", "gelasio", "pagella", "bonum", "schola", "garamond"],
};

// "ABCDEF+Calibri-BoldItalic" -> "calibribolditalic"
export function plainName(name) {
  return String(name || "").replace(/^[A-Z]{6}\+/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function styleOf(name, flags = {}) {
  const raw = String(name || "").replace(/^[A-Z]{6}\+/, "");
  const n = raw.toLowerCase();
  const bold = Boolean(flags.bold) || /bold|black|heavy|semibold|demi|extrabold|ultrabold|cmbx|sfbx/.test(n);
  const italic = Boolean(flags.italic) || /italic|oblique|slanted|inclined|cmti|cmsl|sfti|sfsl/.test(n) || /[-,](bold|semibold|medium|light|black)?(it|ita|obl)$/i.test(raw);
  return { bold, italic };
}

// Width of the letters (no spaces) of str in a font key, in thousandths of the font size.
function lettersWidth(key, str) {
  const w = WIDTHS[key];
  if (!w) return 0;
  const avg = w[78 - 32]; // "N": a middle-wide letter for characters outside 32..126
  let sum = 0;
  for (const ch of str) {
    if (/\s/.test(ch)) continue;
    const c = ch.codePointAt(0);
    sum += c > 32 && c < 127 ? w[c - 32] : /[a-zß-ÿ]/.test(ch) ? w[110 - 32] : avg;
  }
  return sum;
}

// info: { name, bold, italic, mono, serifFlag (from the PDF's font flags: true, false or null),
//         fixedFlag, text (the line), width (sum of the line's letter widths, page units), size }
// Returns { family, bold, italic, how: "name" | "width" | "class" }.
export function matchFont(info) {
  const plain = plainName(info.name);
  const { bold, italic } = styleOf(info.name, info);
  for (const [re, family] of TWINS) if (re.test(plain)) return { family, bold, italic, how: "name" };
  let cls;
  if (info.mono || info.fixedFlag || MONO.test(plain)) cls = "mono";
  else if (SANS.test(plain)) cls = "sans";
  else if (SERIF.test(plain)) cls = "serif";
  else cls = info.serifFlag ? "serif" : "sans";
  const letters = String(info.text || "").replace(/\s/g, "");
  if (cls === "mono" || !(info.width > 0) || !(info.size > 0) || letters.length < 3) return { family: CLASS[cls][0], bold, italic, how: "class" };
  let best = null;
  for (const family of CLASS[cls]) {
    const predicted = (lettersWidth(fontKey(family, bold, italic), letters) * info.size) / 1000;
    if (!(predicted > 0)) continue;
    const off = Math.abs(Math.log(info.width / predicted));
    if (!best || off < best.off - 1e-9) best = { family, off };
  }
  return { family: best ? best.family : CLASS[cls][0], bold, italic, how: "width" };
}

export const TEXT_FAMILIES = FAMILIES.filter((f) => !f.script).map((f) => f.id);
