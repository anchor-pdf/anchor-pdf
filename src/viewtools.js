// SPDX-License-Identifier: AGPL-3.0-or-later
// Ways to look at a document: the text alone, rewrapped to the window (Text view); rulers and guides; a loupe
// that magnifies the page under the pointer; reading aloud with the voices on this device; and page transitions
// for full screen reading. None of it changes the file, except the transitions, which are saved with it.
import { t, tn, lang } from "./i18n.js";
import { state, on, emit } from "./state.js";
import { call } from "./rpc.js";
import { $, h, icon, toast, openPanel, popupMenu, clamp, throttle } from "./util.js";
import { pageAt, scrollToPage, addPainter, viewOf, nightPages } from "./viewer.js";

const dpr = () => window.devicePixelRatio || 1;
const store = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, String(v)); } catch { /* private mode */ } };
const load = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const renderOpts = (p) => ({ widgets: !state.sources.get(p.src)?.hasForm, night: nightPages(), annots: !state.hideComments });

/* ---------- Text view: the words of the pages, rewrapped to the window ---------- */

let textView = null; // { el, io, urls }
export const textViewOpen = () => Boolean(textView);

export function toggleTextView() {
  if (textView) return closeTextView();
  if (!state.pages.length) return;
  const size = clamp(Number(load("anchor-pdf:textview-size")) || 19, 13, 34);
  const body = h("div", { class: "tv-body", tabindex: "0", style: { "--tv-size": size + "px" } });
  const setSize = (d) => {
    const n = clamp((parseFloat(body.style.getPropertyValue("--tv-size")) || 19) + d, 13, 34);
    body.style.setProperty("--tv-size", n + "px");
    store("anchor-pdf:textview-size", n);
  };
  const close = h("button", { type: "button", class: "secondary", onclick: () => closeTextView() }, icon("onepage", 18), t("Back to the pages"));
  // while it shows, it is the page's main content (the pages under it are hidden)
  const el = h("section", { class: "textview", id: "textview", role: "main", "aria-label": t("Text view") },
    h("h1", { class: "sr-only" }, state.fileName || t("Text view")),
    h("div", { class: "tv-bar" },
      h("strong", {}, t("Text view")),
      h("span", { class: "muted tv-hint" }, t("The words of the pages, rewrapped to the window. The file does not change.")),
      h("span", { class: "tv-acts" },
        h("button", { type: "button", class: "ghost icon", title: t("Smaller text"), "aria-label": t("Smaller text"), onclick: () => setSize(-2) }, h("span", { class: "tv-a small" }, "A")),
        h("button", { type: "button", class: "ghost icon", title: t("Larger text"), "aria-label": t("Larger text"), onclick: () => setSize(2) }, h("span", { class: "tv-a" }, "A")),
        close)),
    body);
  const urls = [];
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting && !e.target.dataset.filled) fillPage(e.target, urls);
  }, { root: body, rootMargin: "200% 0px" });
  state.pages.forEach((p, i) => {
    const sec = h("section", { class: "tv-page", "data-n": String(i) }, h("h2", { class: "tv-num" }, t("Page {n}", { n: i + 1 })), h("p", { class: "muted" }, t("Reading the page…")));
    body.append(sec);
    io.observe(sec);
  });
  $("#workspace").append(el);
  $("#app").classList.add("text-view");
  textView = { el, io, urls };
  // start where the reader is
  requestAnimationFrame(() => { body.querySelector(`.tv-page[data-n="${state.currentPage}"]`)?.scrollIntoView(); body.focus({ preventScroll: true }); });
  emit("view-options");
}

// another document, or pages added, moved or taken out: the text view would be out of date
on((what) => { if (textView && (what === "pages" || what === "view")) closeTextView(); });

export function closeTextView() {
  if (!textView) return;
  // back to the page that was being read
  const body = textView.el.querySelector(".tv-body");
  const top = body.getBoundingClientRect().top;
  const cur = [...body.querySelectorAll(".tv-page")].find((s) => s.getBoundingClientRect().bottom > top + 40);
  textView.io.disconnect();
  textView.urls.forEach((u) => URL.revokeObjectURL(u));
  textView.el.remove();
  textView = null;
  $("#app").classList.remove("text-view");
  if (cur) requestAnimationFrame(() => scrollToPage(Number(cur.dataset.n)));
  emit("view-options");
}

