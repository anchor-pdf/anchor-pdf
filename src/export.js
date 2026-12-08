// SPDX-License-Identifier: AGPL-3.0-or-later
// Turns what you see on screen into instructions for the engine, then builds the file.
import { state } from "./state.js";
import { call } from "./rpc.js";
import { hexToRgb, baseName } from "./util.js";
import { ensureFont, baselineRatio, fontKey, slanted, usesOwnFont } from "./fonts.js";
import { calloutLine } from "./geom.js";
import { textsForPage, dateText } from "./numbering.js";

// The name written on new comments (other apps show it as the author); empty: "Anchor PDF".
const AUTHOR_KEY = "anchor-pdf:comment-author";
export const commentAuthor = () => { try { return localStorage.getItem(AUTHOR_KEY) || ""; } catch { return ""; } };
export const setCommentAuthor = (v) => { try { v ? localStorage.setItem(AUTHOR_KEY, v) : localStorage.removeItem(AUTHOR_KEY); } catch { /* private mode */ } };

// A comment's own name (/NM) and its review status, the same way for every kind of comment.
const review = (o) => ({ nm: o.id, status: o.status ? { state: o.status.state, author: o.status.author, text: o.status.text, created: o.status.created, id: o.status.id } : null });

// Converts the on-screen objects of one page into engine objects (PDF page space, points).
async function pageObjects(list) {
  const out = [];
  const author = commentAuthor() || undefined;
  for (const o of list || []) {
    switch (o.type) {
      case "text":
      case "edittext": {
        const key = fontKey(o.family, o.bold, o.italic);
        await ensureFont(key).catch(() => {});
        const a = ((o.angle || 0) * Math.PI) / 180;
        const b = baselineRatio(key) * o.size;
        if (o.type === "edittext") {
          // remove the old words only: shrink the box a little so lines above and below are safe
          const c = o.cover, inset = c.h * 0.18;
          out.push({ type: "redact", mode: "text", x: c.x, y: c.y + inset, w: c.w, h: Math.max(1, c.h - 2 * inset) });
          // On a scan or photo the old words are pixels of the picture: paint over them in the paper's colour.
          if (o.scan) out.push({ type: "rect", x: c.x, y: c.y, w: c.w, h: c.h, stroke: null, fill: hexToRgb(c.fill || "#ffffff"), lineWidth: 0 });
        }
        if (!o.text) break;
        out.push({
          type: "text", font: key, size: o.size, color: hexToRgb(o.color), lines: o.text.split("\n"), angle: o.angle || 0,
          x: o.x + b * Math.sin(a), y: o.y + b * Math.cos(a),
          // italic for a family without an italic cut; the document's own font when it has every letter
          slant: slanted(o.family, o.bold, o.italic), own: usesOwnFont(o) ? o.own : null,
        });
        break;
      }
      case "image":
        out.push({ type: "image", image: o.image, x: o.x, y: o.y, w: o.w, h: o.h, angle: o.angle || 0, opacity: o.opacity });
        break;
      case "rect":
      case "ellipse": {
        // CSS draws the border inside the box; PDF strokes are centred on the path
        const lw = o.stroke ? o.lineWidth : 0;
        out.push({ type: o.type, x: o.x + lw / 2, y: o.y + lw / 2, w: Math.max(0.1, o.w - lw), h: Math.max(0.1, o.h - lw), stroke: o.stroke ? hexToRgb(o.stroke) : null, fill: o.fill ? hexToRgb(o.fill) : null, lineWidth: o.lineWidth });
        break;
      }
      case "line":
        out.push({ type: "line", x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: hexToRgb(o.stroke), lineWidth: o.lineWidth, arrow: o.arrow });
        break;
      case "ink":
        out.push({ type: "ink", paths: o.paths, stroke: hexToRgb(o.stroke), lineWidth: o.lineWidth, opacity: o.opacity });
        break;
      case "whiteout":
        out.push({ type: "whiteout", x: o.x, y: o.y, w: o.w, h: o.h });
        break;
      case "redact":
        out.push(o.quads ? { type: "redact", mode: "all", quads: o.quads } : { type: "redact", mode: "all", x: o.x, y: o.y, w: o.w, h: o.h });
        break;
      case "highlight":
        out.push({ type: "highlight", quads: o.quads, color: hexToRgb(o.color), style: ["underline", "strike", "squiggly", "replace"].includes(o.style) ? o.style : "highlight", text: o.text || "", author, created: o.created, modified: o.modified, ...review(o) });
        break;
      case "note":
        out.push({ type: "note", x: o.x, y: o.y, text: o.text || "", author, created: o.created, modified: o.modified, ...review(o) });
        break;
      case "caret":
        out.push({ type: "caret", x: o.x, top: o.top, bottom: o.bottom, text: o.text || "", color: hexToRgb(o.color || "#1d4ed8"), author, created: o.created, modified: o.modified, ...review(o) });
        break;
      case "textbox":
        if (!o.text && !o.callout) break;
        out.push({
          type: "freetext", x: o.x, y: o.y, w: o.w, h: o.h, text: o.text || "", size: o.size || 12, color: hexToRgb(o.color || "#111111"),
          fill: o.fill ? hexToRgb(o.fill) : null, border: o.border ?? 1, callout: o.callout ? calloutLine(o, o.callout) : null, author, created: o.created, modified: o.modified, ...review(o),
        });
        break;
      case "cloud":
        out.push({ type: "cloud", x: o.x, y: o.y, w: o.w, h: o.h, stroke: o.stroke ? hexToRgb(o.stroke) : null, fill: o.fill ? hexToRgb(o.fill) : null, lineWidth: o.lineWidth });
        break;
      case "polygon":
        out.push({ type: "polygon", points: o.points, stroke: o.stroke ? hexToRgb(o.stroke) : null, fill: o.fill ? hexToRgb(o.fill) : null, lineWidth: o.lineWidth });
        break;
      case "link": // to a web address, or to a page (by its key: the engine finds where it landed)
        if (o.uri || o.to) out.push({ type: "link", x: o.x, y: o.y, w: o.w, h: o.h, uri: o.uri || "", to: o.uri ? null : o.to, toY: o.toY });
        break;
      case "field":
        out.push({ type: "field", kind: o.kind, name: o.name, group: o.group, choice: o.choice, x: o.x, y: o.y, w: o.w, h: o.h, required: Boolean(o.required), readonly: Boolean(o.readonly),
          multiline: Boolean(o.multiline), size: o.size || 0, maxLen: o.maxLen || 0, options: o.options || [], editable: Boolean(o.editable), value: o.value || "", tip: o.tip || "", dateFmt: o.dateFmt });
        break;
      case "delannot":
        out.push({ type: "delannot", i: o.i });
        break;
      case "annotstate": // a review status set here on a comment the file already had
        out.push({ type: "annotstate", i: o.i, state: o.state, author: o.author, text: o.text, created: o.created, id: o.id });
        break;
      default:
        break;
    }
  }
  return out;
}

