// SPDX-License-Identifier: AGPL-3.0-or-later
// Interface languages. The English text is the key; each language file in locales/ maps it to its
// translation, and anything not translated yet shows in English. Plural texts are keyed "one|other"
// (the two English forms) and hold the forms a language needs (one, few, many, other: Intl.PluralRules).
const ALL = [
  ["en", "English"], ["nl", "Nederlands"], ["fr", "Français"], ["de", "Deutsch"], ["tr", "Türkçe"],
  ["ro", "Română"], ["es", "Español"], ["it", "Italiano"], ["pl", "Polski"], ["pt", "Português"],
];
// The languages offered: only those whose translation is complete.
const SHIPPED = ["en", "nl", "tr", "fr", "de", "ro", "es", "it", "pl", "pt"];
export const LANGS = ALL.filter(([k]) => SHIPPED.includes(k));
// the locale for dates and numbers: English as in the EU (1 December 2026), the Belgian forms of Dutch, French and German
export const LOCALES = { en: "en-GB", nl: "nl-BE", fr: "fr-BE", de: "de-BE", tr: "tr-TR", ro: "ro-RO", es: "es-ES", it: "it-IT", pl: "pl-PL", pt: "pt-PT" };
const KEY = "anchor-pdf:lang";
// The Portuguese texts follow Portugal (plural of 0, words such as "ficheiro").
const REGION = { pt: "pt-PT" };
let dict = {};
export let lang = "en";

export function chosenLang() {
  try { return localStorage.getItem(KEY) || "auto"; } catch { return "auto"; }
}
function deviceLang() {
  for (const l of navigator.languages || [navigator.language || "en"]) {
    const c = String(l).slice(0, 2).toLowerCase();
    if (LANGS.some(([k]) => k === c)) return c;
  }
  return "en";
}
// The page language, read before anything is drawn (modules that import this one wait for it).
async function load() {
  const c = chosenLang();
  lang = c === "auto" || !LANGS.some(([k]) => k === c) ? deviceLang() : c;
  if (lang !== "en") {
    try { dict = (await import(`./locales/${lang}.js`)).default || {}; } catch { lang = "en"; dict = {}; }
  }
  document.documentElement.lang = REGION[lang] || lang;
}
await load();

// A new language takes effect after a reload, so every text on screen changes at once.
export function setLang(c) {
  try { c === "auto" ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, c); } catch { /* private mode */ }
  location.reload();
}

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars && vars[k] != null ? String(vars[k]) : m)) : s);

export function t(s, vars) {
  const v = dict[s];
  return fill(typeof v === "string" && v ? v : s, vars);
}

// A translated text with page elements (a bold file name, a link) in its {placeholders}: returns the
// pieces to pass to h(), so each language can put the element where its word order needs it.
export function tp(s, vars) {
  const v = dict[s];
  const text = typeof v === "string" && v ? v : s;
  return text.split(/(\{\w+\})/).map((part) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return m && m[1] in vars ? vars[m[1]] : part;
  }).filter((x) => x !== "");
}

// The name of a tool in the narrow tool bar, where a language may use a shorter word ("short:" entries).
export function ts(s) {
  const v = dict["short:" + s];
  return typeof v === "string" && v ? v : t(s);
}

let rules = null;
export function tn(n, one, other, vars = {}) {
  const v = dict[one + "|" + other];
  let form;
  if (v && typeof v === "object") {
    rules ||= new Intl.PluralRules(REGION[lang] || lang);
    form = v[rules.select(n)] || v.other || (n === 1 ? one : other);
  } else form = n === 1 ? one : other;
  return fill(form, { ...vars, n });
}

// The texts written in index.html: its text nodes and its title, aria-label and placeholder attributes.
export function translatePage(root = document.body) {
  if (lang === "en") return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const raw = n.nodeValue, key = raw.trim();
    if (!key || !/\p{L}/u.test(key)) continue;
    const v = dict[key];
    if (typeof v === "string" && v) n.nodeValue = raw.replace(key, v);
  }
  for (const el of root.querySelectorAll("[title], [aria-label], [placeholder]")) {
    for (const a of ["title", "aria-label", "placeholder"]) {
      const key = el.getAttribute(a);
      const v = key && dict[key.trim()];
      if (typeof v === "string" && v) el.setAttribute(a, v);
    }
  }
}