async function fillPage(sec, urls) {
  sec.dataset.filled = "1";
  const n = Number(sec.dataset.n);
  const p = state.pages[n];
  if (!p) return;
  let data;
  try { [data] = await call("docxData", [p.src, [p.index]]); } catch { sec.lastChild.textContent = t("This page could not be read."); return; }
  const sizes = [];
  for (const b of data.blocks) if (b.type === "text") for (const l of b.lines) for (const s of l.spans) for (let k = 0; k < s.text.length; k++) sizes.push(s.size);
  sizes.sort((a, b) => a - b);
  const body = sizes.length ? sizes[sizes.length >> 1] : 11;
  const out = [];
  for (const b of data.blocks) {
    if (b.type === "image") {
      const w = b.bbox[2] - b.bbox[0], ht = b.bbox[3] - b.bbox[1];
      if (w * ht < 900) continue; // lines and dots drawn as pictures
      const url = URL.createObjectURL(new Blob([b.data], { type: b.jpeg ? "image/jpeg" : "image/png" }));
      urls.push(url);
      out.push(h("img", { src: url, alt: "", class: "tv-img", style: { maxWidth: Math.round(w * 1.4) + "px" } }));
      continue;
    }
    // A block's lines, joined into paragraphs: a line that stops well short of the block's right edge ends one.
    // Within a paragraph, a word broken with a hyphen at the end of a line is joined again.
    const right = Math.max(...b.lines.map((l) => l.bbox[2]));
    const left = Math.min(...b.lines.map((l) => l.bbox[0]));
    const paras = [[]];
    b.lines.forEach((l, li) => {
      paras[paras.length - 1].push(l);
      if (li < b.lines.length - 1 && right - l.bbox[2] > Math.max((right - left) * 0.15, 24)) paras.push([]);
    });
    for (const lines of paras) {
      const spans = [];
      let chars = 0, big = 0;
      lines.forEach((l, li) => {
        l.spans.forEach((sp, si) => {
          let text = sp.text;
          if (si === l.spans.length - 1 && li < lines.length - 1) {
            const next = lines[li + 1].spans[0]?.text || "";
            if (/[\p{L}]-$/u.test(text) && /^\p{Ll}/u.test(next)) text = text.slice(0, -1);
            else if (!/\s$/.test(text)) text += " ";
          }
          spans.push({ ...sp, text });
          chars += sp.text.length;
          if (sp.size >= body * 1.25) big += sp.text.length;
        });
      });
      const text = spans.map((sp) => sp.text).join("").trim();
      if (!text) continue;
      const heading = big > chars * 0.6 && text.length < 160;
      const kids = spans.map((sp) => (sp.bold && !heading ? h("strong", {}, sp.text) : sp.italic ? h("em", {}, sp.text) : sp.text));
      out.push(heading ? h("h3", {}, kids) : h("p", {}, kids));
    }
  }
  sec.replaceChildren(h("h2", { class: "tv-num" }, t("Page {n}", { n: n + 1 })), ...(out.length ? out : [h("p", { class: "muted" }, t("No text on this page. A scan? Make it searchable (OCR) first."))]));
}

/* ---------- rulers and guides ---------- */

let rulers = null; // { top, left, corner, off }
const UNITS = { cm: 72 / 2.54, in: 72 };
// inches where people measure in inches (US English in an American time zone), centimetres everywhere else
const inchCountry = () => {
  let tz = "";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* old browser */ }
  return /^en-US$/i.test(navigator.language || "") && (/^America\//.test(tz) || tz === "Pacific/Honolulu");
};
let unit = load("anchor-pdf:ruler-unit") || (inchCountry() ? "in" : "cm");
export const rulersOn = () => Boolean(rulers);
export const guides = () => (state.settings.guides ||= []);