// The bookmarks made or changed here, pointing at pages of the new document; a bookmark whose page is not in it
// hands its children up. null: none were changed, so the files' own come along (the engine maps them).
export function outlineSpec(pages, doc = state) {
  const tree = doc.settings.bookmarks;
  if (!Array.isArray(tree)) return null;
  const place = new Map();
  pages.forEach((p, i) => { if (!place.has(p.key)) place.set(p.key, i); });
  const map = (list) => {
    const out = [];
    for (const it of list || []) {
      const kids = map(it.children);
      const page = place.get(it.key);
      if (page >= 0) out.push({ title: it.title, page, y: Number.isFinite(it.y) ? it.y : null, open: Boolean(it.open), children: kids });
      else out.push(...kids);
    }
    return out;
  };
  return map(tree);
}

// The page background for the file: pages as indexes of the new document, the colour as RGB.
export function backgroundSpec(bg, pages) {
  if (!bg || (!bg.color && !bg.image)) return null;
  const color = bg.image ? null : hexToRgb(bg.color || "#ffffff");
  const list = bg.pages === "this" ? pages.map((p, i) => (p.key === bg.key ? i : -1)).filter((i) => i >= 0) : "all";
  if (Array.isArray(list) && !list.length) return null;
  return { color, image: bg.image || null, opacity: bg.opacity ?? 1, fit: bg.fit || "contain", pages: list };
}

