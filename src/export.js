// SPDX-License-Identifier: AGPL-3.0-or-later
// Turns what you see on screen into instructions for the engine, then builds the file.
import { state } from "./state.js";
import { call } from "./rpc.js";
import { hexToRgb } from "./util.js";
import { ensureFont, baselineRatio, fontKey } from "./fonts.js";

// Converts the on-screen objects of one page into engine objects (PDF page space, points).
async function pageObjects(list) {
  const out = [];
  for (const o of list || []) {
    switch (o.type) {
      case "text":
      case "edittext": {
        const key = fontKey(o.family, o.bold);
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
        out.push({ type: "highlight", quads: o.quads, color: hexToRgb(o.color), style: o.style === "underline" ? "underline" : o.style === "strike" ? "strike" : "highlight", created: o.created, modified: o.modified });
        break;
      case "note":
        out.push({ type: "note", x: o.x, y: o.y, text: o.text || "", created: o.created, modified: o.modified });
        break;
      default:
        break;
    }
  }
  return out;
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
    if (s.pageNumbers) spec.pageNumbers = { ...s.pageNumbers, color: hexToRgb(s.pageNumbers.color || "#000000") };
    if (s.watermark?.text) spec.watermark = { ...s.watermark, color: hexToRgb(s.watermark.color || "#cc1a1a") };
    if (s.security && (s.security.userPassword || s.security.ownerPassword)) spec.security = { ...s.security };
    if (s.metadata) spec.metadata = s.metadata;
  }
  // Printing and converting read the built file straight back, so it must not be locked.
  if (opts.forPrint || opts.noSecurity) delete spec.security;
  return spec;
}

export async function buildPdf(opts = {}, pages = state.pages, onProgress, doc = state) {
  const spec = await buildSpec(opts, pages, doc);
  return call("build", [spec], { onProgress });
}