export function toggleRulers() {
  if (rulers) return hideRulers();
  const top = h("canvas", { class: "ruler ruler-top", "aria-hidden": "true" });
  const left = h("canvas", { class: "ruler ruler-left", "aria-hidden": "true" });
  const corner = h("button", { type: "button", class: "ruler-corner", title: cornerLabel(), "aria-label": cornerLabel(), onclick: () => cornerMenu(corner) }, unit);
  // a landmark of its own, laid out by the workspace's grid (display: contents)
  const box = h("div", { class: "rulers", role: "region", "aria-label": t("Rulers") }, top, left, corner);
  $("#workspace").append(box);
  $("#app").classList.add("with-rulers");
  const viewer = $("#viewer");
  let mark = null;
  const redraw = () => drawRulers(mark);
  const move = throttle((e) => { mark = [e.clientX, e.clientY]; redraw(); }, 30);
  const leave = () => { mark = null; redraw(); };
  // the viewer changes size when a side panel opens or the window is resized
  const ro = new ResizeObserver(() => redraw());
  ro.observe(viewer);
  viewer.addEventListener("scroll", redraw, { passive: true });
  viewer.addEventListener("pointermove", move);
  viewer.addEventListener("pointerleave", leave);
  window.addEventListener("resize", redraw);
  rulerListen(redraw);
  top.addEventListener("pointerdown", (e) => dragGuide(e, "h"));
  left.addEventListener("pointerdown", (e) => dragGuide(e, "v"));
  rulers = { box, top, left, corner, off: () => { viewer.removeEventListener("scroll", redraw); viewer.removeEventListener("pointermove", move); viewer.removeEventListener("pointerleave", leave); window.removeEventListener("resize", redraw); ro.disconnect(); rulerRedraw = null; } };
  requestAnimationFrame(redraw);
  emit("view-options");
}

// one listener for the app's events, set up once: redraws the rulers while they are shown
let rulerRedraw = null;
let listening = false;
function rulerListen(fn) {
  rulerRedraw = fn;
  if (listening) return;
  listening = true;
  on((what) => { if (rulerRedraw && ["zoom", "pages", "current", "view-options"].includes(what)) requestAnimationFrame(() => rulerRedraw?.()); });
}

function hideRulers() {
  if (!rulers) return;
  rulers.off();
  rulers.box.remove();
  rulers = null;
  $("#app").classList.remove("with-rulers");
  emit("view-options");
}

function cornerMenu(anchor) {
  popupMenu([
    { label: t("Centimetres"), checked: unit === "cm", run: () => setUnit("cm") },
    { label: t("Inches"), checked: unit === "in", run: () => setUnit("in") },
    "-",
    { label: t("Remove the guides"), icon: "trash", disabled: !guides().length, run: () => { state.settings.guides = []; emit("settings"); } },
    { label: t("Hide the rulers"), icon: "x", run: hideRulers },
  ], { anchor });
}

// the button shows the unit, so its name says it too
const cornerLabel = () => t("Ruler units and guides: {unit}", { unit });

function setUnit(u) {
  unit = u;
  store("anchor-pdf:ruler-unit", u);
  if (!rulers) return;
  rulers.corner.textContent = u;
  rulers.corner.title = cornerLabel();
  rulers.corner.setAttribute("aria-label", cornerLabel());
  drawRulers(null);
}

// The page the rulers measure: the one in the middle of the window.
function refPage() {
  const viewer = $("#viewer").getBoundingClientRect();
  return pageAt(viewer.left + viewer.width / 2, viewer.top + viewer.height / 3) || (() => {
    const p = state.pages[state.currentPage];
    const el = p && viewOf(p.key);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { key: p.key, page: p, el, zoom: r.width / p.w };
  })();
}