// Which attachments the new PDF keeps (the files' own ones not taken out) and which it gets. null: nothing to do.
export async function attachmentsSpec(pages, doc = state) {
  const a = doc.settings.attachments;
  const used = [...new Set(pages.map((p) => p.src))];
  const own = used.some((src) => doc.sources.get(src)?.attachments);
  const changed = Boolean(a?.added?.length || a?.removed?.length);
  if (!own && !changed) return null;
  // one whole file, unchanged: it is copied as it is and keeps its attachments exactly (an e-invoice's XML too)
  const src0 = doc.sources.get(used[0]);
  if (!changed && used.length === 1 && src0 && pages.length === src0.pageCount && pages.every((p, i) => p.index === i)) return null;
  const keep = [];
  for (const src of used) {
    if (!doc.sources.get(src)?.attachments) continue;
    let list = [];
    try { list = await call("attachments", [src]); } catch { list = []; }
    for (const it of list) if (!a?.removed?.includes(`${src}|${it.name}`)) keep.push({ src, name: it.name });
  }
  return { keep, add: (a?.added || []).map((x) => ({ name: x.name, mime: x.mime, bytes: x.bytes })) };
}

// `doc` is the active document (state) or the saved state of another tab.
export async function buildSpec(opts = {}, pages = state.pages, doc = state) {
  const objects = {};
  for (const p of pages) {
    const list = doc.objects[p.key];
    if (list && list.length) objects[p.key] = await pageObjects(list);
  }
  const s = doc.settings;
  const spec = {
    pages: pages.map((p) => ({ src: p.src, index: p.index, key: p.key })),
    objects,
    compress: opts.compress || "normal",
    flatten: { forms: Boolean(opts.flattenForms), annots: Boolean(opts.flattenAnnots) },
  };
  if (opts.clean) spec.clean = opts.clean;
  if (opts.includeSettings !== false) {
    if (s.pageNumbers) {
      const pn = s.pageNumbers;
      const ctx = { date: dateText(pn.dateFmt || "short"), file: baseName(doc.fileName || "") };
      spec.pageNumbers = { size: pn.size, margin: pn.margin, font: pn.font, color: hexToRgb(pn.color || "#000000"), texts: pages.map((p, i) => textsForPage(pn, i, pages.length, ctx)) };
    }
    // page labels belong to the whole document: not to a part of it (Split)
    if (s.pageLabels?.length && pages.length === doc.pages.length) spec.pageLabels = s.pageLabels;
    if (s.watermark?.text) spec.watermark = { ...s.watermark, color: hexToRgb(s.watermark.color || "#cc1a1a") };
    if (s.security && (s.security.userPassword || s.security.ownerPassword)) spec.security = { ...s.security };
    if (s.metadata) spec.metadata = s.metadata;
    const bg = backgroundSpec(s.background, pages);
    if (bg) spec.background = bg;
    const att = await attachmentsSpec(pages, doc);
    if (att) spec.attachments = att;
    const ol = outlineSpec(pages, doc);
    if (ol) spec.outline = ol;
    // page transitions (full screen reading): one set for the page itself, else the one for every page
    const tr = s.transitions;
    if (tr && (tr.all || Object.keys(tr.pages || {}).length)) {
      const list = pages.map((p) => tr.pages?.[p.key] ?? tr.all ?? null);
      if (list.some(Boolean)) spec.transitions = list;
    }
  }
  // Printing and converting read the built file straight back, so it must not be locked.
  if (opts.forPrint || opts.noSecurity) delete spec.security;
  return spec;
}

export async function buildPdf(opts = {}, pages = state.pages, onProgress, doc = state) {
  const spec = await buildSpec(opts, pages, doc);
  return call("build", [spec], { onProgress });
}
