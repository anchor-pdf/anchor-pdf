// SPDX-License-Identifier: AGPL-3.0-or-later
// Page numbers, header and footer, Bates numbers and page labels: the words each page gets, worked out the
// same way for the preview on screen and for the file.

import { lang, LOCALES } from "./i18n.js";

// Today's date for the page: short (03/12/2026), long (3 December 2026) or ISO (2026-12-03), in the app's language.
export function dateText(fmt = "short", when = new Date()) {
  const loc = LOCALES[lang] || "en-GB";
  if (fmt === "iso") return when.toISOString().slice(0, 10);
  if (fmt === "long") return new Intl.DateTimeFormat(loc, { day: "numeric", month: "long", year: "numeric" }).format(when);
  return new Intl.DateTimeFormat(loc, { day: "2-digit", month: "2-digit", year: "numeric" }).format(when);
}

// The six places on a page, as "vertical-horizontal".
export const SLOTS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];

// What goes where: the simple page number is one place with one format; header and footer use all six.
export function slotTexts(pn) {
  if (!pn) return {};
  if (pn.mode === "slots") return { ...(pn.slots || {}) };
  return { [pn.position || "bottom-center"]: pn.format || "{n}" };
}

// A Bates number: prefix, the number with leading zeros, suffix (ACME000001).
export function batesNumber(b, k = 0) {
  const digits = Math.min(12, Math.max(1, Number(b?.digits) || 6));
  const n = Math.max(0, (Number.isFinite(Number(b?.start)) ? Number(b.start) : 1) + k);
  return (b?.prefix || "") + String(n).padStart(digits, "0") + (b?.suffix || "");
}

const fill = (s, vars) => s.replace(/\{(n|total|date|file|bates)\}/g, (m, k) => String(vars[k] ?? m));

// The words of every place on page `i` (0-based) of `total` pages, or null when the page is not numbered.
// ctx: { date, file } as they should read.
export function textsForPage(pn, i, total, ctx = {}) {
  if (!pn) return null;
  const first = Math.max(1, pn.from || 1);
  if (i + 1 < first) return null;
  const k = i - (first - 1);
  const start = Number.isFinite(Number(pn.start)) ? Number(pn.start) : 1;
  const shown = pn.countFrom === "all" ? total : total - (first - 1) + start - 1;
  const vars = { n: start + k, total: shown, date: ctx.date ?? "", file: ctx.file ?? "", bates: batesNumber(pn.bates, k) };
  const out = {};
  for (const [slot, text] of Object.entries(slotTexts(pn))) if (text && SLOTS.includes(slot)) out[slot] = fill(String(text), vars);
  return Object.keys(out).length ? out : null;
}

/* ---------- page labels: what PDF readers show in their page box ---------- */

// style: D 1 2 3, r i ii iii, R I II III, a a b c, A A B C, "" no number (the prefix only)
export const LABEL_STYLES = ["D", "r", "R", "a", "A", ""];

const roman = (n) => {
  let out = "";
  for (const [v, s] of [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]]) while (n >= v) { out += s; n -= v; }
  return out;
};
// a, b … z, aa, bb … (the PDF way)
const letters = (n) => String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);

function number(style, n) {
  if (style === "D") return String(n);
  if (style === "r") return roman(n);
  if (style === "R") return roman(n).toUpperCase();
  if (style === "a") return letters(n);
  if (style === "A") return letters(n).toUpperCase();
  return "";
}

// The label of page i (0-based) under ranges [{ from (1-based), style, prefix, start }]; "" without a range.
export function labelFor(ranges, i) {
  let r = null;
  for (const x of ranges || []) if (x.from - 1 <= i && (!r || x.from > r.from)) r = x;
  if (!r) return "";
  return (r.prefix || "") + number(r.style, (r.start || 1) + (i - (r.from - 1)));
}