function drawRulers(mark) {
  if (!rulers) return;
  const ref = refPage();
  // the theme's colours, as the browser resolved them (the canvas cannot read light-dark())
  const css = getComputedStyle(rulers.top);
  const ink = css.color, bg = css.backgroundColor, line = css.borderTopColor;
  const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--text-scale")) || 1;
  for (const [cv, horiz] of [[rulers.top, true], [rulers.left, false]]) {
    const r = cv.getBoundingClientRect();
    const W = Math.max(1, Math.round(r.width * dpr())), H = Math.max(1, Math.round(r.height * dpr()));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext("2d");
    g.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    g.fillStyle = bg; g.fillRect(0, 0, r.width, r.height);
    g.strokeStyle = line; g.beginPath();
    if (horiz) { g.moveTo(0, r.height - 0.5); g.lineTo(r.width, r.height - 0.5); } else { g.moveTo(r.width - 0.5, 0); g.lineTo(r.width - 0.5, r.height); }
    g.stroke();
    if (!ref) continue;
    const pr = ref.el.getBoundingClientRect();
    const z = pr.width / ref.page.w; // CSS pixels per point
    const origin = horiz ? pr.left - r.left : pr.top - r.top;
    const per = UNITS[unit] * z; // pixels per cm or inch
    const sub = unit === "cm" ? (per >= 40 ? 10 : 2) : (per >= 64 ? 8 : 4);
    const len = horiz ? r.width : r.height;
    const first = Math.floor(-origin / per) - 1, last = Math.ceil((len - origin) / per) + 1;
    const pageLen = (horiz ? ref.page.w : ref.page.h) * z;
    // the page's own extent, lighter outside it
    g.fillStyle = "rgba(127,127,127,0.12)";
    if (horiz) { g.fillRect(0, 0, Math.max(0, origin), r.height); g.fillRect(origin + pageLen, 0, Math.max(0, len - origin - pageLen), r.height); }
    else { g.fillRect(0, 0, r.width, Math.max(0, origin)); g.fillRect(0, origin + pageLen, r.width, Math.max(0, len - origin - pageLen)); }
    g.strokeStyle = ink; g.fillStyle = ink;
    g.font = `${Math.round(10 * scale)}px system-ui, sans-serif`;
    g.beginPath();
    const labelEvery = per < 26 ? (per < 14 ? 5 : 2) : 1;
    for (let k = first; k <= last; k++) {
      for (let s = 0; s < sub; s++) {
        const pos = origin + (k + s / sub) * per;
        if (pos < 0 || pos > len) continue;
        const major = s === 0, half = sub % 2 === 0 && s === sub / 2;
        const tick = major ? 9 : half ? 6 : 3.5;
        if (horiz) { g.moveTo(Math.round(pos) + 0.5, r.height); g.lineTo(Math.round(pos) + 0.5, r.height - tick); }
        else { g.moveTo(r.width, Math.round(pos) + 0.5); g.lineTo(r.width - tick, Math.round(pos) + 0.5); }
        if (major && k % labelEvery === 0 && k >= 0) {
          if (horiz) g.fillText(String(k), Math.round(pos) + 3, 10);
          else { g.save(); g.translate(10, Math.round(pos) + 3); g.rotate(-Math.PI / 2); g.textAlign = "right"; g.fillText(String(k), 0, 0); g.restore(); }
        }
      }
    }
    g.stroke();
    if (mark) {
      const m = horiz ? mark[0] - r.left : mark[1] - r.top;
      if (m >= 0 && m <= len) {
        g.strokeStyle = "#d32f2f"; g.beginPath();
        if (horiz) { g.moveTo(Math.round(m) + 0.5, 0); g.lineTo(Math.round(m) + 0.5, r.height); } else { g.moveTo(0, Math.round(m) + 0.5); g.lineTo(r.width, Math.round(m) + 0.5); }
        g.stroke();
      }
    }
  }
}

// Drag from a ruler onto a page: a guide there, on every page. Drag a guide back off the page to remove it.
function dragGuide(e, dir, existing = null) {
  e.preventDefault();
  e.stopPropagation();
  const ghost = h("div", { class: "guide-ghost " + dir });
  document.body.append(ghost);
  const place = (ev) => {
    if (dir === "h") Object.assign(ghost.style, { top: ev.clientY + "px", left: "0", right: "0" });
    else Object.assign(ghost.style, { left: ev.clientX + "px", top: "0", bottom: "0" });
  };
  place(e);
  const move = (ev) => place(ev);
  const up = (ev) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    ghost.remove();
    const at = pageAt(ev.clientX, ev.clientY);
    const list = guides();
    if (existing) list.splice(list.indexOf(existing), 1);
    if (at) list.push({ dir, pos: Math.round((dir === "h" ? at.y : at.x) * 10) / 10 });
    emit("settings");
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

addPainter(({ page }, append) => {
  for (const gd of state.settings.guides || []) {
    const el = h("div", { class: "guide " + gd.dir, title: t("Guide: drag to move it, drag it off the page to remove it"), style: gd.dir === "h" ? { top: gd.pos + "px", width: page.w + "px" } : { left: gd.pos + "px", height: page.h + "px" } });
    el.addEventListener("pointerdown", (e) => dragGuide(e, gd.dir, gd));
    append(el);
  }
});

/* ---------- the loupe ---------- */

let loupe = null; // { box, canvas, factor, off }
export const loupeOn = () => Boolean(loupe);
const LW = 320, LH = 200;

export function toggleLoupe() {
  if (loupe) return hideLoupe();
  const canvas = h("canvas", { width: String(Math.round(LW * dpr())), height: String(Math.round(LH * dpr())), style: { width: LW + "px", height: LH + "px" } });
  const factor = h("span", { class: "loupe-factor" });
  const box = h("div", { class: "loupe", hidden: true, "aria-hidden": "true" }, canvas, factor);
  document.body.append(box);
  const viewer = $("#viewer");
  let busy = false, next = null;
  const run = async (at) => {
    if (busy) { next = at; return; }
    busy = true;
    try {
      const f = loupe.factor;
      const w = LW / (at.zoom * f), ht = LH / (at.zoom * f);
      const r = await call("render", [at.page.src, at.page.index, at.zoom * f * dpr(), { ...renderOpts(at.page), clip: { x: at.x - w / 2, y: at.y - ht / 2, w, h: ht } }]);
      if (!loupe) return;
      canvas.width = r.width; canvas.height = r.height;
      canvas.getContext("2d").putImageData(new ImageData(r.pixels, r.width, r.height), 0, 0);
    } catch { /* the next move tries again */ } finally {
      busy = false;
      if (next && loupe) { const n = next; next = null; run(n); }
    }
  };
  const move = (e) => {
    const at = pageAt(e.clientX, e.clientY);
    if (!at) { box.hidden = true; return; }
    box.hidden = false;
    const x = e.clientX + 24 + LW > window.innerWidth ? e.clientX - 24 - LW : e.clientX + 24;
    const y = e.clientY + 24 + LH > window.innerHeight ? e.clientY - 24 - LH : e.clientY + 24;
    Object.assign(box.style, { left: x + "px", top: y + "px" });
    run(at);
  };
  const wheel = (e) => {
    if (!e.shiftKey) return;
    e.preventDefault();
    loupe.factor = clamp(loupe.factor + (e.deltaY < 0 ? 0.5 : -0.5), 1.5, 8);
    factor.textContent = `${loupe.factor}×`;
    store("anchor-pdf:loupe", loupe.factor);
    move(e);
  };
  const leave = () => { box.hidden = true; };
  viewer.addEventListener("pointermove", move);
  viewer.addEventListener("pointerleave", leave);
  viewer.addEventListener("wheel", wheel, { passive: false });
  loupe = { box, canvas, factor: clamp(Number(load("anchor-pdf:loupe")) || 3, 1.5, 8), off: () => { viewer.removeEventListener("pointermove", move); viewer.removeEventListener("pointerleave", leave); viewer.removeEventListener("wheel", wheel); } };
  factor.textContent = `${loupe.factor}×`;
  toast(t("Loupe on: move the pointer over the page. Shift and the mouse wheel change how much it magnifies."), "info", 6000);
  emit("view-options");
}

function hideLoupe() {
  if (!loupe) return;
  loupe.off();
  loupe.box.remove();
  loupe = null;
  emit("view-options");
}

/* ---------- reading aloud, with the voices installed on this device ---------- */

let reader = null; // { bar, page, sentences, k, paused, voice, rate }
export const readingAloud = () => Boolean(reader);

function voicesNow() {
  return new Promise((resolve) => {
    const list = speechSynthesis.getVoices();
    if (list.length) return resolve(list);
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1200);
  });
}

export async function toggleReadAloud() {
  if (reader) return stopReading();
  if (!state.pages.length) return;
  if (!("speechSynthesis" in window)) return toast(t("This browser cannot read aloud."), "error");
  // only voices on this device: online voices would send the words to a server
  const local = (await voicesNow()).filter((v) => v.localService);
  if (!local.length) return toast(t("No reading voice is installed on this device. Add one in your computer's settings (on Windows: Settings › Time & language › Speech), then try again."), "error", 10000);
  const want = (lang || "en").toLowerCase();
  const saved = load("anchor-pdf:voice");
  const voice = local.find((v) => v.voiceURI === saved) || local.find((v) => v.lang.toLowerCase().startsWith(want)) || local.find((v) => v.default) || local[0];
  const pick = h("select", { "aria-label": t("Voice") }, local.map((v) => h("option", { value: v.voiceURI, selected: v === voice }, `${v.name} (${v.lang})`)));
  const rate = h("select", { "aria-label": t("Speed") }, [0.75, 1, 1.25, 1.5, 2].map((r) => h("option", { value: r, selected: r === (Number(load("anchor-pdf:rate")) || 1) }, `${r}×`)));
  const play = h("button", { type: "button", class: "ghost icon", "aria-label": t("Pause"), title: t("Pause") }, icon("pause", 20));
  const bar = h("div", { class: "readbar", role: "region", "aria-label": t("Read aloud") },
    icon("speaker", 18),
    h("span", { class: "rb-where", "aria-live": "polite" }),
    h("button", { type: "button", class: "ghost icon", "aria-label": t("Previous page"), title: t("Previous page"), onclick: () => readPage(reader.page - 1) }, icon("prev", 20)),
    play,
    h("button", { type: "button", class: "ghost icon", "aria-label": t("Next page"), title: t("Next page"), onclick: () => readPage(reader.page + 1) }, icon("chevron", 20)),
    pick, rate,
    h("button", { type: "button", class: "ghost icon", "aria-label": t("Stop reading"), title: t("Stop reading"), onclick: stopReading }, icon("x", 20)));
  $("#workspace").append(bar);
  reader = { bar, page: state.currentPage, sentences: [], k: 0, paused: false, voice, rate: Number(rate.value) };
  pick.addEventListener("change", () => { reader.voice = local.find((v) => v.voiceURI === pick.value); store("anchor-pdf:voice", pick.value); restart(); });
  rate.addEventListener("change", () => { reader.rate = Number(rate.value); store("anchor-pdf:rate", rate.value); restart(); });
  play.addEventListener("click", () => {
    if (!reader) return;
    reader.paused = !reader.paused;
    play.replaceChildren(icon(reader.paused ? "play" : "pause", 20));
    play.setAttribute("aria-label", reader.paused ? t("Read on") : t("Pause"));
    play.title = play.getAttribute("aria-label");
    if (reader.paused) speechSynthesis.pause(); else speechSynthesis.resume();
  });
  emit("view-options");
  readPage(state.currentPage);
}

function restart() { if (!reader) return; speechSynthesis.cancel(); speak(); }

async function readPage(n) {
  if (!reader) return;
  if (n < 0 || n >= state.pages.length) return stopReading();
  speechSynthesis.cancel();
  reader.page = n;
  reader.k = 0;
  scrollToPage(n);
  reader.bar.querySelector(".rb-where").textContent = t("Page {n} of {total}", { n: n + 1, total: state.pages.length });
  const p = state.pages[n];
  let text = "";
  try { text = await call("text", [p.src, [p.index]]); } catch { text = ""; }
  text = String(text).replace(/\f/g, " ").replace(/-\n(\p{Ll})/gu, "$1").replace(/\s+/g, " ").trim();
  const seg = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(lang, { granularity: "sentence" }) : null;
  reader.sentences = text ? (seg ? [...seg.segment(text)].map((s) => s.segment.trim()) : text.split(/(?<=[.!?])\s+/)).filter(Boolean) : [];
  if (!reader.sentences.length) return readPage(n + 1);
  speak();
}

function speak() {
  if (!reader) return;
  const r = reader;
  if (r.k >= r.sentences.length) return readPage(r.page + 1);
  const u = new SpeechSynthesisUtterance(r.sentences[r.k]);
  u.voice = r.voice;
  u.lang = r.voice.lang;
  u.rate = r.rate;
  u.onend = () => { if (reader === r && !r.paused) { r.k++; speak(); } };
  u.onerror = (e) => { if (e.error !== "interrupted" && e.error !== "canceled" && reader === r) { r.k++; speak(); } };
  speechSynthesis.speak(u);
}

export function stopReading() {
  if (!reader) return;
  reader.bar.remove();
  reader = null;
  speechSynthesis.cancel();
  emit("view-options");
}

/* ---------- page transitions ---------- */

export const EFFECTS = () => [
  ["none", t("None")], ["Fade", t("Fade")], ["Dissolve", t("Dissolve")], ["Wipe", t("Wipe")], ["Push", t("Push")],
  ["Uncover", t("Uncover")], ["Cover", t("Cover")], ["Split", t("Split")], ["Box", t("Box")], ["Blinds", t("Blinds")],
];
const DIRECTED = new Set(["Wipe", "Push", "Uncover", "Cover"]);
const DIRS = () => [[0, t("Left to right")], [180, t("Right to left")], [270, t("Top to bottom")], [90, t("Bottom to top")]];
const fileTrans = new Map(); // source id -> the file's own transitions

// The transition shown when arriving at page i in full screen reading (one set here first, then the file's).
export async function transitionFor(i) {
  const p = state.pages[i];
  if (!p) return null;
  const tr = state.settings.transitions;
  const own = tr?.pages?.[p.key] ?? tr?.all;
  if (own) return own; // { s: "none" } here also stands in for the file's own
  if (!fileTrans.has(p.src)) { try { fileTrans.set(p.src, await call("transitions", [p.src])); } catch { fileTrans.set(p.src, []); } }
  return fileTrans.get(p.src)?.[p.index] || null;
}
on((what) => { if (what === "pages") fileTrans.clear(); });

export function transitionsPanel(hooks) {
  const cur = state.settings.transitions?.pages?.[state.pages[state.currentPage]?.key] || state.settings.transitions?.all || { s: "Fade", d: 1 };
  const effect = h("select", {}, EFFECTS().map(([k, label]) => h("option", { value: k, selected: (cur.s || "Fade") === k }, label)));
  const dir = h("select", {}, DIRS().map(([k, label]) => h("option", { value: k, selected: (cur.di ?? 0) === k }, label)));
  const dirRow = h("label", {}, t("Direction"), dir);
  const speed = h("select", {}, [[0.5, t("Fast")], [1, t("Normal")], [2, t("Slow")]].map(([k, label]) => h("option", { value: k, selected: (cur.d ?? 1) === k }, label)));
  const auto = h("input", { type: "checkbox", checked: Boolean(cur.dur) || null });
  const secs = h("input", { type: "number", min: "1", max: "600", value: String(cur.dur || 5), style: { width: "6em" } });
  const sync = () => { dirRow.hidden = !DIRECTED.has(effect.value); secs.disabled = !auto.checked; };
  effect.addEventListener("change", sync);
  auto.addEventListener("change", sync);
  sync();
  const value = () => {
    const s = effect.value;
    const v = { s };
    if (s !== "none") { v.d = Number(speed.value); if (DIRECTED.has(s)) v.di = Number(dir.value); if (s === "Split" || s === "Blinds") v.dm = "V"; if (s === "Split" || s === "Box") v.m = "O"; }
    if (auto.checked) v.dur = clamp(Number(secs.value) || 5, 1, 600);
    return v;
  };
  const save = (where) => {
    const tr = (state.settings.transitions ||= { all: null, pages: {} });
    if (where === "all") { tr.all = value(); tr.pages = {}; }
    else tr.pages[state.pages[state.currentPage].key] = value();
    state.dirty = true;
    emit("settings-changed");
    toast(where === "all" ? t("Every page has this transition. It is saved in the file and plays in full screen reading.") : t("Page {n} has this transition. It is saved in the file and plays in full screen reading.", { n: state.currentPage + 1 }), "ok", 6000);
  };
  const { close } = openPanel({
    id: "transitions",
    title: t("Page transitions"),
    body: h("div", { class: "options" },
      h("p", { class: "muted" }, t("How one page gives way to the next in full screen reading, here and in other PDF apps that show transitions.")),
      h("div", { class: "row" }, h("label", {}, t("Effect"), effect), dirRow, h("label", {}, t("Speed"), speed)),
      h("label", { class: "check" }, auto, t("Turn the page by itself")),
      h("div", { class: "row" }, h("label", {}, t("Seconds per page"), secs)),
      h("div", {}, h("button", { type: "button", class: "secondary", onclick: () => { close(); hooks.present(); } }, icon("fullscreen", 18), t("Try it in full screen")))),
    actions: [
      h("button", { type: "button", class: "ghost danger", onclick: () => { state.settings.transitions = { all: { s: "none" }, pages: {} }; state.dirty = true; emit("settings-changed"); toast(t("No page has a transition any more.")); } }, t("Remove all")),
      h("button", { type: "button", class: "secondary", onclick: () => save("page") }, t("This page")),
      h("button", { type: "button", class: "primary", onclick: () => save("all") }, t("Every page")),
    ],
  });
}

// Plays a transition while full screen reading moves from one page to the next: a picture of the old page
// on top of the new one, taken away the way the effect says.
export async function playTransition(fromIndex, toIndex, go) {
  const tr = await transitionFor(toIndex);
  const from = state.pages[fromIndex];
  const el = from && viewOf(from.key);
  const canvas = el?.querySelector("canvas");
  // Replace (R) and none: the next page at once
  const still = !tr || !tr.s || tr.s === "R" || tr.s === "none";
  if (still || !canvas || !canvas.width || matchMedia("(prefers-reduced-motion: reduce)").matches) { go(); return tr; }
  const r = el.getBoundingClientRect();
  const shot = h("canvas", { width: String(canvas.width), height: String(canvas.height), class: "trans-shot", style: { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" } });
  shot.getContext("2d").drawImage(canvas, 0, 0);
  document.body.append(shot);
  go();
  const ms = Math.round((tr.d ?? 1) * 1000);
  const di = Number(tr.di) || 0;
  const away = { 0: "translateX(100%)", 180: "translateX(-100%)", 270: "translateY(100%)", 90: "translateY(-100%)" }[di] || "translateX(-100%)";
  let frames;
  switch (tr.s) {
    case "Wipe": {
      const clip = { 0: ["inset(0 0 0 0)", "inset(0 0 0 100%)"], 180: ["inset(0 0 0 0)", "inset(0 100% 0 0)"], 270: ["inset(0 0 0 0)", "inset(100% 0 0 0)"], 90: ["inset(0 0 0 0)", "inset(0 0 100% 0)"] }[di] || ["inset(0 0 0 0)", "inset(0 0 0 100%)"];
      frames = [{ clipPath: clip[0] }, { clipPath: clip[1] }];
      break;
    }
    case "Push": case "Uncover": case "Cover": case "Fly": frames = [{ transform: "none" }, { transform: away }]; break;
    case "Split": frames = [{ clipPath: "inset(0 0 0 0)" }, { clipPath: tr.dm === "H" ? "inset(50% 0 50% 0)" : "inset(0 50% 0 50%)" }]; break;
    case "Box": frames = [{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(50% 50% 50% 50%)" }]; break;
    case "Blinds": frames = [{ clipPath: "inset(0 0 0 0)" }, { clipPath: tr.dm === "V" ? "inset(0 100% 0 0)" : "inset(0 0 100% 0)" }]; break;
    default: frames = [{ opacity: 1 }, { opacity: 0 }];
  }
  try { await shot.animate(frames, { duration: ms, easing: "ease-in-out", fill: "forwards" }).finished; } catch { /* stopped */ }
  shot.remove();
  return tr;
}
