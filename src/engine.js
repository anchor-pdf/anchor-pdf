// SPDX-License-Identifier: AGPL-3.0-or-later
// Anchor PDF engine: everything that reads or writes PDF bytes.
// It runs inside a Web Worker in the browser (see worker.js) and in Node for the tests.
// Nothing here talks to the network: files only ever come from, and go back to, the user.
import { cloudSegments, caretBox } from "./geom.js";
import { findFields, rasterShapes } from "./formscan.js";
import { FONT_TABLE } from "./fontfiles.js";

// font key -> file in fonts/ (the list is shared with the page, see fontfiles.js)
export const FONT_FILES = Object.fromEntries(Object.entries(FONT_TABLE).map(([k, v]) => [k, v.file]));
const SLANT = 0.25; // italic for a family without an italic cut: the letters leaned 14 degrees, as browsers do

const PRODUCER = "Anchor PDF (open source, AGPL-3.0)";

export function createEngine(mupdf, host) {
  const docs = new Map(); // id -> { doc, name, password }
  const fonts = new Map(); // key -> mupdf.Font
  const images = new Map(); // id -> Uint8Array (PNG or JPEG bytes)
  let nextId = 1;

  /* ---------- small helpers ---------- */

  const num = (n) => {
    if (!Number.isFinite(n) || Math.abs(n) < 1e-6) return "0";
    return n.toFixed(4).replace(/\.?0+$/, "");
  };
  const mat = (m) => m.map(num).join(" ");
  const rgb = (c) => (c || [0, 0, 0]).map((v) => num(Math.min(1, Math.max(0, v)))).join(" ");
  const nameOf = (o) => (o && !o.isNull() && o.isName() ? o.asName() : "");

  function entry(id) {
    const e = docs.get(id);
    if (!e) throw new Error("Document not found: " + id);
    return e;
  }

  async function font(key) {
    if (!FONT_FILES[key]) key = "sans";
    let f = fonts.get(key);
    if (!f) {
      const bytes = await host.loadFont(FONT_FILES[key]);
      f = new mupdf.Font(key, bytes);
      fonts.set(key, f);
    }
    return f;
  }

  function glyphIds(f, str) {
    const out = [];
    for (const ch of str.replace(/\t/g, "    ")) {
      const cp = ch.codePointAt(0);
      if (cp < 32) continue;
      let gid = f.encodeCharacter(cp);
      if (!gid && cp !== 32) gid = f.encodeCharacter(0x3f); // "?" for glyphs the font lacks
      out.push(gid);
    }
    return out;
  }
  const advance = (f, gids) => gids.reduce((w, g) => w + f.advanceGlyph(g, 0), 0);
  const hex = (gids) => gids.map((g) => g.toString(16).padStart(4, "0")).join("");

  function docInfo(id) {
    const { doc, name } = entry(id);
    const n = doc.countPages();
    const pages = [];
    let hasForm = false, hasComments = false;
    for (let i = 0; i < n; i++) {
      const p = doc.loadPage(i);
      const b = p.getBounds();
      // signature fields are not something to fill in
      if (!hasForm && p.getWidgets().some((w) => w.getFieldType() !== "signature")) hasForm = true;
      if (!hasComments) { try { hasComments = p.getAnnotations().some((a) => !NOT_COMMENTS.has(a.getType())); } catch { /* no annotations */ } }
      pages.push({ w: b[2] - b[0], h: b[3] - b[1] });
    }
    let attachments = 0;
    try { attachments = Object.keys(doc.getEmbeddedFiles()).length; } catch { /* none */ }
    return {
      id,
      name,
      pageCount: n,
      pages,
      hasForm,
      hasComments,
      attachments,
      title: doc.getMetaData("info:Title") || "",
      author: doc.getMetaData("info:Author") || "",
      encrypted: (doc.getMetaData("encryption") || "None") !== "None",
    };
  }

  /* ---------- opening files ---------- */

  function register(doc, name, extra = {}) {
    const id = nextId++;
    docs.set(id, { doc, name, ...extra });
    return id;
  }

  // Convert any non-PDF document MuPDF can read (XPS, EPUB, CBZ, multi-page TIFF...) into a PDF.
  function toPdf(doc) {
    const buf = new mupdf.Buffer();
    const writer = new mupdf.DocumentWriter(buf, "pdf", "");
    const n = doc.countPages();
    for (let i = 0; i < n; i++) {
      const page = doc.loadPage(i);
      const dev = writer.beginPage(page.getBounds());
      page.run(dev, mupdf.Matrix.identity);
      writer.endPage();
    }
    writer.close();
    return new mupdf.PDFDocument(buf);
  }

  function open(bytes, name, mime) {
    const doc = mupdf.Document.openDocument(bytes, mime || "application/pdf");
    if (doc.needsPassword()) {
      const id = register(doc, name, { locked: true, original: bytes });
      return { id, name, needsPassword: true };
    }
    const pdf = doc.isPDF() ? doc.asPDF() : toPdf(doc);
    const id = register(pdf, name);
    keepIfSigned(id, bytes);
    return docInfo(id);
  }

  // A signature covers exact bytes of the file, so a signed PDF keeps its original bytes for checking them.
  function keepIfSigned(id, bytes) {
    const e = entry(id);
    let signed = false;
    try { signed = Boolean(bytes) && signatures(id).length > 0; } catch { /* not a form */ }
    if (signed) e.original = bytes;
    else delete e.original;
  }

  function unlock(id, password) {
    const e = entry(id);
    const ok = e.doc.authenticatePassword(password);
    if (!ok) return { id, needsPassword: true, wrongPassword: true };
    e.locked = false;
    e.password = password;
    if (!e.doc.isPDF()) e.doc = toPdf(e.doc);
    else e.doc = e.doc.asPDF();
    keepIfSigned(id, e.original);
    return docInfo(id);
  }

  // Images become one-page PDFs so they can be merged like any other file.
  // opts.size: "fit" (page = image at its resolution) or "a4" / "letter"; opts.margin in points.
  function openImage(bytes, name, opts = {}) {
    const doc = new mupdf.PDFDocument();
    addImagePage(doc, bytes, opts);
    return docInfo(register(doc, name));
  }

  function addImagePage(doc, bytes, opts) {
    const img = new mupdf.Image(bytes);
    const w = img.getWidth(), h = img.getHeight();
    let dpi = img.getXResolution();
    if (!dpi || dpi < 50 || dpi > 1200) dpi = 150;
    let pw, ph, dw, dh, x, y;
    const margin = opts.margin || 0;
    if (opts.size === "a4" || opts.size === "letter") {
      const [sw, sh] = opts.size === "a4" ? [595.28, 841.89] : [612, 792];
      const land = w > h;
      pw = land ? sh : sw;
      ph = land ? sw : sh;
      const s = Math.min((pw - 2 * margin) / w, (ph - 2 * margin) / h);
      dw = w * s; dh = h * s;
      x = (pw - dw) / 2; y = (ph - dh) / 2;
    } else {
      dw = (w * 72) / dpi; dh = (h * 72) / dpi;
      pw = dw + 2 * margin; ph = dh + 2 * margin;
      x = margin; y = margin;
    }
    const res = doc.addObject({ XObject: { Im0: doc.addImage(img) } });
    const contents = `q ${num(dw)} 0 0 ${num(dh)} ${num(x)} ${num(y)} cm /Im0 Do Q`;
    doc.insertPage(-1, doc.addPage([0, 0, pw, ph], 0, res, contents));
  }

  function blank(w, h) {
    const doc = new mupdf.PDFDocument();
    doc.insertPage(-1, doc.addPage([0, 0, w, h], 0, {}, ""));
    return docInfo(register(doc, "Blank page"));
  }

  function close(id) {
    const e = docs.get(id);
    fontRegs.delete(id);
    if (e) {
      docs.delete(id);
      try { e.doc.destroy?.(); } catch { /* already gone */ }
    }
  }

  /* ---------- reading pages ---------- */

  const isReply = (a) => {
    try {
      const o = a.getObject();
      return o.get("IRT").isIndirect() && nameOf(o.get("Subtype")) === "Text" && nameOf(o.get("RT")) !== "Group";
    } catch { return false; }
  };

  // Renders one page at `scale` (1 = 72 dpi) to RGBA pixels, white background.
  function render(id, index, scale, opts = {}) {
    const page = entry(id).doc.loadPage(index);
    const b = page.getBounds();
    // opts.clip: only that part of the page ({ x, y, w, h } in points from its top left), e.g. for the loupe
    const c = opts.clip || { x: 0, y: 0, w: b[2] - b[0], h: b[3] - b[1] };
    const w = Math.max(1, Math.ceil(c.w * scale));
    const h = Math.max(1, Math.ceil(c.h * scale));
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], true);
    pix.clear(255);
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    const m = mupdf.Matrix.concat(mupdf.Matrix.translate(-b[0] - c.x, -b[1] - c.y), mupdf.Matrix.scale(scale, scale));
    // Comments of the file that the user deleted (not saved yet) stay off the screen, and so do replies:
    // like other PDF apps, a reply shows in the Comments panel with its comment, not as a note of its own.
    const hide = page.getAnnotations().filter((a, i) => opts.hide?.includes(i) || isReply(a));
    for (const a of hide) a.setHiddenForEditing(true);
    try {
      if (opts.annots === false) { // "Hide comments": the page and its form fields only
        page.runPageContents(dev, m);
        if (opts.widgets !== false) page.runPageWidgets(dev, m);
      } else if (opts.widgets === false) {
        page.runPageContents(dev, m);
        page.runPageAnnots(dev, m);
      } else {
        page.run(dev, m);
      }
    } finally {
      for (const a of hide) a.setHiddenForEditing(false);
    }
    dev.close();
    const pixels = new Uint8ClampedArray(pix.getPixels());
    pix.destroy?.();
    if (opts.night) nightPixels(page, m, w, h, pixels);
    return { width: w, height: h, pixels };
  }

  // Dark pages for night reading: paper becomes dark grey and ink light grey, colours keep their hue.
  // Photos keep their own colours, except a picture that fills most of the page (a scan), which is paper.
  function nightPixels(page, m, w, h, px) {
    const keep = [];
    const dev = new mupdf.Device({
      fillImage(image, ctm) {
        const b = boxOf(ctm, 0, 0, 1, 1);
        const x0 = Math.max(0, Math.floor(b.x0)), y0 = Math.max(0, Math.floor(b.y0)), x1 = Math.min(w, Math.ceil(b.x1)), y1 = Math.min(h, Math.ceil(b.y1));
        if (x1 > x0 && y1 > y0 && (x1 - x0) * (y1 - y0) < w * h * 0.6) keep.push([x0, y0, x1, y1]);
      },
    });
    try { page.run(dev, m); } catch { /* keep going with what was seen */ } finally { dev.close(); }
    const mask = keep.length ? new Uint8Array(w * h) : null;
    for (const [x0, y0, x1, y1] of keep) for (let y = y0; y < y1; y++) mask.fill(1, y * w + x0, y * w + x1);
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      if (mask && mask[p]) continue;
      const r = px[i], g = px[i + 1], b = px[i + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      const d = 225 - y * (193 / 255) - y;
      px[i] = r + d; px[i + 1] = g + d; px[i + 2] = b + d;
    }
  }

  function renderPng(id, index, scale) {
    const page = entry(id).doc.loadPage(index);
    const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    const png = pix.asPNG();
    const out = { width: pix.getWidth(), height: pix.getHeight(), png: new Uint8Array(png) };
    pix.destroy?.();
    return out;
  }

  /* ---------- navigation: bookmarks, links and properties ---------- */

  // The document's bookmarks (outline) as a tree, with 0-based page numbers (-1 when unknown).
  function outline(id) {
    const { doc } = entry(id);
    let items = null;
    try { items = doc.loadOutline(); } catch { return []; }
    let count = 0;
    const walk = (list, depth) => (list || []).map((it) => {
      if (++count > 5000) return null;
      let page = typeof it.page === "number" ? it.page : -1;
      let y = null;
      if (it.uri && !/^\w[\w+.-]*:/.test(it.uri)) {
        try {
          const d = doc.resolveLinkDestination(it.uri);
          if (page < 0) page = d.page;
          if (["XYZ", "FitH", "FitBH", "FitR"].includes(d.type) && Number.isFinite(d.y)) y = d.y;
        } catch { if (page < 0) { try { page = doc.resolveLink(it.uri); } catch { page = -1; } } }
      }
      return { title: String(it.title || "").replace(/\s+/g, " ").trim() || "(untitled)", page, y, open: Boolean(it.open), children: depth < 16 ? walk(it.down, depth + 1) : [] };
    }).filter(Boolean);
    return walk(items, 0);
  }

  // Writes the bookmarks: [{ title, page (0-based), y (page space, from the top; optional), open, children }].
  // They replace the file's own.
  function writeOutline(doc, items) {
    doc.getTrailer().get("Root").delete("Outlines");
    if (!items || !items.length) return;
    const n = doc.countPages();
    const it = doc.outlineIterator();
    const uri = (x) => doc.formatLinkURI(Number.isFinite(x.y)
      ? { type: "XYZ", chapter: 0, page: x.page, x: 0, y: Math.max(0, x.y), width: 0, height: 0, zoom: NaN }
      : { type: "Fit", chapter: 0, page: x.page, x: 0, y: 0, width: 0, height: 0, zoom: 0 });
    let count = 0;
    const write = (list, depth) => {
      for (const x of list) {
        if (++count > 5000) return;
        if (!(x.page >= 0 && x.page < n)) continue;
        const item = { title: String(x.title || "").replace(/\s+/g, " ").trim().slice(0, 500) || "(untitled)", uri: uri(x), open: Boolean(x.open) };
        it.insert(item);
        if (x.children?.length && depth < 16) {
          it.prev(); it.down(); write(x.children, depth + 1); it.up();
          it.update(item); // open or closed counts only once it has children
          it.next();
        }
      }
    };
    write(items, 0);
  }

  // Points each bookmark at its page's new place; one whose page is gone hands its children up.
  function mapOutline(list, placeOf) {
    const out = [];
    for (const it of list || []) {
      const kids = mapOutline(it.children, placeOf);
      const page = it.page >= 0 ? placeOf(it.page) : -1;
      if (page >= 0) out.push({ title: it.title, page, y: it.y, open: it.open, children: kids });
      else out.push(...kids);
    }
    return out;
  }

  // The files' own bookmarks for a new file made of their pages (merged, reordered, some left out).
  function derivedOutline(pages) {
    const first = new Map();
    pages.forEach((p, i) => { const k = `${p.src}:${p.index}`; if (!first.has(k)) first.set(k, i); });
    const out = [];
    const seen = new Set();
    for (const p of pages) {
      if (seen.has(p.src)) continue;
      seen.add(p.src);
      let tree = [];
      try { tree = outline(p.src); } catch { tree = []; }
      out.push(...mapOutline(tree, (n) => first.get(`${p.src}:${n}`) ?? -1));
    }
    return out;
  }

  // Lines that look like headings, for bookmarks made from them: clearly bigger than the body text, or bold on a
  // line of their own. Lines that come back on many pages (running headers) are left out. Levels 1 to 3, largest
  // first. Returns [{ page, y, title, level }] in reading order.
  function headings(id, indexes) {
    const { doc } = entry(id);
    const list = indexes || [...Array(doc.countPages()).keys()];
    const lines = [];
    const sizes = new Map(); // size (0.5 pt steps) -> number of letters
    for (const i of list) {
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const st = page.toStructuredText("preserve-whitespace");
      let block = [], cur = null;
      st.walk({
        beginTextBlock() { block = []; },
        beginLine(bbox) { cur = { page: i, y: bbox[1] - b[1], text: "", letters: 0, bold: 0, sz: new Map() }; },
        onChar(c, origin, f, size) {
          if (!cur) return;
          cur.text += c;
          if (!c.trim()) return;
          const k = Math.round(size * 2) / 2;
          cur.letters++;
          cur.sz.set(k, (cur.sz.get(k) || 0) + 1);
          sizes.set(k, (sizes.get(k) || 0) + 1);
          if (f.isBold() || /bold|black|heavy|semibold|demi/i.test(f.getName())) cur.bold++;
        },
        endLine() { if (cur && cur.text.trim()) block.push(cur); cur = null; },
        endTextBlock() { block.forEach((l) => { l.alone = block.length === 1; l.block = block; lines.push(l); }); block = []; },
      });
    }
    if (!lines.length) return [];
    // the body size: the size most letters have
    let body = 0, most = -1;
    for (const [k, n] of sizes) if (n > most) { most = n; body = k; }
    const sizeOf = (l) => { let best = 0, m = -1; for (const [k, n] of l.sz) if (n > m) { m = n; best = k; } return best; };
    const cands = [];
    for (const l of lines) {
      const text = l.text.replace(/\s+/g, " ").trim();
      if (!/\p{L}/u.test(text) || text.length > 160) continue;
      const size = sizeOf(l);
      const big = size >= body * 1.2 && size - body >= 1.5;
      const boldAlone = !big && l.alone && l.bold >= l.letters * 0.9 && text.length <= 80 && size >= body * 0.95 && !/[,;]$/.test(text);
      if (big || boldAlone) cands.push({ page: l.page, y: l.y, title: text, size, big, block: l.block });
    }
    // a heading over two lines of one block is one heading
    const merged = [];
    for (const c of cands) {
      const prev = merged[merged.length - 1];
      if (prev && prev.block === c.block && prev.page === c.page && Math.abs(prev.size - c.size) < 0.6 && prev.big === c.big) { prev.title += " " + c.title; continue; }
      merged.push({ ...c });
    }
    // running headers: the very same words on several pages (Chapter 1, Chapter 2… are not the same words)
    const pagesWith = new Map();
    for (const c of merged) {
      const k = c.title.toLowerCase();
      if (!pagesWith.has(k)) pagesWith.set(k, new Set());
      pagesWith.get(k).add(c.page);
    }
    const repeated = (c) => { const n = pagesWith.get(c.title.toLowerCase()).size; return n >= 3 && n >= list.length * 0.3; };
    let keep = merged.filter((c) => !repeated(c));
    // bold lines are only trusted when they are not everywhere (a table of bold labels is no list of headings)
    const boldOnes = keep.filter((c) => !c.big).length;
    if (boldOnes > list.length * 3) keep = keep.filter((c) => c.big);
    const bigSizes = [...new Set(keep.filter((c) => c.big).map((c) => c.size))].sort((a, b) => b - a);
    const tiers = [];
    for (const z of bigSizes) if (!tiers.length || tiers[tiers.length - 1] - z > 0.6) tiers.push(z);
    const levelOf = (c) => {
      if (!c.big) return Math.min(3, tiers.length + 1);
      let t = 0;
      while (t + 1 < tiers.length && c.size <= tiers[t + 1] + 0.6) t++;
      return Math.min(3, t + 1);
    };
    return keep.slice(0, 2000).map((c) => ({ page: c.page, y: Math.max(0, c.y - 4), title: c.title, level: levelOf(c) }));
  }

  // Web and e-mail addresses written in the text that are no link yet, with their boxes (page space).
  const ADDRESS = /\b(?:https?:\/\/|www\.)[^\s<>"'`{}|\\^]+|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/gi;
  function webLinks(id, indexes) {
    const { doc } = entry(id);
    const list = indexes || [...Array(doc.countPages()).keys()];
    return list.map((i) => {
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const have = page.getLinks().map((l) => l.getBounds());
      const st = page.toStructuredText("preserve-whitespace");
      const found = [];
      let text = "", boxes = [];
      const scan = () => {
        for (const m of text.matchAll(ADDRESS)) {
          let a = m[0];
          // a full stop or bracket after an address belongs to the sentence
          while (/[.,;:!?)\]}'"»”’]$/.test(a) && !(a.endsWith(")") && a.includes("("))) a = a.slice(0, -1);
          if (a.length < 6) continue;
          const bx = boxes.slice(m.index, m.index + a.length).filter(Boolean);
          if (!bx.length) continue;
          const r = [Math.min(...bx.map((q) => q[0])), Math.min(...bx.map((q) => q[1])), Math.max(...bx.map((q) => q[2])), Math.max(...bx.map((q) => q[3]))];
          if (have.some((l) => l[0] < r[2] - 1 && l[2] > r[0] + 1 && l[1] < r[3] - 1 && l[3] > r[1] + 1)) continue;
          const uri = /^https?:\/\//i.test(a) ? a : /^www\./i.test(a) ? "https://" + a : "mailto:" + a;
          found.push({ x: r[0] - b[0], y: r[1] - b[1], w: r[2] - r[0], h: r[3] - r[1], uri, text: a });
          if (found.length >= 300) return;
        }
      };
      st.walk({
        beginLine() { text = ""; boxes = []; },
        onChar(c, origin, f, size, q) {
          const box = c.trim() ? [Math.min(q[0], q[4]), Math.min(q[1], q[3]), Math.max(q[2], q[6]), Math.max(q[5], q[7])] : null;
          for (let k = 0; k < c.length; k++) boxes.push(box);
          text += c;
        },
        endLine() { scan(); },
      });
      return { index: i, links: found };
    });
  }

  // Links on one page, in page space. External links keep their address; internal ones their target page.
  function links(id, index) {
    const { doc } = entry(id);
    const page = doc.loadPage(index);
    const b = page.getBounds();
    const out = [];
    for (const l of page.getLinks()) {
      const r = l.getBounds();
      const external = l.isExternal();
      let target = -1;
      if (!external) { try { target = doc.resolveLink(l); } catch { target = -1; } }
      out.push({ x: r[0] - b[0], y: r[1] - b[1], w: r[2] - r[0], h: r[3] - r[1], uri: external ? l.getURI() || "" : "", page: target });
      if (out.length >= 500) break;
    }
    return out;
  }

  // File information for the properties panel.
  function props(id) {
    const { doc, name } = entry(id);
    const meta = (k) => { try { return doc.getMetaData(k) || ""; } catch { return ""; } };
    return {
      name, format: meta("format"), encryption: meta("encryption"),
      title: meta("info:Title"), author: meta("info:Author"), subject: meta("info:Subject"), keywords: meta("info:Keywords"),
      creator: meta("info:Creator"), producer: meta("info:Producer"), created: meta("info:CreationDate"), modified: meta("info:ModDate"),
    };
  }

  // Where the page draws invisible text (the text layer that OCR adds on top of a scan or photo):
  // MuPDF hands that text to a device as "ignoreText". Returns a flat list x0, y0, x1, y1, ...
  function invisibleGlyphs(page) {
    const pts = [];
    const dev = new mupdf.Device({
      ignoreText(text, ctm) {
        text.walk({
          showGlyph(f, trm) {
            pts.push(trm[4] * ctm[0] + trm[5] * ctm[2] + ctm[4], trm[4] * ctm[1] + trm[5] * ctm[3] + ctm[5]);
          },
        });
      },
    });
    try { page.run(dev, mupdf.Matrix.identity); } catch { /* a broken page: treat all text as visible */ } finally { dev.close(); }
    return pts;
  }

  /* ---------- the document's own fonts, for edited text ---------- */
  // Per document: the fonts its pages draw visible text with, and the glyph each character is drawn with.
  // A TrueType font embedded in the file can be written with again, so an edited line keeps the document's
  // exact letters. A subset holds only the letters the document uses, so the font is used only when it has
  // every letter of the new text; spaces it has no glyph for become gaps of the document's own word spacing.
  const fontRegs = new Map(); // doc id -> { recs: [...], byFont: Map(font pointer -> rec), scanned: Set(page), all }

  function fontReg(id) {
    let r = fontRegs.get(id);
    if (!r) fontRegs.set(id, (r = { recs: [], byFont: new Map(), scanned: new Set(), all: false }));
    return r;
  }

  // BaseFont name -> { kind: "truetype" | "cff" | "type1" | "type3" | null (not embedded), flags }, for the
  // fonts in a page's resources and in the forms (XObjects) it draws.
  function pageFontFacts(page) {
    const facts = new Map();
    const seen = new Set();
    const put = (name, fact) => { if (name && !facts.has(name)) facts.set(name, fact); };
    const walk = (res, depth) => {
      if (!res || res.isNull() || !res.isDictionary() || depth > 4) return;
      const fonts = res.get("Font");
      if (fonts.isDictionary()) fonts.forEach((f) => {
        if (!f.isDictionary()) return;
        const k = f.isIndirect() ? f.asIndirect() : 0;
        if (k) { if (seen.has("f" + k)) return; seen.add("f" + k); }
        const sub = nameOf(f.get("Subtype"));
        let desc = f.get("FontDescriptor"), inner = "";
        if (sub === "Type0") {
          const d = f.get("DescendantFonts");
          const d0 = d.isArray() && d.length ? d.get(0) : null;
          if (d0 && d0.isDictionary()) { desc = d0.get("FontDescriptor"); inner = nameOf(d0.get("BaseFont")); }
        }
        let kind = sub === "Type3" ? "type3" : null, flags = 0;
        if (desc.isDictionary()) {
          if (!desc.get("FontFile2").isNull()) kind = "truetype";
          else if (!desc.get("FontFile3").isNull()) kind = "cff";
          else if (!desc.get("FontFile").isNull()) kind = "type1";
          const fl = desc.get("Flags");
          if (fl.isNumber()) flags = fl.asNumber() | 0;
        }
        const fact = { kind, flags, described: desc.isDictionary() };
        put(nameOf(f.get("BaseFont")), fact);
        put(inner, fact);
      });
      const xo = res.get("XObject");
      if (xo.isDictionary()) xo.forEach((x) => {
        const k = x.isIndirect() ? x.asIndirect() : 0;
        if (!k || seen.has("x" + k)) return;
        seen.add("x" + k);
        if (x.isStream() && nameOf(x.get("Subtype")) === "Form") walk(x.get("Resources"), depth + 1);
      });
    };
    try { walk(page.getObject().getInheritable("Resources"), 0); } catch { /* a broken page: no fonts to reuse */ }
    return facts;
  }

  // Runs a page once: the fonts of its visible text go into the document's font list (first time only),
  // and the places of invisible text (an OCR layer) come back as x0, y0, x1, y1, ... as in invisibleGlyphs.
  function scanPage(id, index, page) {
    const reg = fontReg(id);
    const fresh = !reg.scanned.has(index);
    reg.scanned.add(index);
    const facts = fresh ? pageFontFacts(page) : null;
    const pts = [];
    const visible = (text) => {
      if (!fresh) return;
      let prev = null;
      text.walk({
        showGlyph(f, trm, gid, ucs) {
          let rec = reg.byFont.get(f.pointer);
          if (!rec) {
            const fact = facts.get(f.getName()) || null;
            rec = { id: reg.recs.length, font: f, name: f.getName(), kind: fact ? fact.kind : null, flags: fact ? fact.flags : 0, described: Boolean(fact?.described), glyph: new Map(), lig: new Set(), gaps: [] };
            reg.recs.push(rec);
            reg.byFont.set(f.pointer, rec);
          }
          if (gid < 0) { // more letters of the glyph before: a ligature, never used for a single letter
            if (prev && prev.rec === rec) { rec.lig.add(prev.gid); if (rec.glyph.get(prev.ucs) === prev.gid) rec.glyph.delete(prev.ucs); }
            return;
          }
          if (ucs > 0 && !rec.lig.has(gid) && !rec.glyph.has(ucs)) rec.glyph.set(ucs, gid);
          // the gap between words, for fonts whose text draws no space glyph
          if (prev && prev.rec === rec && ucs !== 32 && prev.ucs !== 32 && rec.gaps.length < 200 && trm[0] > 0 && Math.abs(trm[5] - prev.y) < 0.01 * trm[0]) {
            const gap = (trm[4] - prev.x) / trm[0] - rec.font.advanceGlyph(prev.gid, 0);
            if (gap > 0.12 && gap < 1.5) rec.gaps.push(gap);
          }
          prev = { rec, gid, ucs, x: trm[4], y: trm[5] };
        },
      });
    };
    const dev = new mupdf.Device({
      fillText(text) { visible(text); },
      strokeText(text) { visible(text); },
      clipText(text) { visible(text); },
      ignoreText(text, ctm) {
        text.walk({
          showGlyph(f, trm) { pts.push(trm[4] * ctm[0] + trm[5] * ctm[2] + ctm[4], trm[4] * ctm[1] + trm[5] * ctm[3] + ctm[5]); },
        });
      },
    });
    try { page.run(dev, mupdf.Matrix.identity); } catch { /* a broken page: what was read so far counts */ } finally { dev.close(); }
    return pts;
  }

  // How to write lines of text with a font of a document: per line, glyph ids, and gaps (in em) for spaces
  // the font has no glyph for. The other pages are read when a letter was not seen on the pages read so far.
  // { missing: "xy" } when the font lacks letters; null when the font cannot be written with.
  function ownPlan(id, fid, name, lines) {
    const reg = fontRegs.get(id);
    const rec = reg && docs.has(id) ? reg.recs[fid] : null;
    if (!rec || rec.kind !== "truetype" || rec.broken || (name && rec.name !== name)) return null;
    const lack = () => {
      const miss = new Set();
      for (const l of lines) for (const ch of l.replace(/\t/g, "    ")) {
        const cp = ch.codePointAt(0);
        if (cp > 32 && cp !== 160 && !rec.glyph.has(cp)) miss.add(ch);
      }
      return miss;
    };
    let miss = lack();
    if (miss.size && !reg.all) {
      const doc = entry(id).doc;
      const n = Math.min(doc.countPages(), 3000);
      for (let i = 0; i < n; i++) if (!reg.scanned.has(i)) { try { scanPage(id, i, doc.loadPage(i)); } catch { /* skip a broken page */ } }
      reg.all = true;
      miss = lack();
    }
    if (miss.size) return { missing: [...miss].join("") };
    const space = rec.glyph.has(32) ? rec.glyph.get(32) : null;
    const gaps = rec.gaps.slice().sort((a, b) => a - b);
    const gap = gaps.length ? gaps[gaps.length >> 1] : 0.25;
    return {
      rec,
      lines: lines.map((l) => {
        const items = [];
        for (const ch of l.replace(/\t/g, "    ")) {
          const cp = ch.codePointAt(0);
          if (cp < 32) continue;
          if ((cp === 32 || cp === 160) && !rec.glyph.has(cp)) items.push(space != null ? { gid: space, ucs: 32 } : { gap });
          else items.push({ gid: rec.glyph.get(cp), ucs: cp });
        }
        return items;
      }),
    };
  }

  // A ToUnicode map for a document font written again: the font's own table can be missing or wrong in a
  // subset, and then copying or searching the edited words would give other letters than the ones you see.
  function toUnicodeCMap(rec) {
    const pairs = [];
    const done = new Set();
    for (const [ucs, gid] of rec.glyph) {
      if (done.has(gid)) continue;
      done.add(gid);
      const u = String.fromCodePoint(ucs);
      let h = "";
      for (let i = 0; i < u.length; i++) h += u.charCodeAt(i).toString(16).padStart(4, "0");
      pairs.push(`<${gid.toString(16).padStart(4, "0")}> <${h}>`);
    }
    const out = ["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def", "/CMapName /Adobe-Identity-UCS def", "/CMapType 2 def",
      "1 begincodespacerange", "<0000> <FFFF>", "endcodespacerange"];
    for (let i = 0; i < pairs.length; i += 100) {
      const part = pairs.slice(i, i + 100);
      out.push(`${part.length} beginbfchar`, ...part, "endbfchar");
    }
    out.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
    return out.join("\n");
  }

  const ownRefs = new WeakMap(); // output doc -> Map(rec -> font ref)
  function ownRef(doc, rec) {
    let m = ownRefs.get(doc);
    if (!m) ownRefs.set(doc, (m = new Map()));
    if (!m.has(rec)) {
      let ref = null;
      try {
        ref = doc.addFont(rec.font);
        ref.put("ToUnicode", doc.addStream(toUnicodeCMap(rec), {}));
      } catch (err) {
        rec.broken = true;
        host.warn?.("A font of the document could not be written again: " + (err?.message || err));
        ref = null;
      }
      m.set(rec, ref);
    }
    return m.get(rec);
  }

  // A picture of words written with a font of the document (scale: pixels per point), to show an edited line
  // as it will be saved. { png, width, height, top } in page units (top: from the picture's top edge to the
  // first baseline); { missing } when the font lacks letters; null when it cannot be used.
  function ownText(id, fid, name, text, size, color, scale = 4) {
    const plan = ownPlan(id, fid, name, String(text).split("\n"));
    if (!plan || !plan.rec) return plan;
    const f = plan.rec.font, lh = 1.2 * size;
    let wmax = 0;
    const rows = plan.lines.map((items) => {
      let x = 0;
      const g = [];
      for (const it of items) {
        if (it.gid != null) { g.push([it.gid, x, it.ucs]); x += f.advanceGlyph(it.gid, 0) * size; } else x += it.gap * size;
      }
      wmax = Math.max(wmax, x);
      return g;
    });
    const top = size * 1.15, W = wmax + size * 0.3, H = top + (rows.length - 1) * lh + size * 0.45;
    const s = Math.max(0.5, Math.min(scale, 8000 / W, 4000 / H));
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.ceil(W * s), Math.ceil(H * s)], true);
    pix.clear();
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    const t = new mupdf.Text();
    rows.forEach((g, k) => { for (const [gid, x, ucs] of g) t.showGlyph(f, [size, 0, 0, -size, x, top + k * lh], gid, ucs || 0, 0); });
    try { dev.fillText(t, [s, 0, 0, s, 0, 0], mupdf.ColorSpace.DeviceRGB, (color || [0, 0, 0]).slice(0, 3), 1); } finally { dev.close(); }
    const png = new Uint8Array(pix.asPNG());
    return { png, width: pix.getWidth() / s, height: pix.getHeight() / s, top };
  }

  // Text lines with position, size and font hints: used by "Edit text" and copy.
  // `invisible` marks lines of an OCR text layer: the words you see there are pixels of a picture.
  function lines(id, index) {
    const page = entry(id).doc.loadPage(index);
    const hidden = scanPage(id, index, page);
    const reg = fontReg(id);
    const st = page.toStructuredText("preserve-whitespace");
    const isHidden = (o) => {
      for (let i = 0; i < hidden.length; i += 2) if (Math.abs(hidden[i] - o[0]) < 0.75 && Math.abs(hidden[i + 1] - o[1]) < 0.75) return true;
      return false;
    };
    const out = [];
    let cur = null;
    st.walk({
      beginLine(bbox, wmode, dir) {
        cur = { bbox, wmode, dir, text: "", size: 0, origin: null, font: null, color: null, origins: [], gw: 0 };
      },
      onChar(c, origin, f, size, quad, color) {
        if (!cur) return;
        if (!cur.origin) {
          cur.origin = origin;
          // fid: the font's place in the document's font list; own: it can be written with again
          const rec = reg.byFont.get(f.pointer);
          cur.font = {
            name: f.getName(), bold: f.isBold(), serif: f.isSerif(), mono: f.isMono(), italic: f.isItalic(),
            fid: rec ? rec.id : -1, own: Boolean(rec && rec.kind === "truetype"),
            serifFlag: rec && rec.described ? Boolean(rec.flags & 2) : null, fixedFlag: rec && rec.described ? Boolean(rec.flags & 1) : null,
          };
          cur.color = color;
        }
        // the letters' widths, to find an open font with the same widths when the font is not reused
        if (c.trim()) { cur.origins.push(origin); cur.gw += Math.hypot(quad[2] - quad[0], quad[3] - quad[1]); }
        cur.text += c;
        cur.size = Math.max(cur.size, size);
      },
      endLine() {
        if (cur && cur.text.trim()) {
          const o = cur.origins;
          const probe = hidden.length ? [o[0], o[o.length >> 1], o[o.length - 1]].filter(Boolean) : [];
          cur.invisible = probe.length > 0 && probe.filter(isHidden).length * 2 > probe.length;
          delete cur.origins;
          out.push(cur);
        }
        cur = null;
      },
    });
    return out;
  }

  // Every word with its box (page space, top-left origin), in reading order: for comparing
  // documents and for rebuilding tables. A gap without a space also ends a word (table cells).
  function words(id, indexes) {
    const { doc } = entry(id);
    const list = indexes || [...Array(doc.countPages()).keys()];
    return list.map((i) => {
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const st = page.toStructuredText("preserve-whitespace");
      const out = [];
      let line = -1, cur = null;
      const flush = () => { if (cur && cur.t.trim()) out.push(cur); cur = null; };
      st.walk({
        beginLine() { flush(); line++; },
        onChar(c, origin, f, size, q) {
          if (/\s/.test(c)) return flush();
          const x0 = Math.min(q[0], q[4]) - b[0], x1 = Math.max(q[2], q[6]) - b[0];
          const y0 = Math.min(q[1], q[3]) - b[1], y1 = Math.max(q[5], q[7]) - b[1];
          if (cur && x0 - cur.x1 > size * 0.35) flush();
          if (!cur) cur = { t: "", page: i, line, x0, y0, x1, y1, size, bold: f.isBold() || /bold|black|heavy|semibold/i.test(f.getName()) };
          cur.t += c;
          cur.x1 = Math.max(cur.x1, x1); cur.y0 = Math.min(cur.y0, y0); cur.y1 = Math.max(cur.y1, y1); cur.size = Math.max(cur.size, size);
        },
        endLine() { flush(); },
      });
      flush();
      return { index: i, w: b[2] - b[0], h: b[3] - b[1], words: out };
    });
  }

  // For PowerPoint: each page as a picture without its text, plus its visible text lines in styled runs.
  function slidesData(id, indexes, dpi, onProgress = () => {}) {
    const { doc } = entry(id);
    const list = indexes || [...Array(doc.countPages()).keys()];
    const bare = cloneDoc(doc);
    const scale = dpi / 72;
    try {
      return list.map((i, k) => {
        // the picture: remove only the text, keep images and drawings
        const tp = bare.loadPage(i);
        const annot = tp.createAnnotation("Redact");
        annot.setRect(tp.getBounds());
        annot.update();
        tp.applyRedactions(false, 0, 0, 0);
        const pix = bare.loadPage(i).toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
        const bg = new Uint8Array(pix.asJPEG(82));
        pix.destroy?.();
        // the text: visible lines only (on a scan the words are already in the picture)
        const page = doc.loadPage(i);
        const b = page.getBounds();
        const hidden = invisibleGlyphs(page);
        const isHidden = (o) => {
          for (let j = 0; j < hidden.length; j += 2) if (Math.abs(hidden[j] - o[0]) < 0.75 && Math.abs(hidden[j + 1] - o[1]) < 0.75) return true;
          return false;
        };
        const lines = [];
        let line = null;
        page.toStructuredText("preserve-whitespace").walk({
          beginLine(bbox, wmode, dir) { line = { x0: bbox[0] - b[0], y0: bbox[1] - b[1], x1: bbox[2] - b[0], y1: bbox[3] - b[1], spans: [], skip: wmode !== 0 || Math.abs(dir[1]) > 0.01 }; },
          onChar(c, origin, f, size, quad, color) {
            if (!line || line.skip) return;
            if (!line.checked) { line.checked = true; if (hidden.length && isHidden(origin)) { line.skip = true; return; } }
            const name = f.getName();
            const sp = {
              text: c, size: Math.round(size * 2) / 2, color,
              bold: f.isBold() || /bold|black|heavy|semibold/i.test(name), italic: f.isItalic() || /italic|oblique/i.test(name),
              serif: f.isSerif(), mono: f.isMono(), font: name,
            };
            const last = line.spans[line.spans.length - 1];
            if (last && last.size === sp.size && last.bold === sp.bold && last.italic === sp.italic && last.font === sp.font && String(last.color) === String(sp.color)) last.text += c;
            else line.spans.push(sp);
          },
          endLine() {
            if (line && !line.skip && line.spans.some((s) => s.text.trim())) {
              const last = line.spans[line.spans.length - 1];
              last.text = last.text.replace(/\s+$/, "");
              delete line.skip; delete line.checked;
              lines.push(line);
            }
            line = null;
          },
        });
        onProgress({ done: k + 1, total: list.length });
        return { w: b[2] - b[0], h: b[3] - b[1], bg, lines };
      });
    } finally {
      bare.destroy?.();
    }
  }

  // Digital signature, step 1: adds a signature field whose value has room for the signature
  // (/Contents, all zeros) and a byte range still to fill in, saved as an incremental update so
  // every byte before it stays as it is. The app then fills in the byte range and the signature.
  // opts: { page, rect (page space, as the viewer shows it; null: invisible), name, reason, location, date, size }
  function prepareSignature(bytes, opts = {}) {
    const doc = new mupdf.PDFDocument(bytes);
    try {
      if (doc.needsPassword()) throw new Error("the PDF has a password");
      const size = opts.size || 12288;
      const index = Math.max(0, Math.min(doc.countPages() - 1, opts.page || 0));
      const pageObj = doc.findPage(index);
      const page = doc.loadPage(index);
      let rect = [0, 0, 0, 0];
      if (opts.rect) rect = mupdf.Rect.transform(opts.rect, mupdf.Matrix.invert(page.getTransform()));
      const arr = (vals, real = false) => { const a = doc.newArray(); for (const v of vals) a.push(real ? doc.newReal(v) : doc.newInteger(v)); return a; };
      const sig = doc.newDictionary();
      sig.put("Type", doc.newName("Sig"));
      sig.put("Filter", doc.newName("Adobe.PPKLite"));
      sig.put("SubFilter", doc.newName("ETSI.CAdES.detached"));
      sig.put("ByteRange", arr([0, 1000000000, 1000000000, 1000000000]));
      sig.put("Contents", doc.newByteString(new Uint8Array(size)));
      if (opts.date) sig.put("M", doc.newString(opts.date));
      if (opts.name) sig.put("Name", doc.newString(opts.name));
      if (opts.reason) sig.put("Reason", doc.newString(opts.reason));
      if (opts.location) sig.put("Location", doc.newString(opts.location));
      const sigRef = doc.addObject(sig);
      // the field and its widget (one object), with an empty appearance: the visible box, if any,
      // is already drawn on the page and is part of what gets signed
      const w = rect[2] - rect[0], ht = rect[3] - rect[1];
      const ap = doc.newDictionary();
      ap.put("Type", doc.newName("XObject"));
      ap.put("Subtype", doc.newName("Form"));
      ap.put("BBox", arr([0, 0, Math.max(0, w), Math.max(0, ht)], true));
      const apRef = doc.addStream(new mupdf.Buffer(), ap);
      const apDict = doc.newDictionary();
      apDict.put("N", apRef);
      const existing = [];
      const af0 = doc.getTrailer().get("Root").get("AcroForm");
      if (!af0.isNull() && af0.get("Fields").isArray()) af0.get("Fields").forEach((f) => existing.push(f.get("T").isString() ? f.get("T").asString() : ""));
      let k = 1;
      while (existing.includes(`Signature${k}`)) k++;
      const field = doc.newDictionary();
      field.put("Type", doc.newName("Annot"));
      field.put("Subtype", doc.newName("Widget"));
      field.put("FT", doc.newName("Sig"));
      field.put("T", doc.newString(`Signature${k}`));
      field.put("F", doc.newInteger(132)); // print, locked
      field.put("Rect", arr(rect, true));
      field.put("AP", apDict);
      field.put("V", sigRef);
      field.put("P", pageObj);
      const fieldRef = doc.addObject(field);
      let annots = pageObj.get("Annots");
      if (!annots.isArray()) { annots = doc.newArray(); pageObj.put("Annots", annots); }
      annots.push(fieldRef);
      const root = doc.getTrailer().get("Root");
      let af = root.get("AcroForm");
      if (af.isNull()) {
        const d = doc.newDictionary();
        d.put("Fields", doc.newArray());
        root.put("AcroForm", doc.addObject(d));
        af = root.get("AcroForm");
      }
      if (!af.get("Fields").isArray()) af.put("Fields", doc.newArray());
      af.get("Fields").push(fieldRef);
      af.put("SigFlags", doc.newInteger(3));
      const saved = doc.saveToBuffer("incremental");
      const out = new Uint8Array(saved.asUint8Array());
      saved.destroy?.();
      return { bytes: out, size, original: bytes.length };
    } finally {
      doc.destroy?.();
    }
  }

  // Signatures already in a PDF (for the warning that changing it breaks them).
  function signatures(id) {
    const { doc } = entry(id);
    const out = [];
    const af = doc.getTrailer().get("Root").get("AcroForm");
    if (af.isNull() || !af.get("Fields").isArray()) return out;
    af.get("Fields").forEach((f) => {
      const v = f.get("V");
      if (f.get("FT").isName() && f.get("FT").asName() === "Sig" && !v.isNull()) out.push({ name: v.get("Name").isString() ? v.get("Name").asString() : "", date: v.get("M").isString() ? v.get("M").asString() : "" });
    });
    return out;
  }

  // The signatures with what a check needs: the byte ranges each one covers and the signature itself (CMS).
  // The check runs in sigcheck.js; rangeDigest() hashes the covered bytes here, where the file is.
  function signatureData(id) {
    const e = entry(id);
    const out = [];
    const af = e.doc.getTrailer().get("Root").get("AcroForm");
    if (af.isNull() || !af.get("Fields").isArray()) return out;
    const visit = (f, ft, depth) => {
      const type = f.get("FT").isName() ? f.get("FT").asName() : ft;
      const kids = f.get("Kids");
      if (kids.isArray() && depth < 5) kids.forEach((k) => visit(k, type, depth + 1));
      const v = f.get("V");
      if (type !== "Sig" || !v.isDictionary()) return;
      const text = (k) => (v.get(k).isString() ? v.get(k).asString() : "");
      const br = v.get("ByteRange");
      out.push({
        field: f.get("T").isString() ? f.get("T").asString() : "",
        name: text("Name"), date: text("M"), reason: text("Reason"), location: text("Location"),
        subFilter: v.get("SubFilter").isName() ? v.get("SubFilter").asName() : "",
        byteRange: br.isArray() && br.length === 4 ? [0, 1, 2, 3].map((i) => br.get(i).asNumber()) : null,
        contents: v.get("Contents").isString() ? v.get("Contents").asByteString() : new Uint8Array(),
        fileLength: e.original ? e.original.length : 0,
      });
    };
    af.get("Fields").forEach((f) => visit(f, null, 0));
    return out;
  }

  async function rangeDigest(id, byteRange, hash) {
    const b = entry(id).original;
    if (!b || !byteRange) return null;
    const [a, al, c, cl] = byteRange;
    if (a < 0 || al < 0 || c < 0 || cl < 0 || a + al > b.length || c + cl > b.length) return null;
    const data = new Uint8Array(al + cl);
    data.set(b.subarray(a, a + al), 0);
    data.set(b.subarray(c, c + cl), al);
    return new Uint8Array(await crypto.subtle.digest(hash, data));
  }

  function selection(id, index, p, q) {
    const st = entry(id).doc.loadPage(index).toStructuredText("preserve-whitespace");
    return { quads: st.highlight(p, q, 500), text: st.copy(p, q) };
  }

  function search(id, needle, maxHits = 500) {
    const { doc } = entry(id);
    const hits = [];
    const n = doc.countPages();
    for (let i = 0; i < n && hits.length < maxHits; i++) {
      // Like people search: "sahin" finds "Şahin", "isik" finds "Işık".
      const found = doc.loadPage(i).search(needle, "ignore-case,ignore-diacritics");
      for (const quads of found) hits.push({ page: i, quads });
    }
    return hits;
  }

  function text(id, indexes) {
    const { doc } = entry(id);
    const list = indexes || [...Array(doc.countPages()).keys()];
    return list.map((i) => doc.loadPage(i).toStructuredText("preserve-whitespace").asText()).join("\n\f");
  }

  /* ---------- comments ---------- */

  const NOT_COMMENTS = new Set(["Popup", "Link", "Widget", "Redact"]);
  const TEXT_MARKUP = new Set(["Highlight", "Underline", "StrikeOut", "Squiggly"]);
  const tryGet = (fn, fallback = null) => { try { return fn() ?? fallback; } catch { return fallback; } };

  // The words under highlight quads (each quad: upper-left, upper-right, lower-left, lower-right corners).
  function textUnder(st, quads) {
    const boxes = (quads || []).map((q) => [Math.min(q[0], q[2], q[4], q[6]), Math.min(q[1], q[3], q[5], q[7]), Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7])]);
    if (!boxes.length) return "";
    let out = "", line = "";
    st.walk({
      beginLine() { line = ""; },
      onChar(c, origin, font, size, q) {
        const cx = (q[0] + q[2] + q[4] + q[6]) / 4, cy = (q[1] + q[3] + q[5] + q[7]) / 4;
        if (boxes.some((b) => cx >= b[0] && cx <= b[2] && cy >= b[1] && cy <= b[3])) line += c;
      },
      endLine() { if (line.trim()) out += (out ? " " : "") + line.trim(); },
    });
    return out.replace(/\s+/g, " ").trim();
  }

  // The comments a file already has, page by page: what they are, who wrote them, when, and where.
  // `i` is the comment's place in the page's list of annotations (render and build use the same list).
  function annots(id) {
    const { doc } = entry(id);
    const out = [];
    for (let p = 0, n = doc.countPages(); p < n; p++) {
      const page = doc.loadPage(p);
      const list = page.getAnnotations();
      if (!list.length) continue;
      const nums = list.map((a) => tryGet(() => a.getObject().asIndirect(), -1));
      let st = null;
      list.forEach((a, i) => {
        const type = tryGet(() => a.getType(), "");
        if (!type || NOT_COMMENTS.has(type)) return;
        const real = (d) => (d && Number.isFinite(d.getTime()) && d.getTime() > 0 ? d : null); // no date: not 1 January 1970
        const date = real(tryGet(() => a.getModificationDate())) || real(tryGet(() => a.getCreationDate()));
        const item = {
          page: p, i, type,
          intent: tryGet(() => a.getIntent(), ""),
          contents: tryGet(() => a.getContents(), ""),
          author: tryGet(() => a.getAuthor(), ""),
          date: date && Number.isFinite(date.getTime()) ? date.getTime() : null,
          rect: tryGet(() => a.getBounds(), [0, 0, 0, 0]),
          color: tryGet(() => a.getColor(), []),
          hidden: (tryGet(() => a.getFlags(), 0) & 2) !== 0,
        };
        const o = a.getObject();
        const state = strOf(o.get("State"));
        if (state) { item.state = state; item.stateModel = strOf(o.get("StateModel")) || "Review"; }
        const irt = tryGet(() => a.getObject().get("IRT"));
        if (irt && irt.isIndirect()) item.irt = nums.indexOf(irt.asIndirect());
        if (TEXT_MARKUP.has(type)) {
          st ??= page.toStructuredText("preserve-whitespace");
          item.marked = textUnder(st, tryGet(() => a.getQuadPoints(), []));
        }
        out.push(item);
      });
    }
    return out;
  }

  // The words under each of several highlights on one page.
  function markedText(id, index, list) {
    const st = entry(id).doc.loadPage(index).toStructuredText("preserve-whitespace");
    return list.map((quads) => textUnder(st, quads));
  }

  // Where an insertion goes: the nearest gap between two letters on the line at `pt`.
  function caretAt(id, index, pt) {
    const st = entry(id).doc.loadPage(index).toStructuredText("preserve-whitespace");
    let best = null;
    st.walk({
      onChar(c, origin, font, size, q) {
        const y0 = Math.min(q[1], q[3]), y1 = Math.max(q[5], q[7]);
        if (pt[1] < y0 - 2 || pt[1] > y1 + 2) return;
        for (const x of [Math.min(q[0], q[4]), Math.max(q[2], q[6])]) {
          const d = Math.abs(x - pt[0]);
          if (d < 30 && (!best || d < best.d)) best = { d, x, top: y0, bottom: y1 };
        }
      },
    });
    return best && { x: best.x, top: best.top, bottom: best.bottom };
  }

  // A summary of the comments as a new PDF. The app sends finished lines (translated, dates written out):
  // { title, sub, groups: [{ heading, items: [{ kind, who, color, quote, text }] }], footer: "{n}/{total}" }
  async function commentSummary(spec) {
    const doc = new mupdf.PDFDocument();
    const W = 595.28, H = 841.89, M = 56, BOTTOM = H - 64, WIDTH = W - 2 * M;
    const ink = [0.11, 0.11, 0.13], grey = [0.38, 0.39, 0.42], rule = [0.82, 0.82, 0.85];
    const sheets = [];
    let cb = null, y = 0;
    const newPage = () => {
      doc.insertPage(-1, doc.addPage([0, 0, W, H], 0, doc.newDictionary(), ""));
      const page = doc.loadPage(doc.countPages() - 1);
      cb = contentBuilder(doc, page);
      sheets.push(cb);
      y = M;
    };
    const wrap = async (str, key, size, width) => {
      const lines = [];
      for (const para of String(str || "").split(/\r?\n/)) {
        let line = "";
        for (const word of para.split(/\s+/).filter(Boolean)) {
          const next = line ? line + " " + word : word;
          if (!line || (await measure(key, next, size)) <= width) { line = next; continue; }
          lines.push(line);
          line = word;
        }
        lines.push(line);
      }
      return lines;
    };
    const room = (need) => { if (!cb || y + need > BOTTOM) newPage(); };
    const write = async (lines, key, size, color, x = M, lh = 1.35) => {
      for (const ln of lines) {
        room(size * lh);
        y += size * lh;
        if (ln) await drawText(doc, cb, { x, y: y - size * 0.3, size, font: key, color, lines: [ln] });
      }
    };
    newPage();
    await write(await wrap(spec.title, "sans-bold", 16, WIDTH), "sans-bold", 16, ink);
    await write(await wrap(spec.sub, "sans", 9, WIDTH), "sans", 9, grey);
    y += 10;
    for (const g of spec.groups || []) {
      room(60);
      y += 12;
      await write([g.heading], "sans-bold", 11.5, ink);
      cb.ops.push(`q ${rgb(rule)} RG 0.6 w ${num(M)} ${num(y + 4)} m ${num(W - M)} ${num(y + 4)} l S Q`);
      y += 8;
      for (const it of g.items) {
        const quote = it.quote ? await wrap(`“${it.quote}”`, "sans", 9.5, WIDTH - 14) : [];
        const text = it.text ? await wrap(it.text, "sans", 10, WIDTH - 14) : [];
        room(20 + Math.min(3, quote.length + text.length) * 13);
        // a square in the comment's colour, its kind in bold, then who and when
        y += 13;
        const c = it.color && it.color.length === 3 ? it.color : grey;
        cb.ops.push(`q ${rgb(c)} rg ${num(M)} ${num(y - 8.5)} 7 7 re f Q`);
        await drawText(doc, cb, { x: M + 12, y: y - 1.5, size: 9.5, font: "sans-bold", color: ink, lines: [it.kind] });
        if (it.who) await drawText(doc, cb, { x: M + 12 + (await measure("sans-bold", it.kind, 9.5)) + 8, y: y - 1.5, size: 9, font: "sans", color: grey, lines: [it.who] });
        await write(quote, "sans", 9.5, grey, M + 14);
        await write(text, "sans", 10, ink, M + 14);
        y += 7;
      }
    }
    if (!(spec.groups || []).length && spec.empty) await write([spec.empty], "sans", 10, grey);
    const total = sheets.length;
    for (let k = 0; k < total; k++) {
      const label = (spec.footer || "{n}/{total}").replace("{n}", String(k + 1)).replace("{total}", String(total));
      const tw = await measure("sans", label, 8);
      await drawText(doc, sheets[k], { x: (W - tw) / 2, y: H - 30, size: 8, font: "sans", color: grey, lines: [label] });
      sheets[k].finish();
    }
    if (spec.title) doc.setMetaData("info:Title", spec.title);
    doc.setMetaData("info:Producer", PRODUCER);
    return new Uint8Array(doc.saveToBuffer("compress,garbage").asUint8Array());
  }

  /* ---------- forms ---------- */

  function widgetInfo(w, i) {
    const type = w.getFieldType();
    const info = {
      i,
      type,
      name: w.getName(),
      label: w.getLabel(),
      rect: w.getBounds(),
      value: w.getValue(),
      readOnly: w.isReadOnly(),
    };
    if (type === "text") {
      info.multiline = w.isMultiline();
      info.maxLen = w.getMaxLen();
      info.password = w.isPassword();
    }
    if (type === "combobox" || type === "listbox") info.options = w.getOptions();
    if (type === "checkbox" || type === "radiobutton") {
      const ap = w.getObject().get("AP").get("N");
      const states = [];
      if (ap && !ap.isNull()) ap.forEach((_, k) => k !== "Off" && states.push(k));
      info.onState = states[0] || "Yes";
      info.checked = info.value !== "Off" && info.value !== "" && info.value === info.onState;
    }
    return info;
  }

  function widgets(id, index) {
    return entry(id).doc.loadPage(index).getWidgets().map(widgetInfo);
  }

  function setWidget(id, index, i, value) {
    const page = entry(id).doc.loadPage(index);
    const w = page.getWidgets()[i];
    if (!w) throw new Error("Field not found");
    const type = w.getFieldType();
    if (type === "text") w.setTextValue(String(value));
    else if (type === "combobox" || type === "listbox") w.setChoiceValue(String(value));
    else if (type === "checkbox" || type === "radiobutton") {
      const on = widgetInfo(w, i).checked;
      if (Boolean(value) !== on) w.toggle();
      // a radio button that may not be switched off (most): no choice in its group, set directly
      if (!value && widgetInfo(w, i).checked) {
        const off = entry(id).doc.newName("Off");
        const o = w.getObject();
        const parent = o.get("Parent");
        (parent.isDictionary() ? parent : o).put("V", off);
        const kids = parent.isDictionary() ? parent.get("Kids") : null;
        if (kids && kids.isArray()) for (let k = 0; k < kids.length; k++) kids.get(k).put("AS", off);
        else o.put("AS", off);
      }
    }
    w.update();
    page.update();
    return page.getWidgets().map(widgetInfo);
  }

  /* ---------- page operations on a source document ---------- */

  function rotate(id, index, delta) {
    const page = entry(id).doc.loadPage(index);
    const obj = page.getObject();
    const cur = obj.getInheritable("Rotate");
    const r = ((((cur.isNull() ? 0 : cur.asNumber()) + delta) % 360) + 360) % 360;
    obj.put("Rotate", r);
    const b = page.getBounds();
    return { w: b[2] - b[0], h: b[3] - b[1] };
  }

  // A second, independent copy of a page, added at the end of its own document (the page list decides
  // where it shows). It shares the page's content and resources, so the file does not grow; comments are
  // copied, form fields stay on the original only (a field can only live in one place).
  function duplicatePage(id, index) {
    const { doc } = entry(id);
    const src = doc.findPage(index);
    const copy = doc.newDictionary();
    src.forEach((v, k) => { if (k !== "Parent" && k !== "Annots") copy.put(k, v); });
    for (const k of ["MediaBox", "CropBox", "Resources", "Rotate"]) {
      if (copy.get(k).isNull()) { const v = src.getInheritable(k); if (!v.isNull()) copy.put(k, v); }
    }
    const annots = src.get("Annots");
    if (annots.isArray()) {
      const list = doc.newArray();
      annots.forEach((a) => {
        const ad = a.resolve();
        const sub = ad.get("Subtype").isNull() ? "" : ad.get("Subtype").asName();
        if (sub === "Widget" || sub === "Popup") return;
        const c = doc.newDictionary();
        ad.forEach((v, k) => { if (k !== "P" && k !== "Popup" && k !== "Parent") c.put(k, v); });
        list.push(doc.addObject(c));
      });
      if (list.length) copy.put("Annots", list);
    }
    doc.insertPage(-1, doc.addObject(copy));
    const n = doc.countPages() - 1;
    const b = doc.loadPage(n).getBounds();
    return { index: n, w: b[2] - b[0], h: b[3] - b[1] };
  }

  // A new size for pages (A4, Letter…), in a copy of the whole file so undo is simply the old file again. The content
  // is scaled to fit and centred (opts.mode "fit") or kept at its size and centred ("center"); comments, links and
  // form fields move along. opts: { w, h (points, portrait), orient: "auto" | "portrait" | "landscape", mode }.
  // Returns the copy and, per page, how positions on screen change: x' = s x + ox, y' = s y + oy.
  function resizePages(id, indexes, opts) {
    const e = entry(id);
    const out = cloneDoc(e.doc);
    const changes = [];
    const dests = [];
    try {
      walkOutline(out, (item) => {
        let d = null;
        if (item.uri && !/^\w[\w+.-]*:/.test(item.uri)) { try { d = out.resolveLinkDestination(item.uri); } catch { d = null; } }
        dests.push(d);
      });
    } catch { /* no bookmarks */ }
    for (const i of indexes) {
      const page = out.loadPage(i);
      const obj = page.getObject();
      const b = page.getBounds();
      const dw = b[2] - b[0], dh = b[3] - b[1];
      let W = Math.min(opts.w, opts.h), H = Math.max(opts.w, opts.h);
      const landscape = opts.orient === "landscape" || (opts.orient !== "portrait" && dw > dh);
      if (landscape) [W, H] = [H, W];
      const s = opts.mode === "center" ? 1 : Math.min(W / dw, H / dh);
      const ub = mupdf.Rect.transform(b, mupdf.Matrix.invert(page.getTransform()));
      const r = obj.getInheritable("Rotate");
      const rot = ((((r.isNumber() ? r.asNumber() : 0) % 360) + 360) % 360);
      const Wu = rot % 180 ? H : W, Hu = rot % 180 ? W : H;
      const tx = (Wu - (ub[2] - ub[0]) * s) / 2 - ub[0] * s, ty = (Hu - (ub[3] - ub[1]) * s) / 2 - ub[1] * s;
      const contents = obj.get("Contents");
      const arr = out.newArray();
      arr.push(out.addStream(`q ${num(s)} 0 0 ${num(s)} ${num(tx)} ${num(ty)} cm\n`, {}));
      if (contents.isArray()) contents.forEach((v) => arr.push(v));
      else if (!contents.isNull()) arr.push(contents);
      arr.push(out.addStream("\nQ\n", {}));
      obj.put("Contents", arr);
      obj.put("MediaBox", [0, 0, Wu, Hu]);
      for (const k of ["CropBox", "BleedBox", "TrimBox", "ArtBox"]) obj.delete(k);
      moveAnnots(out, obj, s, tx, ty);
      changes.push({ index: i, w: W, h: H, s, ox: (W - dw * s) / 2, oy: (H - dh * s) / 2 });
    }
    // bookmarks pointing at a spot on a page that changed: the same spot on the new page (their places were read
    // before the pages changed, in walkOutline's order)
    const moved = new Map(changes.map((c) => [c.index, c]));
    let k = 0;
    try {
      walkOutline(out, (item, it) => {
        const d = dests[k++];
        const c = d && moved.get(d.page);
        if (c && ["XYZ", "FitH", "FitBH", "FitR"].includes(d.type) && Number.isFinite(d.y)) {
          it.update({ ...item, uri: out.formatLinkURI({ ...d, x: Number.isFinite(d.x) ? d.x * c.s + c.ox : 0, y: d.y * c.s + c.oy }) });
        }
      });
    } catch { /* bookmarks that cannot be read stay as they are */ }
    const nid = register(out, e.name);
    return { ...docInfo(nid), changes };
  }

  // Calls fn(item, iterator) for every bookmark, depth first, in the order they are shown.
  function walkOutline(doc, fn) {
    const it = doc.outlineIterator();
    let count = 0;
    const visit = (depth) => {
      for (;;) {
        const item = it.item();
        if (!item || ++count > 5000) return;
        fn(item, it);
        if (depth < 16) { const r = it.down(); if (r === 0) visit(depth + 1); if (r !== -1) it.up(); }
        if (it.next() !== 0) return;
      }
    };
    visit(0);
  }

  // Moves a page's comments, links and fields with its content: p' = s p + t (PDF page space).
  function moveAnnots(doc, obj, s, tx, ty) {
    const arr = obj.get("Annots");
    if (!arr.isArray()) return;
    const pt = (v, i) => (i % 2 ? v * s + ty : v * s + tx);
    const nums = (a) => { const o = []; a.forEach((v) => o.push(v.isNumber() ? v.asNumber() : 0)); return o; };
    arr.forEach((a) => {
      if (!a.isDictionary()) return;
      const rect = a.get("Rect");
      if (rect.isArray() && rect.length === 4) {
        const q = nums(rect).map(pt);
        a.put("Rect", [Math.min(q[0], q[2]), Math.min(q[1], q[3]), Math.max(q[0], q[2]), Math.max(q[1], q[3])]);
      }
      for (const k of ["QuadPoints", "Vertices", "L", "CL"]) {
        const v = a.get(k);
        if (v.isArray()) a.put(k, nums(v).map(pt));
      }
      const ink = a.get("InkList");
      if (ink.isArray()) {
        const lists = doc.newArray();
        ink.forEach((l) => { if (l.isArray()) lists.push(nums(l).map(pt)); });
        a.put("InkList", lists);
      }
      const rd = a.get("RD");
      if (rd.isArray()) a.put("RD", nums(rd).map((v) => v * s));
      const da = a.get("DA");
      if (s !== 1 && da.isString()) a.put("DA", doc.newString(da.asString().replace(/(\d+(?:\.\d+)?)\s+Tf/, (m, n) => `${num(Number(n) * s)} Tf`)));
    });
  }

  // Crops a page by margins as seen on screen ([top, right, bottom, left], points): sets its CropBox.
  // Returns the new size and the page's own CropBox before, so undo can put exactly that back.
  function cropPage(id, index, m) {
    const { doc } = entry(id);
    const page = doc.loadPage(index);
    const own = page.getObject().get("CropBox");
    const prev = own.isArray() ? [0, 1, 2, 3].map((i) => own.get(i).asNumber()) : null;
    const b = page.getBounds();
    const [top, right, bottom, left] = m.map((x) => Math.max(0, Number(x) || 0));
    const r = [b[0] + left, b[1] + top, b[2] - right, b[3] - bottom];
    if (r[2] - r[0] < 18 || r[3] - r[1] < 18) throw new Error("The margins leave nothing of the page.");
    page.setPageBox("CropBox", r);
    const nb = doc.loadPage(index).getBounds();
    return { prev, w: nb[2] - nb[0], h: nb[3] - nb[1] };
  }

  function setCropBox(id, index, box) {
    const { doc } = entry(id);
    const obj = doc.loadPage(index).getObject();
    if (box) obj.put("CropBox", box); else obj.delete("CropBox");
    const nb = doc.loadPage(index).getBounds();
    return { w: nb[2] - nb[0], h: nb[3] - nb[1] };
  }

  // Empties every form field (or sets it to the default the form itself gives). Returns what each field
  // held before, so undo can fill them in again: [{ index, i, value }] in the setWidget format.
  function resetForm(id) {
    const { doc } = entry(id);
    const before = [];
    for (let index = 0; index < doc.countPages(); index++) {
      const page = doc.loadPage(index);
      let changed = false;
      page.getWidgets().forEach((w, i) => {
        const type = w.getFieldType();
        if (type === "signature" || type === "button" || w.isReadOnly()) return;
        const info = widgetInfo(w, i);
        const dv = w.getObject().getInheritable("DV");
        const def = dv.isNull() ? "" : dv.isName() ? dv.asName() : dv.isString() ? dv.asString() : "";
        if (type === "text") {
          if (info.value === def) return;
          before.push({ index, i, value: info.value });
          w.setTextValue(def);
        } else if (type === "combobox" || type === "listbox") {
          if (info.value === def) return;
          before.push({ index, i, value: info.value });
          w.setChoiceValue(def);
        } else if (type === "checkbox" || type === "radiobutton") {
          const wantOn = def && def !== "Off" && def === info.onState;
          if (info.checked === Boolean(wantOn)) return;
          before.push({ index, i, value: info.checked });
          w.toggle();
        } else return;
        w.update();
        changed = true;
      });
      if (changed) page.update();
    }
    return before;
  }

  function setWidgets(id, list) {
    for (const { index, i, value } of list) setWidget(id, index, i, value);
    return list.length;
  }

  /* ---------- writing content onto pages ---------- */

  function copyDict(doc, src) {
    const d = doc.newDictionary();
    if (src && !src.isNull()) src.resolve().forEach((v, k) => d.put(k, v));
    return d;
  }

  // Appends a Form XObject to the end of a page's content, wrapped so the
  // original drawing state cannot leak into it.
  function appendForm(doc, page, form, under = false) {
    const pageObj = page.getObject();
    const direct = pageObj.get("Resources");
    const res = direct.isNull() || direct.isIndirect() ? copyDict(doc, pageObj.getInheritable("Resources")) : direct;
    const xo = copyDict(doc, res.get("XObject"));
    let name = "AnchorX0";
    for (let i = 1; !xo.get(name).isNull(); i++) name = "AnchorX" + i;
    xo.put(name, form);
    res.put("XObject", xo);
    pageObj.put("Resources", res);
    const contents = pageObj.get("Contents");
    const arr = doc.newArray();
    arr.push(doc.addStream(under ? `q /${name} Do Q\nq\n` : "q\n", {}));
    if (contents.isArray()) contents.forEach((v) => arr.push(v));
    else if (!contents.isNull()) arr.push(contents);
    arr.push(doc.addStream(under ? "\nQ\n" : `\nQ q /${name} Do Q\n`, {}));
    pageObj.put("Contents", arr);
  }

  // A builder for one page's new content, in MuPDF page space (origin top-left, y down, points).
  function contentBuilder(doc, page) {
    const T = page.getTransform();
    const inv = mupdf.Matrix.invert(T);
    const ops = [`${mat(inv)} cm`];
    const res = { Font: {}, XObject: {}, ExtGState: {} };
    const fontNames = new Map();
    const gsNames = new Map();
    let imgCount = 0;
    return {
      ops,
      fontName(key, ref) {
        if (!fontNames.has(key)) {
          const n = "F" + fontNames.size;
          fontNames.set(key, n);
          res.Font[n] = ref;
        }
        return fontNames.get(key);
      },
      gs(alpha, blend) {
        const key = `${alpha}|${blend || ""}`;
        if (!gsNames.has(key)) {
          const n = "G" + gsNames.size;
          gsNames.set(key, n);
          const d = { Type: "ExtGState", ca: alpha, CA: alpha };
          if (blend) d.BM = blend;
          res.ExtGState[n] = doc.addObject(d);
        }
        return gsNames.get(key);
      },
      image(ref) {
        const n = "I" + imgCount++;
        res.XObject[n] = ref;
        return n;
      },
      // under: drawn before the page's own content (a background), not on top of it
      finish({ under = false } = {}) {
        if (ops.length === 1) return false;
        const resources = {};
        for (const k of Object.keys(res)) if (Object.keys(res[k]).length) resources[k] = res[k];
        const ub = mupdf.Rect.transform(page.getBounds(), inv);
        const form = doc.addStream(ops.join("\n"), {
          Type: "XObject",
          Subtype: "Form",
          BBox: [ub[0], ub[1], ub[2], ub[3]],
          Resources: resources,
        });
        appendForm(doc, page, form, under);
        return true;
      },
    };
  }

  const fontRefs = new WeakMap(); // doc -> Map(key -> font ref)
  async function fontRef(doc, key) {
    let m = fontRefs.get(doc);
    if (!m) fontRefs.set(doc, (m = new Map()));
    if (!m.has(key)) m.set(key, doc.addFont(await font(key)));
    return m.get(key);
  }

  // Draws a text block. o: { x, y (baseline of first line), size, font, color, lines[], lineHeight, angle, opacity,
  // invisible, scaleX, slant (lean the letters: italic for a family without an italic cut),
  // own: { src, fid, name } (write with that font of a document when it has every letter; else with o.font) }
  async function drawText(doc, cb, o) {
    const plan = o.own ? ownPlan(o.own.src, o.own.fid, o.own.name, o.lines) : null;
    const ref = plan && plan.rec ? ownRef(doc, plan.rec) : null;
    const f = ref ? null : await font(o.font);
    const fname = ref ? cb.fontName(`own:${o.own.src}:${o.own.fid}`, ref) : cb.fontName(o.font, await fontRef(doc, o.font));
    const size = o.size || 12;
    const lh = (o.lineHeight || 1.2) * size;
    const a = ((o.angle || 0) * Math.PI) / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    const k0 = !ref && o.slant ? SLANT : 0;
    const ops = cb.ops;
    ops.push("q");
    if (o.opacity != null && o.opacity < 1) ops.push(`/${cb.gs(o.opacity)} gs`);
    ops.push(`${rgb(o.color)} rg`);
    o.lines.forEach((line, k) => {
      let show;
      if (ref) {
        // glyph runs, with gaps where the font has no space: [<0012003a> -250 <0041>] TJ
        const parts = [];
        let run = [];
        for (const it of plan.lines[k]) {
          if (it.gid != null) { run.push(it.gid); continue; }
          if (run.length) { parts.push(`<${hex(run)}>`); run = []; }
          parts.push(num(-it.gap * 1000));
        }
        if (run.length) parts.push(`<${hex(run)}>`);
        if (!parts.length) return;
        show = `[${parts.join(" ")}] TJ`;
      } else {
        const gids = glyphIds(f, line);
        if (!gids.length) return;
        show = `<${hex(gids)}> Tj`;
      }
      const x = o.x + k * lh * sin;
      const y = o.y + k * lh * cos;
      const tz = o.scaleX ? ` ${num(o.scaleX * 100)} Tz` : "";
      const tr = o.invisible ? " 3 Tr" : "";
      ops.push(`BT /${fname} ${num(size)} Tf${tz}${tr} ${num(cos)} ${num(-sin)} ${num(k0 * cos - sin)} ${num(-k0 * sin - cos)} ${num(x)} ${num(y)} Tm ${show} ET`);
    });
    ops.push("Q");
  }

  async function measure(key, str, size) {
    const f = await font(key);
    return advance(f, glyphIds(f, str)) * size;
  }

  function pathOps(points, smooth) {
    if (points.length < 4) return "";
    const p = [];
    p.push(`${num(points[0])} ${num(points[1])} m`);
    if (points.length === 4 || !smooth) {
      for (let i = 2; i < points.length; i += 2) p.push(`${num(points[i])} ${num(points[i + 1])} l`);
      return p.join(" ");
    }
    // quadratic smoothing through midpoints, written as cubic curves
    let [x0, y0] = [points[0], points[1]];
    for (let i = 2; i < points.length - 2; i += 2) {
      const cx = points[i], cy = points[i + 1];
      const mx = (cx + points[i + 2]) / 2, my = (cy + points[i + 3]) / 2;
      const c1x = x0 + (2 / 3) * (cx - x0), c1y = y0 + (2 / 3) * (cy - y0);
      const c2x = mx + (2 / 3) * (cx - mx), c2y = my + (2 / 3) * (cy - my);
      p.push(`${num(c1x)} ${num(c1y)} ${num(c2x)} ${num(c2y)} ${num(mx)} ${num(my)} c`);
      x0 = mx; y0 = my;
    }
    p.push(`${num(points[points.length - 2])} ${num(points[points.length - 1])} l`);
    return p.join(" ");
  }

  function ellipseOps(x, y, w, h) {
    const k = 0.5523, rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
    return [
      `${num(cx + rx)} ${num(cy)} m`,
      `${num(cx + rx)} ${num(cy + k * ry)} ${num(cx + k * rx)} ${num(cy + ry)} ${num(cx)} ${num(cy + ry)} c`,
      `${num(cx - k * rx)} ${num(cy + ry)} ${num(cx - rx)} ${num(cy + k * ry)} ${num(cx - rx)} ${num(cy)} c`,
      `${num(cx - rx)} ${num(cy - k * ry)} ${num(cx - k * rx)} ${num(cy - ry)} ${num(cx)} ${num(cy - ry)} c`,
      `${num(cx + k * rx)} ${num(cy - ry)} ${num(cx + rx)} ${num(cy - k * ry)} ${num(cx + rx)} ${num(cy)} c h`,
    ].join(" ");
  }

  async function drawObject(doc, cb, o) {
    const ops = cb.ops;
    switch (o.type) {
      case "text":
        await drawText(doc, cb, o);
        break;
      case "image": {
        const bytes = images.get(o.image);
        if (!bytes) throw new Error("Image data missing");
        const n = cb.image(doc.addImage(new mupdf.Image(bytes)));
        ops.push("q");
        if (o.opacity != null && o.opacity < 1) ops.push(`/${cb.gs(o.opacity)} gs`);
        // rotation about the picture's top-left corner (angle counter-clockwise, as on screen)
        const a = ((o.angle || 0) * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
        ops.push(`${mat([o.w * c, -o.w * sn, -o.h * sn, -o.h * c, o.x + o.h * sn, o.y + o.h * c])} cm /${n} Do Q`);
        break;
      }
      case "rect":
      case "ellipse":
      case "whiteout": {
        const fill = o.type === "whiteout" ? [1, 1, 1] : o.fill;
        const stroke = o.type === "whiteout" ? null : o.stroke;
        if (!fill && !stroke) break;
        ops.push("q");
        if (o.opacity != null && o.opacity < 1) ops.push(`/${cb.gs(o.opacity)} gs`);
        if (fill) ops.push(`${rgb(fill)} rg`);
        if (stroke) ops.push(`${rgb(stroke)} RG ${num(o.lineWidth || 1)} w`);
        const shape = o.type === "ellipse" ? ellipseOps(o.x, o.y, o.w, o.h) : `${num(o.x)} ${num(o.y)} ${num(o.w)} ${num(o.h)} re`;
        ops.push(`${shape} ${fill && stroke ? "B" : fill ? "f" : "S"}`, "Q");
        break;
      }
      case "cloud": {
        if (!o.fill && !o.stroke) break;
        ops.push("q 1 J 1 j");
        if (o.opacity != null && o.opacity < 1) ops.push(`/${cb.gs(o.opacity)} gs`);
        if (o.fill) ops.push(`${rgb(o.fill)} rg`);
        if (o.stroke) ops.push(`${rgb(o.stroke)} RG ${num(o.lineWidth || 1)} w`);
        const segs = cloudSegments(o.x, o.y, o.w, o.h);
        const p = [`${num(segs[0][0])} ${num(segs[0][1])} m`];
        for (const g of segs) p.push(`${num(g[2])} ${num(g[3])} ${num(g[4])} ${num(g[5])} ${num(g[6])} ${num(g[7])} c`);
        ops.push(`${p.join(" ")} h ${o.fill && o.stroke ? "B" : o.fill ? "f" : "S"}`, "Q");
        break;
      }
      case "polygon": {
        if ((!o.fill && !o.stroke) || !o.points || o.points.length < 6) break;
        ops.push("q 1 J 1 j");
        if (o.opacity != null && o.opacity < 1) ops.push(`/${cb.gs(o.opacity)} gs`);
        if (o.fill) ops.push(`${rgb(o.fill)} rg`);
        if (o.stroke) ops.push(`${rgb(o.stroke)} RG ${num(o.lineWidth || 1)} w`);
        const p = [];
        for (let i = 0; i + 1 < o.points.length; i += 2) p.push(`${num(o.points[i])} ${num(o.points[i + 1])} ${i ? "l" : "m"}`);
        ops.push(`${p.join(" ")} h ${o.fill && o.stroke ? "B" : o.fill ? "f" : "S"}`, "Q");
        break;
      }
      case "line": {
        const lw = o.lineWidth || 2;
        ops.push("q 1 J 1 j");
        if (o.opacity != null && o.opacity < 1) ops.push(`/${cb.gs(o.opacity)} gs`);
        ops.push(`${rgb(o.stroke)} RG ${rgb(o.stroke)} rg ${num(lw)} w`);
        let [x1, y1, x2, y2] = [o.x1, o.y1, o.x2, o.y2];
        if (o.arrow) {
          const ang = Math.atan2(y2 - y1, x2 - x1), len = Math.max(8, lw * 4), spread = 0.45;
          const ax = x2 - len * Math.cos(ang - spread), ay = y2 - len * Math.sin(ang - spread);
          const bx = x2 - len * Math.cos(ang + spread), by = y2 - len * Math.sin(ang + spread);
          const ex = x2 - len * 0.8 * Math.cos(ang), ey = y2 - len * 0.8 * Math.sin(ang);
          ops.push(`${num(x1)} ${num(y1)} m ${num(ex)} ${num(ey)} l S`);
          ops.push(`${num(x2)} ${num(y2)} m ${num(ax)} ${num(ay)} l ${num(bx)} ${num(by)} l h f`);
        } else {
          ops.push(`${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
        }
        ops.push("Q");
        break;
      }
      case "ink": {
        ops.push("q 1 J 1 j");
        if (o.opacity != null && o.opacity < 1) ops.push(`/${cb.gs(o.opacity)} gs`);
        ops.push(`${rgb(o.stroke)} RG ${num(o.lineWidth || 2)} w`);
        for (const path of o.paths) {
          const p = pathOps(path, true);
          if (p) ops.push(p + " S");
        }
        ops.push("Q");
        break;
      }
      default:
        break;
    }
  }

  function redact(page, list, mode) {
    // mode "all": remove text, images and covered line art under the box, draw a black box.
    // mode "text": remove only text (used by Edit text), draw nothing.
    for (const r of list) {
      const annot = page.createAnnotation("Redact");
      if (r.quads && r.quads.length) annot.setQuadPoints(r.quads);
      else annot.setRect([r.x, r.y, r.x + r.w, r.y + r.h]);
      annot.update();
    }
    if (mode === "text") page.applyRedactions(false, 0, 0, 0);
    else if (mode === "white") page.applyRedactions(false, 2, 0, 0);
    else page.applyRedactions(true, 2, 1, 0);
  }

  // Comments carry the moment they were made and last changed; without them other apps show a
  // nonsense date (Foxit showed 23 March 1698). Objects from before 1.18 have no time: they get "now".
  function dateComment(annot, o, part = "") {
    const made = new Date(Number.isFinite(o.created) ? o.created : Date.now());
    annot.setCreationDate(made);
    annot.setModificationDate(Number.isFinite(o.modified) ? new Date(o.modified) : made);
    // a name (/NM) of its own, so replies, statuses and comments files (XFDF) can point at it
    const id = String(o.nm || o.id || "").replace(/[^A-Za-z0-9_-]/g, "") || Math.random().toString(36).slice(2, 12);
    annot.getObject().put("NM", "(anchor-" + id + part + ")");
  }

  const MARKUP = { underline: "Underline", strike: "StrikeOut", squiggly: "Squiggly", replace: "StrikeOut" };

  function highlight(doc, page, o) {
    const annot = page.createAnnotation(MARKUP[o.style] || "Highlight");
    annot.setQuadPoints(o.quads);
    annot.setColor(o.color || [1, 0.85, 0.1]);
    if (o.opacity != null) annot.setOpacity(o.opacity);
    annot.setAuthor(o.author || "Anchor PDF");
    if (o.text && o.style !== "replace") annot.setContents(o.text);
    dateComment(annot, o, o.style === "replace" ? "-strike" : "");
    annot.update();
    if (o.style !== "replace") return annot;
    // Replace text, written the way Acrobat and Foxit write it: a caret with the new words after the last
    // struck-out word, and the strike-out grouped under that caret.
    const q = o.quads[o.quads.length - 1];
    const c = caret(page, { x: Math.max(q[0], q[2], q[4], q[6]), top: Math.min(q[1], q[3], q[5], q[7]), bottom: Math.max(q[1], q[3], q[5], q[7]), text: o.text, color: o.color, author: o.author, created: o.created, modified: o.modified });
    const so = annot.getObject();
    so.put("IRT", c.getObject());
    so.put("RT", doc.newName("Group"));
    so.put("IT", doc.newName("StrikeOutTextEdit"));
    return c;
  }

  // Insert text: a caret (^) where the words go in, holding those words.
  function caret(page, o) {
    const annot = page.createAnnotation("Caret");
    annot.setRect(caretBox(o.x, o.top, o.bottom));
    annot.setContents(o.text || "");
    annot.setColor(o.color || [0.11, 0.3, 0.85]);
    annot.setAuthor(o.author || "Anchor PDF");
    dateComment(annot, o);
    annot.update();
    return annot;
  }

  // A text box, or a callout when it has a line to the spot it points at. Other apps can still edit both.
  function freetext(page, o) {
    const annot = page.createAnnotation("FreeText");
    annot.setRect([o.x, o.y, o.x + o.w, o.y + o.h]);
    annot.setContents(o.text || "");
    annot.setDefaultAppearance("Helv", o.size || 12, o.color || [0, 0, 0]);
    annot.setColor(o.fill || []);
    if (o.callout) {
      annot.setIntent("FreeTextCallout");
      annot.setCalloutLine(o.callout);
      annot.setCalloutStyle("OpenArrow");
    }
    annot.setBorderWidth(o.border ?? 1);
    annot.setAuthor(o.author || "Anchor PDF");
    dateComment(annot, o);
    annot.update();
    return annot;
  }

  function note(page, o) {
    const annot = page.createAnnotation("Text");
    annot.setRect([o.x, o.y, o.x + 20, o.y + 20]);
    annot.setContents(o.text || "");
    annot.setColor(o.color || [1, 0.85, 0.1]);
    annot.setAuthor(o.author || "Anchor PDF");
    dateComment(annot, o);
    annot.update();
    return annot;
  }

  // Removes comments that were already in the file, by their place in the page's list of annotations,
  // with their pop-ups and the replies to them.
  function deleteAnnots(page, indexes) {
    const list = page.getAnnotations();
    const nums = new Set(indexes.map((i) => list[i]).filter(Boolean).map((a) => a.getObject().asIndirect()));
    for (const a of list) {
      const irt = a.getObject().get("IRT");
      if (irt && irt.isIndirect() && nums.has(irt.asIndirect())) nums.add(a.getObject().asIndirect());
    }
    for (const a of list) {
      const pop = a.getObject().get("Popup");
      if (nums.has(a.getObject().asIndirect()) && pop && pop.isIndirect()) nums.add(pop.asIndirect());
    }
    // one at a time: a deletion invalidates the other handles of the page's list
    for (let k = 0; k < 500; k++) {
      const a = page.getAnnotations().find((x) => nums.has(x.getObject().asIndirect()));
      if (!a) break;
      page.deleteAnnotation(a);
    }
    // pop-ups are not in that list: take them out of /Annots directly
    const arr = page.getObject().get("Annots");
    if (arr.isArray()) for (let k = arr.length - 1; k >= 0; k--) if (arr.get(k).isIndirect() && nums.has(arr.get(k).asIndirect())) arr.delete(k);
  }

  // A review status (Accepted, Rejected, Cancelled, Completed, or None): the way Acrobat and Foxit keep it,
  // as a hidden reply to the comment with /State and /StateModel.
  function addStatus(page, parent, s) {
    const annot = page.createAnnotation("Text");
    const b = parent.getBounds();
    annot.setRect([b[0], b[1], b[0] + 20, b[1] + 20]);
    annot.setContents(s.text || s.state);
    annot.setAuthor(s.author || "Anchor PDF");
    dateComment(annot, { created: s.created, modified: s.created, id: s.id });
    const o = annot.getObject();
    o.put("IRT", parent.getObject());
    o.put("State", "(" + s.state + ")");
    o.put("StateModel", "(" + (s.model || "Review") + ")");
    annot.setFlags(2 | 4 | 8 | 16); // hidden, print, no zoom, no rotate
    annot.update();
  }

  /* ---------- comments in and out: XFDF and FDF (xfdf.js), reviewers' copies ---------- */

  const COMMENT_SUBTYPES = new Set(["Text", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Stamp", "Caret", "Ink"]);
  const strOf = (o) => {
    try {
      if (!o || o.isNull()) return "";
      if (o.isString()) return o.asString();
      if (o.isName()) return o.asName();
    } catch { /* not readable */ }
    return "";
  };
  const numsOf = (o) => {
    try {
      if (!o || !o.isArray()) return null;
      const a = [];
      for (let i = 0; i < o.length; i++) { const v = o.get(i); if (v.isNumber()) a.push(v.asNumber()); }
      return a;
    } catch { return null; }
  };
  const toRgb = (c) => {
    if (!c || !c.length) return null;
    if (c.length === 1) return [c[0], c[0], c[0]];
    if (c.length === 4) return [(1 - c[0]) * (1 - c[3]), (1 - c[1]) * (1 - c[3]), (1 - c[2]) * (1 - c[3])];
    return c.slice(0, 3);
  };
  // A comment's name (/NM): its own, or one made from its object number (the same within one export).
  const nmOf = (o) => strOf(o.get("NM")) || "anchor-obj-" + (o.isIndirect() ? o.asIndirect() : Math.random().toString(36).slice(2, 10));

  // One comment as a plain record (xfdf.js): the numbers as the file has them (PDF space).
  function annotRecord(o, page) {
    const r = { page, type: nameOf(o.get("Subtype")), rect: numsOf(o.get("Rect")), name: nmOf(o) };
    const c = toRgb(numsOf(o.get("C")));
    if (c) r.color = c;
    const ic = toRgb(numsOf(o.get("IC")));
    if (ic) r.interior = ic;
    const ca = o.get("CA");
    if (ca.isNumber()) r.opacity = ca.asNumber();
    const f = o.get("F");
    if (f.isNumber()) r.flags = f.asNumber();
    for (const [k, key] of [["T", "title"], ["Subj", "subject"], ["M", "date"], ["CreationDate", "creation"], ["Contents", "contents"], ["State", "state"], ["StateModel", "stateModel"], ["DA", "da"], ["DS", "ds"]]) {
      const s = strOf(o.get(k));
      if (s) r[key] = s;
    }
    const irt = o.get("IRT");
    if (irt.isIndirect()) { r.irt = nmOf(irt); r.rt = nameOf(o.get("RT")) === "Group" ? "Group" : "R"; }
    const icon = nameOf(o.get("Name"));
    if (icon) r.icon = icon;
    const quads = numsOf(o.get("QuadPoints"));
    if (quads && quads.length >= 8) r.quads = quads;
    const ink = o.get("InkList");
    if (ink.isArray()) {
      r.ink = [];
      for (let i = 0; i < ink.length; i++) { const g = numsOf(ink.get(i)); if (g && g.length >= 2) r.ink.push(g); }
    }
    const v = numsOf(o.get("Vertices"));
    if (v && v.length >= 4) r.vertices = v;
    const l = numsOf(o.get("L"));
    if (l && l.length === 4) r.line = l;
    const le = o.get("LE");
    if (le.isArray()) r.le = [nameOf(le.get(0)) || "None", nameOf(le.get(1)) || "None"];
    else if (le.isName()) r.le = [le.asName()];
    const bs = o.get("BS");
    if (bs.isDictionary()) {
      const w = bs.get("W");
      if (w.isNumber()) r.width = w.asNumber();
      const s = nameOf(bs.get("S"));
      if (s) r.bstyle = s;
      const d = numsOf(bs.get("D"));
      if (d && d.length) r.dash = d;
    } else {
      const b = numsOf(o.get("Border"));
      if (b && b.length >= 3) r.width = b[2];
    }
    const q = o.get("Q");
    if (q.isNumber()) r.q = q.asNumber();
    const cl = numsOf(o.get("CL"));
    if (cl && cl.length >= 4) r.callout = cl;
    const it = nameOf(o.get("IT"));
    if (it) r.intent = it;
    const rd = numsOf(o.get("RD"));
    if (rd && rd.length === 4) r.rd = rd;
    const sy = nameOf(o.get("Sy"));
    if (sy) r.sy = sy;
    const rot = o.get("Rotate");
    if (rot.isNumber() && rot.asNumber()) r.rotation = rot.asNumber();
    const open = o.get("Open");
    if (open.isBoolean()) r.open = open.asBoolean();
    return r;
  }

  // Every comment of a document (also the hidden status replies), page by page.
  function annotRecords(doc) {
    const out = [];
    for (let p = 0, n = doc.countPages(); p < n; p++) {
      const arr = doc.findPage(p).get("Annots");
      if (!arr.isArray()) continue;
      for (let i = 0; i < arr.length; i++) {
        const o = arr.get(i);
        if (!COMMENT_SUBTYPES.has(nameOf(o.get("Subtype")))) continue;
        try { out.push(annotRecord(o, p)); } catch { /* a comment that cannot be read is left out */ }
      }
    }
    return out;
  }

  // The file's ID (two byte strings), as hex, for the <ids> of XFDF and the /ID of FDF.
  function fileIds(doc) {
    try {
      const id = doc.getTrailer().get("ID");
      if (!id.isArray() || !id.length) return null;
      const hexOf = (o) => [...o.asByteString()].map((ch) => (ch.charCodeAt(0) & 255).toString(16).padStart(2, "0")).join("").toUpperCase();
      return [hexOf(id.get(0)), hexOf(id.length > 1 ? id.get(1) : id.get(0))];
    } catch { return null; }
  }

  // Comments read from an XFDF file, put on one page. Skips one the page already has (same name).
  // Returns the object numbers of the new ones (undo takes them away with removeAnnots).
  function addAnnots(id, index, recs) {
    const { doc } = entry(id);
    const page = doc.loadPage(index);
    const byName = new Map();
    for (const a of page.getAnnotations()) { const nm = strOf(a.getObject().get("NM")); if (nm) byName.set(nm, a.getObject()); }
    const str = (s) => doc.newString(String(s));
    const made = [];
    for (const r of recs) {
      if (!COMMENT_SUBTYPES.has(r.type) || !r.rect || r.rect.length !== 4) continue;
      if (r.name && byName.has(r.name)) continue;
      let annot;
      try { annot = page.createAnnotation(r.type); } catch { continue; }
      const o = annot.getObject();
      o.put("Rect", r.rect);
      if (r.color) o.put("C", r.color);
      if (r.interior) o.put("IC", r.interior);
      if (r.opacity != null) o.put("CA", r.opacity);
      o.put("F", r.flags ?? 4);
      const nm = r.name || `anchor-${Date.now().toString(36)}-${made.length}`;
      o.put("NM", str(nm));
      if (r.title) o.put("T", str(r.title));
      if (r.subject) o.put("Subj", str(r.subject));
      if (r.date) o.put("M", str(r.date));
      if (r.creation) o.put("CreationDate", str(r.creation));
      if (r.contents != null) o.put("Contents", str(r.contents));
      if (r.state) o.put("State", str(r.state));
      if (r.stateModel) o.put("StateModel", str(r.stateModel));
      if (r.icon) o.put("Name", doc.newName(r.icon));
      if (r.quads) o.put("QuadPoints", r.quads);
      if (r.ink) o.put("InkList", r.ink);
      if (r.vertices) o.put("Vertices", r.vertices);
      if (r.line) o.put("L", r.line);
      if (r.le) o.put("LE", r.type === "FreeText" ? doc.newName(r.le[0] || "None") : r.le.map((x) => doc.newName(x || "None")));
      if (r.width != null || r.bstyle || r.dash) {
        const bs = doc.newDictionary();
        if (r.width != null) bs.put("W", r.width);
        if (r.bstyle) bs.put("S", doc.newName(r.bstyle));
        if (r.dash) bs.put("D", r.dash);
        o.put("BS", bs);
      }
      if (r.q != null) o.put("Q", r.q);
      if (r.da) o.put("DA", str(r.da));
      if (r.ds) o.put("DS", str(r.ds));
      if (r.callout) o.put("CL", r.callout);
      if (r.intent) o.put("IT", doc.newName(r.intent));
      if (r.rd) o.put("RD", r.rd);
      if (r.sy) o.put("Sy", doc.newName(r.sy));
      if (r.rotation) o.put("Rotate", r.rotation);
      if (r.open != null) o.put("Open", Boolean(r.open));
      byName.set(nm, o);
      made.push({ annot, o, r });
    }
    for (const { o, r } of made) {
      if (!r.irt) continue;
      const parent = byName.get(r.irt);
      if (parent) { o.put("IRT", parent); o.put("RT", doc.newName(r.rt === "Group" ? "Group" : "R")); }
    }
    for (const { annot } of made) { try { annot.update(); } catch { /* other apps draw it from its numbers */ } }
    page.update();
    return made.map(({ o }) => o.asIndirect());
  }

  // Takes comments off a page again by object number (undo of an import), with their pop-ups.
  function removeAnnots(id, index, nums) {
    const page = entry(id).doc.loadPage(index);
    const set = new Set(nums);
    for (const a of page.getAnnotations()) {
      const pop = a.getObject().get("Popup");
      if (set.has(a.getObject().asIndirect()) && pop.isIndirect()) set.add(pop.asIndirect());
    }
    for (let k = 0; k < 2000; k++) {
      const a = page.getAnnotations().find((x) => set.has(x.getObject().asIndirect()));
      if (!a) break;
      page.deleteAnnotation(a);
    }
    const arr = page.getObject().get("Annots");
    if (arr.isArray()) for (let k = arr.length - 1; k >= 0; k--) if (arr.get(k).isIndirect() && set.has(arr.get(k).asIndirect())) arr.delete(k);
    page.update();
    return nums.length;
  }

  // What tells two comments apart when neither has a name.
  const lookOf = (o) => [nameOf(o.get("Subtype")), (numsOf(o.get("Rect")) || []).map((v) => Math.round(v)).join(","), strOf(o.get("Contents")), strOf(o.get("T"))].join("|");

  // Comments from another file (an FDF file, or a reviewer's copy of the PDF), copied onto pages of the open
  // documents with their look (/AP) and their replies. items: [{ o, target: [src, index] }], all from one file.
  // Skips the ones a page already has (same name, or same kind, place, words and author).
  function graftComments(items) {
    const groups = new Map();
    for (const it of items) {
      const k = it.target.join(":");
      if (!groups.has(k)) groups.set(k, { src: it.target[0], index: it.target[1], list: [] });
      groups.get(k).list.push(it.o);
    }
    const maps = new Map();
    const added = [];
    let skipped = 0;
    for (const { src, index, list } of groups.values()) {
      const { doc } = entry(src);
      let map = maps.get(src);
      if (!map) maps.set(src, (map = doc.newGraftMap()));
      const page = doc.loadPage(index);
      const have = new Set();
      const byName = new Map();
      for (const a of page.getAnnotations()) {
        const o = a.getObject();
        const nm = strOf(o.get("NM"));
        if (nm) { have.add("nm:" + nm); byName.set(nm, o); }
        have.add(lookOf(o));
      }
      const refs = new Map();
      const made = [];
      for (const so of list) {
        const nm = strOf(so.get("NM"));
        if ((nm && have.has("nm:" + nm)) || have.has(lookOf(so))) { skipped++; continue; }
        let annot;
        try { annot = page.createAnnotation(nameOf(so.get("Subtype"))); } catch { skipped++; continue; }
        made.push({ annot, o: annot.getObject(), so });
        if (so.isIndirect()) refs.set(so.asIndirect(), annot.getObject());
        if (nm) have.add("nm:" + nm);
      }
      for (const { annot, o, so } of made) {
        let ap = null;
        so.forEach((v, key) => {
          if (["P", "Page", "Popup", "Parent", "StructParent", "IRT"].includes(key)) return;
          if (key === "AP") { ap = v; return; }
          o.put(key, map.graftObject(v));
        });
        const irt = so.get("IRT");
        if (irt.isIndirect() && refs.has(irt.asIndirect())) o.put("IRT", refs.get(irt.asIndirect()));
        else if (irt.isIndirect() && byName.has(strOf(irt.get("NM")))) o.put("IRT", byName.get(strOf(irt.get("NM"))));
        else o.delete("RT");
        // drawn from its numbers first; then its own look goes back, so stamps and drawings stay as they were
        try { annot.update(); } catch { /* keeps the copied look */ }
        if (ap) o.put("AP", map.graftObject(ap));
      }
      page.update();
      if (made.length) added.push({ src, index, nums: made.map(({ o }) => o.asIndirect()) });
    }
    return { added, skipped };
  }

  // An FDF file is written like a PDF: the engine reads it with its header changed (same length).
  function readFdf(bytes) {
    let b = new Uint8Array(bytes).slice();
    const text = new TextDecoder("latin1").decode(b);
    const at = text.slice(0, 1024).indexOf("%FDF-");
    if (at < 0) throw new Error("not-fdf");
    b[at + 1] = 0x50; b[at + 2] = 0x44; b[at + 3] = 0x46; // "%PDF-"
    // FDF files rarely have a cross-reference table: one is added, so the engine reads the file without repairing it
    if (!/startxref\s+\d+\s+%%EOF\s*$/.test(text)) {
      const offsets = new Map();
      for (const m of text.matchAll(/(^|[\r\n])(\d+)\s+0\s+obj\b/g)) offsets.set(Number(m[2]), m.index + m[1].length);
      const root = /trailer[\s\S]*?\/Root\s+(\d+)\s+0\s+R/.exec(text);
      if (offsets.size && root) {
        const size = Math.max(...offsets.keys()) + 1;
        const lines = ["xref", `0 ${size}`, "0000000000 65535 f\r"];
        for (let n = 1; n < size; n++) lines.push(offsets.has(n) ? String(offsets.get(n)).padStart(10, "0") + " 00000 n\r" : "0000000000 00000 f\r");
        const tail = `\n${lines.join("\n")}\ntrailer\n<</Size ${size}/Root ${root[1]} 0 R>>\nstartxref\n${b.length + 1}\n%%EOF\n`;
        const extra = new Uint8Array(tail.length);
        for (let i = 0; i < tail.length; i++) extra[i] = tail.charCodeAt(i);
        const joined = new Uint8Array(b.length + extra.length);
        joined.set(b); joined.set(extra, b.length);
        b = joined;
      }
    }
    const doc = mupdf.Document.openDocument(b, "application/pdf").asPDF();
    let fdf = doc.getTrailer().get("Root").get("FDF");
    for (let n = 1; !fdf.isDictionary() && n < doc.countObjects(); n++) {
      const o = doc.newIndirect(n);
      if (o.isDictionary() && o.get("FDF").isDictionary()) fdf = o.get("FDF");
    }
    if (!fdf.isDictionary()) { doc.destroy?.(); throw new Error("not-fdf"); }
    return { doc, fdf };
  }

  function fdfFieldsOf(fdf) {
    const out = [];
    const walk = (arr, prefix) => {
      if (!arr.isArray()) return;
      for (let i = 0; i < arr.length; i++) {
        const f = arr.get(i);
        const t = strOf(f.get("T"));
        const name = prefix && t ? prefix + "." + t : prefix || t;
        const v = f.get("V");
        if (!v.isNull() && name) {
          if (v.isArray()) { const vals = []; for (let k = 0; k < v.length; k++) vals.push(strOf(v.get(k))); out.push({ name, value: vals }); }
          else out.push({ name, value: strOf(v) });
        }
        walk(f.get("Kids"), name);
      }
    };
    walk(fdf.get("Fields"), "");
    return out;
  }

  // targets: for each page of the document as shown, [source id, page index]
  function importFdf(bytes, targets, withComments = true) {
    const { doc, fdf } = readFdf(bytes);
    try {
      const items = [];
      const arr = fdf.get("Annots");
      if (withComments && arr.isArray()) {
        for (let i = 0; i < arr.length; i++) {
          const o = arr.get(i);
          if (!COMMENT_SUBTYPES.has(nameOf(o.get("Subtype")))) continue;
          const p = o.get("Page");
          const t = targets[Math.min(Math.max(0, p.isNumber() ? p.asNumber() : 0), targets.length - 1)];
          if (t) items.push({ o, target: t });
        }
      }
      const res = items.length ? graftComments(items) : { added: [], skipped: 0 };
      res.comments = items.length;
      res.fields = fdfFieldsOf(fdf);
      return res;
    } finally {
      doc.destroy?.();
    }
  }

  // The comments of a reviewer's copy (an open document), onto the same pages of this one.
  function mergeComments(otherId, targets) {
    const { doc } = entry(otherId);
    const items = [];
    for (let p = 0, n = Math.min(doc.countPages(), targets.length); p < n; p++) {
      const arr = doc.findPage(p).get("Annots");
      if (!arr.isArray()) continue;
      for (let i = 0; i < arr.length; i++) {
        const o = arr.get(i);
        if (COMMENT_SUBTYPES.has(nameOf(o.get("Subtype")))) items.push({ o, target: targets[p] });
      }
    }
    const res = items.length ? graftComments(items) : { added: [], skipped: 0 };
    res.comments = items.length;
    return res;
  }

  /* ---------- word count and page transitions ---------- */

  // Words and characters of some pages (all when `indexes` is empty), for Word count.
  function textStats(id, indexes) {
    const { doc } = entry(id);
    const list = indexes && indexes.length ? indexes : [...Array(doc.countPages()).keys()];
    let words = 0, chars = 0, withSpaces = 0;
    for (const i of list) {
      const s = doc.loadPage(i).toStructuredText("preserve-whitespace").asText();
      words += (s.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’.\-]*/gu) || []).length;
      chars += [...s.replace(/\s+/g, "")].length;
      withSpaces += [...s.replace(/\s+/g, " ").trim()].length;
    }
    return { words, chars, withSpaces, pages: list.length };
  }

  // The page transitions a file has, for full screen reading: per page { s, d, di, dm, m, dur } or null.
  function transitions(id) {
    const { doc } = entry(id);
    const out = [];
    for (let i = 0, n = doc.countPages(); i < n; i++) {
      const pg = doc.findPage(i);
      const tr = pg.get("Trans"), dur = pg.get("Dur");
      if (!tr.isDictionary() && !dur.isNumber()) { out.push(null); continue; }
      const r = {};
      if (tr.isDictionary()) {
        r.s = nameOf(tr.get("S")) || "R";
        const d = tr.get("D");
        if (d.isNumber()) r.d = d.asNumber();
        const di = tr.get("Di");
        if (di.isNumber()) r.di = di.asNumber(); else if (di.isName()) r.di = di.asName();
        const dm = nameOf(tr.get("Dm"));
        if (dm) r.dm = dm;
        const m = nameOf(tr.get("M"));
        if (m) r.m = m;
      }
      if (dur.isNumber()) r.dur = dur.asNumber();
      out.push(r);
    }
    return out;
  }

  // Writes page transitions: per page of the new file, a transition, { s: "none" } to take one away, or null to keep the file's.
  function setTransitions(doc, list) {
    list.forEach((tr, i) => {
      if (!tr || i >= doc.countPages()) return;
      const pg = doc.findPage(i);
      if (tr.s === "none") { pg.delete("Trans"); if (tr.dur) pg.put("Dur", tr.dur); else pg.delete("Dur"); return; }
      const d = doc.newDictionary();
      d.put("Type", doc.newName("Trans"));
      d.put("S", doc.newName(tr.s));
      if (tr.d != null) d.put("D", tr.d);
      if (tr.di != null) d.put("Di", typeof tr.di === "number" ? tr.di : doc.newName(String(tr.di)));
      if (tr.dm) d.put("Dm", doc.newName(tr.dm));
      if (tr.m) d.put("M", doc.newName(tr.m));
      pg.put("Trans", d);
      if (tr.dur) pg.put("Dur", tr.dur); else pg.delete("Dur");
    });
  }

  /* ---------- form data in and out ---------- */

  // Every field with its value, once per name (a group of radio buttons is one field).
  function fieldRecords(doc) {
    const seen = new Map();
    for (let p = 0, n = doc.countPages(); p < n; p++) {
      doc.loadPage(p).getWidgets().forEach((w, i) => {
        const type = w.getFieldType();
        if (type === "button" || type === "signature") return;
        const name = w.getName();
        if (!name) return;
        const info = widgetInfo(w, i);
        let rec = seen.get(name);
        if (!rec) { rec = { name, kind: type, value: "" }; seen.set(name, rec); }
        if (type === "checkbox" || type === "radiobutton") {
          rec.value = info.value && info.value !== "" ? info.value : "Off";
          (rec.states ??= []).push(info.onState);
        } else rec.value = info.value || "";
        if (info.options) rec.options = info.options;
      });
    }
    return [...seen.values()];
  }

  function fieldValues(id) {
    return { fields: fieldRecords(entry(id).doc), ids: fileIds(entry(id).doc) };
  }

  // Fills in the fields named in `values` ({ name: "text" | "Yes" | "Off" | [..] }). Returns what they held
  // before (setWidgets' format, for undo) and the names it found.
  function fillFields(id, values) {
    const { doc } = entry(id);
    const before = [], found = new Set();
    const has = (k) => Object.prototype.hasOwnProperty.call(values, k);
    for (let index = 0; index < doc.countPages(); index++) {
      const page = doc.loadPage(index);
      let changed = false;
      page.getWidgets().forEach((w, i) => {
        const name = w.getName();
        if (!has(name)) return;
        const type = w.getFieldType();
        if (type === "signature" || type === "button") return;
        found.add(name);
        let v = values[name];
        if (Array.isArray(v)) v = v[0] ?? "";
        v = String(v ?? "");
        const info = widgetInfo(w, i);
        if (type === "text" || type === "combobox" || type === "listbox") {
          if (info.value === v) return;
          before.push({ index, i, value: info.value });
          if (type === "text") w.setTextValue(v); else w.setChoiceValue(v);
        } else if (type === "checkbox" || type === "radiobutton") {
          const on = v !== "" && v !== "Off" && (v === info.onState || (type === "checkbox" && /^(yes|on|true|1|x|ja|oui|si|sí|evet|da|tak|sim|vrai|wahr)$/i.test(v)));
          if (info.checked === on) return;
          before.push({ index, i, value: info.checked });
          w.toggle();
        } else return;
        w.update();
        changed = true;
      });
      if (changed) page.update();
    }
    return { before, found: [...found] };
  }

  /* ---------- finding the fields of a flat or scanned form (formscan.js) ---------- */

  function detectFields(id, index) {
    const { doc } = entry(id);
    const page = doc.loadPage(index);
    const b = page.getBounds();
    const W = b[2] - b[0], H = b[3] - b[1];
    const lines = [];
    let cur = null;
    page.toStructuredText("preserve-whitespace").walk({
      beginLine() { cur = { chars: [] }; },
      onChar(c, origin, f, size, q) {
        if (cur) cur.chars.push({ c, size, x0: Math.min(q[0], q[4]) - b[0], x1: Math.max(q[2], q[6]) - b[0], y0: Math.min(q[1], q[3]) - b[1], y1: Math.max(q[5], q[7]) - b[1] });
      },
      endLine() {
        if (cur && cur.chars.length) {
          const cs = cur.chars;
          lines.push({ chars: cs, x0: Math.min(...cs.map((c) => c.x0)), x1: Math.max(...cs.map((c) => c.x1)), y0: Math.min(...cs.map((c) => c.y0)), y1: Math.max(...cs.map((c) => c.y1)) });
        }
        cur = null;
      },
    });
    const segs = [], boxes = [];
    let imageArea = 0;
    const tr = (m, x, y) => [m[0] * x + m[2] * y + m[4] - b[0], m[1] * x + m[3] * y + m[5] - b[1]];
    const shapes = (path, ctm) => {
      const subs = [];
      let sub = null;
      path.walk({
        moveTo(x, y) { sub = { pts: [tr(ctm, x, y)], curved: false, closed: false }; subs.push(sub); },
        lineTo(x, y) { sub?.pts.push(tr(ctm, x, y)); },
        curveTo(x1, y1, x2, y2, x3, y3) { if (sub) { sub.curved = true; sub.pts.push(tr(ctm, x3, y3)); } },
        closePath() { if (sub) { sub.closed = true; sub.pts.push(sub.pts[0]); } },
      });
      return subs;
    };
    const asRect = (pts) => {
      if (pts.length < 4 || pts.length > 6) return null;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const axis = pts.every((p) => (Math.abs(p[0] - x0) < 0.6 || Math.abs(p[0] - x1) < 0.6) && (Math.abs(p[1] - y0) < 0.6 || Math.abs(p[1] - y1) < 0.6));
      return axis ? [x0, y0, x1, y1] : null;
    };
    const edges = (pts) => {
      for (let k = 1; k < pts.length; k++) {
        const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
        if (Math.abs(ay - by) < 0.8 && Math.abs(ax - bx) >= 3) segs.push({ dir: "h", x0: Math.min(ax, bx), x1: Math.max(ax, bx), y: (ay + by) / 2 });
        else if (Math.abs(ax - bx) < 0.8 && Math.abs(ay - by) >= 3) segs.push({ dir: "v", y0: Math.min(ay, by), y1: Math.max(ay, by), x: (ax + bx) / 2 });
      }
    };
    const dev = new mupdf.Device({
      strokePath(path, stroke, ctm) {
        for (const s of shapes(path, ctm)) if (!s.curved) edges(s.pts);
      },
      fillPath(path, evenOdd, ctm, cs, color) {
        for (const s of shapes(path, ctm)) {
          if (s.curved) continue;
          const r = asRect(s.closed ? s.pts.slice(0, -1) : s.pts);
          if (!r) continue;
          const w = r[2] - r[0], h = r[3] - r[1];
          if (h <= 2.5 && w >= 3) segs.push({ dir: "h", x0: r[0], x1: r[2], y: (r[1] + r[3]) / 2 });
          else if (w <= 2.5 && h >= 3) segs.push({ dir: "v", y0: r[1], y1: r[3], x: (r[0] + r[2]) / 2 });
          else {
            const c = color.length === 1 ? [color[0], color[0], color[0]] : color.length === 4 ? toRgb(color) : color;
            const light = c.every((v) => v >= 0.72) && !c.every((v) => v > 0.985);
            boxes.push({ x0: r[0], y0: r[1], x1: r[2], y1: r[3], light });
          }
        }
      },
      fillImage(img, ctm) {
        const p = [tr(ctm, 0, 0), tr(ctm, 1, 0), tr(ctm, 0, 1), tr(ctm, 1, 1)];
        const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
        imageArea += (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
      },
    });
    try { page.runPageContents(dev, mupdf.Matrix.identity); } finally { dev.close(); }
    // A scan: the lines are pixels of the picture
    let scan = false, checks = [], ink = null;
    if (imageArea > 0.6 * W * H && segs.length < 6) {
      scan = true;
      const scale = 2;
      const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceGray, false, false);
      const pw = pix.getWidth(), ph = pix.getHeight(), stride = pix.getStride(), px = pix.getPixels();
      let gray = px;
      if (stride !== pw) { gray = new Uint8Array(pw * ph); for (let y = 0; y < ph; y++) gray.set(px.subarray(y * stride, y * stride + pw), y * pw); }
      const raster = rasterShapes(gray, pw, ph, scale);
      pix.destroy?.();
      segs.push(...raster.segs);
      checks = raster.checks;
      if (!lines.length) ink = raster.ink;
    }
    const widgets = page.getWidgets().map((w) => { const r = w.getBounds(); return [r[0] - b[0], r[1] - b[1], r[2] - b[0], r[3] - b[1]]; });
    return { fields: findFields({ W, H, lines, segs, boxes, widgets, checks, ink }), scan, text: lines.length > 0 };
  }

  /* ---------- new form fields ---------- */

  // The form of the file, made when it has none, with the two fonts fields use (Helvetica, ZapfDingbats).
  function ensureAcroForm(doc) {
    const root = doc.getTrailer().get("Root");
    let acro = root.get("AcroForm");
    if (!acro.isDictionary()) { acro = doc.addObject(doc.newDictionary()); root.put("AcroForm", acro); }
    if (!acro.get("Fields").isArray()) acro.put("Fields", doc.newArray());
    if (acro.get("DA").isNull()) acro.put("DA", doc.newString("/Helv 0 Tf 0 g"));
    let dr = acro.get("DR");
    if (!dr.isDictionary()) { dr = doc.newDictionary(); acro.put("DR", dr); }
    let fonts = dr.get("Font");
    if (!fonts.isDictionary()) { fonts = doc.newDictionary(); dr.put("Font", fonts); }
    if (fonts.get("Helv").isNull()) fonts.put("Helv", doc.addObject({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
    if (fonts.get("ZaDb").isNull()) fonts.put("ZaDb", doc.addObject({ Type: "Font", Subtype: "Type1", BaseFont: "ZapfDingbats" }));
    return acro;
  }

  // Every full field name the form already has (parent.child).
  function fieldNames(acro) {
    const names = new Set();
    const walk = (arr, prefix) => {
      if (!arr.isArray()) return;
      arr.forEach((f) => {
        const t = f.get("T");
        const name = t.isString() ? (prefix ? prefix + "." : "") + t.asString() : prefix;
        if (name) names.add(name);
        walk(f.get("Kids"), name);
      });
    };
    walk(acro.get("Fields"), "");
    return names;
  }

  const FIELD_BORDER = [0.45, 0.47, 0.53];
  const FIELD_BG = { text: [0.93, 0.95, 1], date: [0.93, 0.95, 1], choice: [0.93, 0.95, 1], check: [1, 1, 1], radio: [1, 1, 1], sign: [1, 0.98, 0.88] };
  // Date fields use the JavaScript Acrobat and Foxit know, so those apps check the date and offer a calendar.
  const DATE_JS = { "dd/mm/yyyy": "dd/mm/yyyy", "mm/dd/yyyy": "mm/dd/yyyy", "yyyy-mm-dd": "yyyy-mm-dd", "dd.mm.yyyy": "dd.mm.yyyy" };

  // Adds the new fields of one page: o = { kind: text | check | radio | choice | date | sign, name, x, y, w, h,
  // required, readonly, multiline, size (0 = fit), options [], value, group, choice, tip, dateFmt }.
  function addFields(doc, index, list, ctx) {
    const acro = ensureAcroForm(doc);
    const fields = acro.get("Fields");
    ctx.names ??= fieldNames(acro);
    ctx.groups ??= new Map(); // radio group name -> parent field
    const unique = (name) => {
      let n = String(name || "Field").replace(/\./g, "_").trim() || "Field", k = 2;
      const base = n;
      while (ctx.names.has(n)) n = `${base}_${k++}`;
      ctx.names.add(n);
      return n;
    };
    const arr = (vals) => { const a = doc.newArray(); vals.forEach((v) => a.push(v)); return a; };
    const page = doc.loadPage(index);
    const made = [];
    for (const o of list) {
      const w = page.createAnnotation("Widget");
      w.setRect([o.x, o.y, o.x + o.w, o.y + o.h]);
      const d = w.getObject();
      const mk = doc.newDictionary();
      mk.put("BC", arr(FIELD_BORDER));
      mk.put("BG", arr(FIELD_BG[o.kind] || [1, 1, 1]));
      const bs = doc.newDictionary();
      bs.put("W", 1);
      bs.put("S", doc.newName("S"));
      d.put("BS", bs);
      let ff = (o.readonly ? 1 : 0) | (o.required ? 2 : 0);
      const field = o.kind === "radio" ? null : d;
      if (field) {
        field.put("T", doc.newString(unique(o.name)));
        if (o.tip) field.put("TU", doc.newString(o.tip));
      }
      const fontSize = Number(o.size) || 0;
      switch (o.kind) {
        case "check":
          d.put("FT", doc.newName("Btn"));
          d.put("DA", doc.newString("/ZaDb 0 Tf 0 g"));
          mk.put("CA", doc.newString("4"));
          d.put("V", doc.newName(o.value ? "Yes" : "Off"));
          d.put("AS", doc.newName(o.value ? "Yes" : "Off"));
          break;
        case "radio": {
          let parent = ctx.groups.get(o.group);
          if (!parent) {
            parent = doc.addObject(doc.newDictionary());
            parent.put("FT", doc.newName("Btn"));
            parent.put("Ff", (1 << 15) | (1 << 14) | ff); // radio, no toggle to off
            parent.put("T", doc.newString(unique(o.group || "Group")));
            if (o.tip) parent.put("TU", doc.newString(o.tip));
            parent.put("V", doc.newName("Off"));
            parent.put("Kids", doc.newArray());
            fields.push(parent);
            ctx.groups.set(o.group, parent);
          }
          const state = String(o.choice || "Choice").replace(/[^A-Za-z0-9_-]/g, "_") || "Choice";
          d.put("Parent", parent);
          d.put("DA", doc.newString("/ZaDb 0 Tf 0 g"));
          mk.put("CA", doc.newString("l"));
          const n = doc.newDictionary();
          n.put(state, doc.addStream("", {}));
          n.put("Off", doc.addStream("", {}));
          const ap = doc.newDictionary();
          ap.put("N", n);
          d.put("AP", ap);
          d.put("AS", doc.newName(o.value ? state : "Off"));
          if (o.value) parent.put("V", doc.newName(state));
          parent.get("Kids").push(d);
          ff = 0;
          break;
        }
        case "choice":
          d.put("FT", doc.newName("Ch"));
          ff |= 1 << 17; // combo box
          if (o.editable) ff |= 1 << 18;
          d.put("DA", doc.newString(`/Helv ${fontSize} Tf 0 g`));
          d.put("Opt", arr((o.options || []).map((x) => doc.newString(String(x)))));
          if (o.value) d.put("V", doc.newString(String(o.value)));
          break;
        case "sign":
          d.put("FT", doc.newName("Sig"));
          break;
        default: { // text and date
          d.put("FT", doc.newName("Tx"));
          if (o.multiline) ff |= 1 << 12;
          if (o.maxLen > 0) d.put("MaxLen", o.maxLen);
          d.put("DA", doc.newString(`/Helv ${fontSize} Tf 0 g`));
          if (o.value) d.put("V", doc.newString(String(o.value)));
          if (o.kind === "date") {
            const f = DATE_JS[o.dateFmt] || "dd/mm/yyyy";
            const js = (code) => { const a = doc.newDictionary(); a.put("S", doc.newName("JavaScript")); a.put("JS", doc.newString(code)); return a; };
            const aa = doc.newDictionary();
            aa.put("F", js(`AFDate_FormatEx("${f}");`));
            aa.put("K", js(`AFDate_KeystrokeEx("${f}");`));
            d.put("AA", aa);
          }
        }
      }
      d.put("MK", mk);
      if (ff && field) field.put("Ff", ff);
      if (field) fields.push(field);
      made.push({ o, num: d.asIndirect() });
    }
    // the look of each field, made by MuPDF; an empty signature field gets a box with a line to sign on
    const fresh = doc.loadPage(index);
    for (const w of fresh.getWidgets()) {
      const it = made.find((m) => m.num === w.getObject().asIndirect());
      if (!it) continue;
      if (it.o.kind === "sign") {
        const W = it.o.w, H = it.o.h, bg = FIELD_BG.sign;
        const ops = `q ${rgb(bg)} rg 0 0 ${num(W)} ${num(H)} re f Q q ${rgb(FIELD_BORDER)} RG 1 w 0.5 0.5 ${num(W - 1)} ${num(H - 1)} re S Q q 0.55 0.56 0.6 RG 0.75 w 8 ${num(H * 0.3)} m ${num(W - 8)} ${num(H * 0.3)} l S Q`;
        const ap = doc.newDictionary();
        ap.put("N", doc.addStream(ops, { Type: "XObject", Subtype: "Form", BBox: [0, 0, W, H] }));
        w.getObject().put("AP", ap);
        continue;
      }
      try { w.update(); } catch (e) { host.warn?.("Field look skipped: " + e.message); }
    }
  }

  // Applies everything the user added to one page of `doc`.
  async function applyObjects(doc, index, objs, ctx = {}) {
    // statuses set here on comments the file already had: found before anything is deleted (that moves places)
    const states = objs.filter((o) => o.type === "annotstate");
    if (states.length) {
      const list0 = doc.loadPage(index).getAnnotations();
      for (const s of states) s.target = list0[s.i]?.getObject() || null;
    }
    const gone = objs.filter((o) => o.type === "delannot").map((o) => o.i);
    if (gone.length) deleteAnnots(doc.loadPage(index), gone);
    const page = doc.loadPage(index);
    const textOnly = objs.filter((o) => o.type === "redact" && o.mode === "text");
    const full = objs.filter((o) => o.type === "redact" && o.mode !== "text");
    // White-out removes what it covers (text, and the pixels of pictures under it) before painting white.
    const white = objs.filter((o) => o.type === "whiteout");
    if (textOnly.length) redact(page, textOnly, "text");
    if (full.length) redact(page, full, "all");
    if (white.length) redact(page, white, "white");
    const p2 = textOnly.length || full.length || white.length ? doc.loadPage(index) : page;
    const cb = contentBuilder(doc, p2);
    for (const o of objs) await drawObject(doc, cb, o);
    cb.finish();
    const p3 = doc.loadPage(index);
    for (const o of objs) {
      let made = null;
      if (o.type === "highlight") made = highlight(doc, p3, o);
      if (o.type === "note") made = note(p3, o);
      if (o.type === "caret") made = caret(p3, o);
      if (o.type === "freetext") made = freetext(p3, o);
      if (made && o.status) addStatus(p3, made, o.status);
    }
    if (states.length) {
      const live = p3.getAnnotations();
      for (const s of states) {
        if (!s.target) continue;
        const parent = live.find((a) => a.getObject().asIndirect() === s.target.asIndirect());
        if (parent) addStatus(p3, parent, s);
      }
    }
    // links: to a web address, or to a page of this document (at its new place; left out when the page is gone)
    for (const o of objs) {
      if (o.type !== "link") continue;
      let uri = o.uri || "";
      if (!uri && o.to) {
        const to = ctx.keyIndex?.get(o.to);
        if (!(to >= 0)) continue;
        uri = doc.formatLinkURI({ type: "XYZ", chapter: 0, page: to, x: 0, y: Number.isFinite(o.toY) ? Math.max(0, o.toY) : 0, width: 0, height: 0, zoom: NaN });
      }
      if (!uri || !(o.w > 0 && o.h > 0)) continue;
      try { p3.createLink([o.x, o.y, o.x + o.w, o.y + o.h], uri); } catch { /* an address the file cannot hold is left out */ }
    }
    p3.update();
    const fields = objs.filter((o) => o.type === "field");
    if (fields.length) addFields(doc, index, fields, ctx);
  }

  function pageNumberText(fmt, n, total) {
    return fmt.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total));
  }

  // Page numbers, header and footer. spec.texts (from the app): per page, the words of each place
  // ({ "bottom-right": "ACME000001" }), null for a page without; or, from older callers, format and position.
  async function stampPageNumbers(doc, spec) {
    const total = doc.countPages();
    const size = spec.size || 10, m = spec.margin ?? 28, font = spec.font || "sans";
    const first = Math.max(1, spec.from || 1);
    for (let i = 0; i < total; i++) {
      let texts = spec.texts ? spec.texts[i] : null;
      if (!spec.texts && i + 1 >= first) {
        const n = (spec.start || 1) + (i - (first - 1));
        const shown = spec.countFrom === "all" ? total : total - (first - 1) + (spec.start || 1) - 1;
        texts = { [spec.position || "bottom-center"]: pageNumberText(spec.format || "{n}", n, shown) };
      }
      if (!texts) continue;
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const W = b[2] - b[0], H = b[3] - b[1];
      const cb = contentBuilder(doc, page);
      for (const [slot, label] of Object.entries(texts)) {
        if (!label) continue;
        const tw = await measure(font, label, size);
        const [v, hpos] = slot.split("-");
        const x = hpos === "left" ? m : hpos === "right" ? W - m - tw : (W - tw) / 2;
        const y = v === "top" ? m + size * 0.8 : H - m;
        await drawText(doc, cb, { x, y, size, font, color: spec.color || [0, 0, 0], lines: [label] });
      }
      cb.finish();
    }
  }

  // Page labels: what PDF readers show in their page box (i, ii, iii, then 1, 2, 3). Replaces the file's own.
  function setPageLabels(doc, ranges) {
    doc.getTrailer().get("Root").delete("PageLabels");
    const n = doc.countPages();
    for (const r of ranges) {
      if (!(r.from >= 1 && r.from <= n)) continue;
      doc.setPageLabels(r.from - 1, r.style || "\u0000", r.prefix || "", Math.max(1, r.start || 1));
    }
  }

  // The labels a file has now, one per page ("" when it has none).
  function pageLabels(id) {
    const { doc } = entry(id);
    const out = [];
    for (let i = 0, n = doc.countPages(); i < n; i++) out.push(tryGet(() => doc.loadPage(i).getLabel(), "") || "");
    return out.every((l, i) => l === "" || l === String(i + 1)) ? [] : out;
  }

  async function stampWatermark(doc, spec) {
    const total = doc.countPages();
    const size = spec.size || 60;
    const lines = String(spec.text || "").split("\n").filter(Boolean);
    if (!lines.length) return;
    const angle = spec.angle ?? 45;
    const a = (angle * Math.PI) / 180;
    for (let i = 0; i < total; i++) {
      if (spec.pages === "first" && i > 0) break;
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const cx = (b[2] - b[0]) / 2, cy = (b[3] - b[1]) / 2;
      const lh = 1.2 * size;
      const cb = contentBuilder(doc, page);
      for (let k = 0; k < lines.length; k++) {
        const tw = await measure(spec.font || "sans-bold", lines[k], size);
        // centre of this line, offset from the block centre along the text's "down" direction
        const off = (k - (lines.length - 1) / 2) * lh;
        const lx = cx + off * Math.sin(a), ly = cy + off * Math.cos(a);
        // move from the line centre back to its baseline start
        const x = lx - (tw / 2) * Math.cos(a) - size * 0.35 * Math.sin(a);
        const y = ly + (tw / 2) * Math.sin(a) + size * 0.35 * Math.cos(a);
        await drawText(doc, cb, { x, y, size, font: spec.font || "sans-bold", color: spec.color || [0.8, 0.1, 0.1], opacity: spec.opacity ?? 0.25, angle, lines: [lines[k]] });
      }
      cb.finish();
    }
  }

  /* ---------- page background ---------- */

  // spec: { color: [r, g, b] | null, image: registered image id | null, opacity, fit: "contain" | "cover", pages: "all" | [indexes] }
  async function stampBackground(doc, spec) {
    const total = doc.countPages();
    const list = Array.isArray(spec.pages) ? spec.pages.filter((i) => i >= 0 && i < total) : [...Array(total).keys()];
    let imgRef = null, iw = 0, ih = 0;
    if (spec.image) {
      const bytes = images.get(spec.image);
      if (!bytes) throw new Error("Image data missing");
      const img = new mupdf.Image(bytes);
      iw = img.getWidth(); ih = img.getHeight();
      imgRef = doc.addImage(img);
    }
    for (const i of list) {
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const W = b[2] - b[0], H = b[3] - b[1];
      const cb = contentBuilder(doc, page);
      const ops = cb.ops;
      ops.push("q");
      if (spec.opacity != null && spec.opacity < 1) ops.push(`/${cb.gs(spec.opacity)} gs`);
      if (imgRef) {
        // the picture fits inside the page (contain) or covers all of it (cover), centred
        const s = spec.fit === "cover" ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
        const dw = iw * s, dh = ih * s, x = (W - dw) / 2, y = (H - dh) / 2;
        if (spec.fit === "cover") ops.push(`0 0 ${num(W)} ${num(H)} re W n`);
        const n = cb.image(imgRef);
        ops.push(`${mat([dw, 0, 0, -dh, x, y + dh])} cm /${n} Do`);
      } else if (spec.color) {
        ops.push(`${rgb(spec.color)} rg 0 0 ${num(W)} ${num(H)} re f`);
      }
      ops.push("Q");
      cb.finish({ under: true });
    }
  }

  /* ---------- attachments (files inside the PDF) ---------- */

  function attachmentList(doc) {
    let efs = {};
    try { efs = doc.getEmbeddedFiles(); } catch { return []; }
    const out = [];
    for (const [name, ref] of Object.entries(efs)) {
      let size = 0, mime = "", modified = null;
      try { size = doc.getEmbeddedFileContents(ref)?.getLength() || 0; } catch { /* unreadable */ }
      try { const p = doc.getFilespecParams(ref); mime = p.mimetype || ""; modified = p.modificationDate?.getTime() || null; } catch { /* no details */ }
      out.push({ name, size, mime, modified });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  const attachments = (id) => attachmentList(entry(id).doc);

  function attachmentData(id, name) {
    const { doc } = entry(id);
    const ref = doc.getEmbeddedFiles()[name];
    if (!ref) throw new Error("No attachment named " + name);
    return new Uint8Array(doc.getEmbeddedFileContents(ref).asUint8Array());
  }

  // spec: { keep: [{ src, name }], add: [{ name, mime, bytes }] }: the files the new PDF carries, nothing else
  function setAttachments(doc, spec) {
    const efs = {};
    const unique = (name) => {
      if (!(name in efs)) return name;
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
      for (let k = 2; ; k++) if (!(`${stem} (${k})${ext}` in efs)) return `${stem} (${k})${ext}`;
    };
    for (const { src, name } of spec.keep || []) {
      const from = docs.get(src)?.doc;
      const ref = from && from.getEmbeddedFiles?.()[name];
      if (!ref) continue;
      efs[unique(name)] = from === doc ? ref : doc.graftObject(ref);
    }
    const now = new Date();
    for (const a of spec.add || []) {
      const fs = doc.addEmbeddedFile(a.name, a.mime || "application/octet-stream", a.bytes, now, now);
      efs[unique(a.name)] = fs;
    }
    if (Object.keys(efs).length) doc._rewriteEmbeddedFiles(efs);
    else {
      const names = doc.getTrailer().get("Root").get("Names");
      if (names.isDictionary()) names.delete("EmbeddedFiles");
    }
  }

  /* ---------- the pictures in a document, as files ---------- */

  // Every picture once (also those inside forms on the page), in its own format where possible:
  // JPEG photos keep their original bytes; other pictures become PNG. Tiny ones (lines, dots) are left out.
  function extractImages(id, indexes) {
    const { doc } = entry(id);
    const list = indexes || [...Array(doc.countPages()).keys()];
    const seen = new Set();
    const out = [];
    const walk = (res, pageNo, depth) => {
      if (!res?.isDictionary?.() || depth > 6) return;
      const xo = res.get("XObject");
      if (!xo.isDictionary()) return;
      xo.forEach((obj) => {
        const key = obj.isIndirect() ? obj.asIndirect() : null;
        if (key != null) { if (seen.has(key)) return; seen.add(key); }
        const sub = nameOf(obj.get("Subtype"));
        if (sub === "Form") { walk(obj.get("Resources"), pageNo, depth + 1); return; }
        if (sub !== "Image") return;
        const w = obj.get("Width").asNumber?.() || 0, h = obj.get("Height").asNumber?.() || 0;
        if (w < 16 || h < 16 || obj.get("ImageMask").isBoolean?.() && obj.get("ImageMask").asBoolean()) return;
        const n = out.length + 1;
        try {
          const f = obj.get("Filter");
          const dct = (f.isName() && f.asName() === "DCTDecode") || (f.isArray() && f.length === 1 && nameOf(f.get(0)) === "DCTDecode");
          const csObj = obj.get("ColorSpace");
          let cs = nameOf(csObj);
          if (csObj.isArray() && nameOf(csObj.get(0)) === "ICCBased") { const nc = csObj.get(1).get("N").asNumber(); cs = nc === 3 ? "DeviceRGB" : nc === 1 ? "DeviceGray" : ""; }
          if (dct && (cs === "DeviceRGB" || cs === "DeviceGray") && obj.get("SMask").isNull()) {
            out.push({ name: `page-${pageNo}-picture-${n}.jpg`, bytes: new Uint8Array(obj.readRawStream().asUint8Array()) });
            return;
          }
          const pix = doc.loadImage(obj).toPixmap();
          const rgb = pix.getColorSpace()?.isRGB?.() || pix.getColorSpace()?.isGray?.() ? pix : pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, true);
          out.push({ name: `page-${pageNo}-picture-${n}.png`, bytes: new Uint8Array(rgb.asPNG()) });
        } catch { /* a picture MuPDF cannot decode */ }
      });
    };
    for (const i of list) {
      const pageObj = doc.findPage(i);
      walk(pageObj.getInheritable("Resources"), i + 1, 0);
    }
    return out;
  }

  /* ---------- OCR text layer ---------- */

  // words: [{ text, x0, y0, x1, y1, baseline? }] in pixels of an image `imgW` x `imgH` of the page.
  async function addTextLayer(id, index, words, imgW, imgH) {
    const { doc } = entry(id);
    const page = doc.loadPage(index);
    const b = page.getBounds();
    const sx = (b[2] - b[0]) / imgW, sy = (b[3] - b[1]) / imgH;
    const f = await font("sans");
    const cb = contentBuilder(doc, page);
    let count = 0;
    for (const wd of words) {
      const t = (wd.text || "").trim();
      if (!t) continue;
      const x0 = wd.x0 * sx, x1 = wd.x1 * sx, y0 = wd.y0 * sy, y1 = wd.y1 * sy;
      const h = Math.max(1, y1 - y0);
      const size = h * 0.92;
      const base = wd.baseline != null ? wd.baseline * sy : y1 - h * 0.18;
      const natural = advance(f, glyphIds(f, t)) * size;
      if (natural <= 0) continue;
      const scaleX = Math.max(0.2, Math.min(5, (x1 - x0) / natural));
      await drawText(doc, cb, { x: x0, y: base, size, font: "sans", lines: [t + " "], invisible: true, scaleX });
      count++;
    }
    cb.finish();
    return { words: count };
  }

  /* ---------- compression ---------- */

  function filters(obj) {
    const f = obj.get("Filter");
    if (f.isNull()) return [];
    if (f.isName()) return [f.asName()];
    const out = [];
    f.forEach((v) => out.push(v.asName()));
    return out;
  }

  // Re-encodes big photos as JPEG at most `maxSide` pixels long. Only keeps a change when it is smaller.
  // The JPEG is written straight into the photo's own object. (Adding it as a new image first went wrong
  // in files with the same photo twice: MuPDF hands back the earlier copy, which was already deleted.)
  // Each picture is freed as soon as it is done, so hundreds of scans do not pile up in memory.
  function downsampleImages(doc, maxSide, quality) {
    const count = doc.countObjects();
    let changed = 0, before = 0, after = 0;
    for (let i = 1; i < count; i++) {
      const ref = doc.newIndirect(i);
      let obj;
      try { obj = ref.resolve(); } catch { continue; }
      if (!ref.isStream() || nameOf(obj.get("Subtype")) !== "Image") continue;
      if (obj.get("ImageMask").isBoolean() && obj.get("ImageMask").asBoolean()) continue;
      if (!obj.get("SMask").isNull() || !obj.get("Mask").isNull()) continue;
      const fl = filters(obj);
      if (fl.includes("JBIG2Decode") || fl.includes("CCITTFaxDecode")) continue;
      const bpc = obj.get("BitsPerComponent");
      if (!bpc.isNull() && bpc.asNumber() < 8) continue;
      const w = obj.get("Width").asNumber(), h = obj.get("Height").asNumber();
      if (w * h < 250000) continue; // leave small pictures alone
      const scale = Math.min(1, maxSide / Math.max(w, h));
      const old = ref.readRawStream();
      const oldLen = old.getLength();
      old.destroy?.();
      let img, pix, dev;
      try { img = doc.loadImage(ref); } catch { continue; }
      try {
        // gray only when the picture really is gray: a palette (indexed) picture also has one component
        const gray = img.getColorSpace()?.isGray() ?? false;
        const tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
        pix = new mupdf.Pixmap(gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, [0, 0, tw, th], false);
        pix.clear(255);
        dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
        dev.fillImage(img, [tw, 0, 0, th, 0, 0], 1);
        dev.close();
        const jpg = pix.asJPEG(quality);
        if (jpg.length < oldLen * 0.9) {
          for (const k of ["DecodeParms", "Decode"]) ref.delete(k);
          ref.put("Filter", "DCTDecode");
          ref.put("Width", tw);
          ref.put("Height", th);
          ref.put("BitsPerComponent", 8);
          ref.put("ColorSpace", gray ? "DeviceGray" : "DeviceRGB");
          ref.writeRawStream(jpg);
          changed++;
          before += oldLen;
          after += jpg.length;
        }
      } catch (e) {
        host.warn?.("A picture was left as it was: " + e.message);
      } finally {
        dev?.destroy?.();
        pix?.destroy?.();
        img.destroy?.();
      }
    }
    mupdf.emptyStore?.();
    return { changed, before, after };
  }

  /* ---------- Safe to send: what a PDF gives away besides what you see, and cleaning it ---------- */

  const META_KEYS = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"];
  const BAD_ACTIONS = new Set(["JavaScript", "Launch", "ImportData"]);

  // How light a fill colour is: 0 is black, 1 is white. Unknown colour spaces count as mid grey.
  function lightness(cs, c) {
    try {
      const t = cs.getType();
      if (t === "Gray") return c[0];
      if (t === "RGB") return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      if (t === "CMYK") return (0.2126 * (1 - c[0]) + 0.7152 * (1 - c[1]) + 0.0722 * (1 - c[2])) * (1 - c[3]);
      if (t === "Lab") return c[0] / 100;
    } catch { /* unknown colour space */ }
    return 0.5;
  }

  // The rectangles a path is made of, or null when it has any other shape (logos, charts, letters).
  function rectsOf(path) {
    const subs = [];
    let cur = null, curves = false;
    path.walk({
      moveTo(x, y) { cur = [[x, y]]; subs.push(cur); },
      lineTo(x, y) { if (cur) cur.push([x, y]); },
      curveTo() { curves = true; },
      closePath() {},
    });
    if (curves || !subs.length || subs.length > 64) return null;
    const out = [];
    for (const pts of subs) {
      if (pts.length < 4 || pts.length > 5) return null;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const r = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      if (!pts.every(([x, y]) => (Math.abs(x - r[0]) < 0.5 || Math.abs(x - r[2]) < 0.5) && (Math.abs(y - r[1]) < 0.5 || Math.abs(y - r[3]) < 0.5))) return null;
      out.push(r);
    }
    return out;
  }

  const apply = (m, x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
  function boxOf(m, x0, y0, x1, y1) {
    const p = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
    return { x0: Math.min(...p.map((q) => q[0])), y0: Math.min(...p.map((q) => q[1])), x1: Math.max(...p.map((q) => q[0])), y1: Math.max(...p.map((q) => q[1])) };
  }
  const concat = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
  const inside = (p, b) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1;
  const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const area = (b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);

  function rgbOf(cs, c) {
    try {
      const t = cs.getType();
      if (t === "Gray") return [c[0], c[0], c[0]];
      if (t === "RGB") return [c[0], c[1], c[2]];
      if (t === "CMYK") return [(1 - c[0]) * (1 - c[3]), (1 - c[1]) * (1 - c[3]), (1 - c[2]) * (1 - c[3])];
    } catch { /* unknown colour space */ }
    return [0, 0, 0];
  }

  // What a page hides under boxes. Walks the drawing in order, so it knows what was drawn on top of what:
  // - text drawn first and then covered by an opaque black or white rectangle (a fake redaction, or a
  //   white box that only paints over). Each finding says how to remove it: cut the hidden glyphs, or,
  //   when new text was typed on top of the box, rewrite that new text after removing everything under it;
  // - pictures partly covered by such a box: the covered pixels are still in the file;
  // - redaction marks that were never applied.
  function coveredText(page) {
    const glyphs = [], boxes = [], images = [];
    let seq = 0, invisible = 0;
    const takeText = (text, ctm, rgb, hidden) => {
      const s = seq++;
      text.walk({
        showGlyph(f, trm, gid, uni) {
          let adv = 0.5;
          try { adv = f.advanceGlyph(gid, 0) || 0.5; } catch { /* keep the estimate */ }
          const m = concat(trm, ctm);
          const b = boxOf(m, 0, -0.2, adv, 0.8);
          const upright = m[0] > 0 && m[3] < 0 && Math.abs(m[1]) < 0.01 * m[0] && Math.abs(m[2]) < 0.01 * m[0];
          let font = "sans";
          try { font = f.isMono() ? "mono" : (f.isSerif() ? "serif" : "sans") + (f.isBold() || /bold|black|heavy/i.test(f.getName()) ? "-bold" : ""); } catch { /* default */ }
          if (font === "mono-bold") font = "mono";
          glyphs.push({ s, b, x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, ox: m[4], oy: m[5], size: Math.hypot(m[2], m[3]), ch: uni > 0 ? String.fromCodePoint(uni) : "", hidden, upright, font, rgb });
          if (hidden) invisible++;
        },
      });
    };
    const dev = new mupdf.Device({
      fillText(text, ctm, cs, color) { takeText(text, ctm, rgbOf(cs, color), false); },
      ignoreText(text, ctm) { takeText(text, ctm, [0, 0, 0], true); },
      fillPath(path, evenOdd, ctm, cs, color, alpha) {
        const s = seq++;
        if (alpha < 0.95) return;
        const l = lightness(cs, color);
        if (l > 0.35 && l < 0.97) return;
        const rects = rectsOf(path);
        if (rects) for (const r of rects) boxes.push({ s, dark: l <= 0.35, ...boxOf(ctm, ...r) });
      },
      fillImage(image, ctm) { images.push({ s: seq++, image, ctm, ...boxOf(ctm, 0, 0, 1, 1) }); },
      fillImageMask() { seq++; },
      fillShade() { seq++; },
    });
    try { page.run(dev, mupdf.Matrix.identity); } catch { /* a broken page: report what was seen */ } finally { dev.close(); }

    const shrink = (b, fx = 0.15, fy = 0) => { const dx = (b.x1 - b.x0) * fx, dy = (b.y1 - b.y0) * fy; return { x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 - dx, y1: b.y1 - dy }; };
    const words = (list) => {
      let out = "", last = null;
      for (const g of list) {
        if (last && (Math.abs(g.oy - last.oy) > g.size * 0.5 || g.b.x0 - last.b.x1 > g.size * 0.2)) out += " ";
        out += g.ch;
        last = g;
      }
      return out.replace(/\s+/g, " ").trim();
    };
    const text = [], pictures = [];
    const seen = new Set();
    for (const bx of boxes) {
      const k = [bx.x0, bx.y0, bx.x1, bx.y1].map((v) => v.toFixed(1)).join();
      if (seen.has(k)) continue;
      seen.add(k);
      if (bx.x1 - bx.x0 < 3 || bx.y1 - bx.y0 < 3) continue;
      const under = glyphs.filter((g) => g.s < bx.s && inside(g, bx) && bx.x1 - bx.x0 >= g.size * 0.5 && bx.y1 - bx.y0 >= g.size * 0.5);
      if (under.filter((g) => /[\p{L}\p{N}]/u.test(g.ch)).length >= 2) {
        const onTop = glyphs.filter((g) => g.s > bx.s && inside(g, bx) && !g.hidden);
        const cuts = [], kept = [];
        for (const g of under) (onTop.some((t) => overlaps(shrink(t.b), g.b)) ? kept : cuts).push(g);
        const f = { box: { x0: bx.x0, y0: bx.y0, x1: bx.x1, y1: bx.y1 }, dark: bx.dark, text: words(under).slice(0, 80), cuts: cuts.map((g) => shrink(g.b)), rewrite: null, manual: false };
        if (kept.length) {
          // New text was typed over the box. Remove everything under the box, then write that new text again.
          if (onTop.every((g) => g.upright && g.ch)) {
            const runs = [];
            for (const g of onTop) {
              let r = runs.find((x) => x.s === g.s && Math.abs(x.y - g.oy) < g.size * 0.3);
              if (!r) runs.push((r = { s: g.s, x: g.ox, y: g.oy, size: g.size, font: g.font, color: g.rgb, glyphs: [] }));
              r.glyphs.push(g);
            }
            f.rewrite = { area: shrink(f.box, 0, 0), runs: runs.map((r) => ({ x: r.x, y: r.y, size: r.size, font: r.font, color: r.color, text: words(r.glyphs) })) };
            f.cuts = [];
          } else {
            f.manual = true;
          }
        }
        text.push(f);
      }
      for (const im of images) {
        if (im.s > bx.s) continue;
        const cut = { x0: Math.max(im.x0, bx.x0), y0: Math.max(im.y0, bx.y0), x1: Math.min(im.x1, bx.x1), y1: Math.min(im.y1, bx.y1) };
        if (area(cut) >= 50 && area(cut) >= area(bx) * 0.25 && area(cut) < area(im) * 0.98 && !plainUnder(im, cut)) { pictures.push({ rect: cut, dark: bx.dark }); break; }
      }
    }
    let marks = 0;
    for (const a of page.getAnnotations()) if (a.getType() === "Redact") marks++;
    return { text, pictures, marks, invisible };
  }

  // True when the part of a picture under `rect` is a single colour: nothing hidden there, or already wiped.
  function plainUnder(im, rect) {
    try {
      const inv = mupdf.Matrix.invert(im.ctm);
      const pts = [apply(inv, rect.x0, rect.y0), apply(inv, rect.x1, rect.y0), apply(inv, rect.x0, rect.y1), apply(inv, rect.x1, rect.y1)];
      const clamp01 = (v) => Math.max(0, Math.min(1, v));
      const u0 = clamp01(Math.min(...pts.map((p) => p[0]))), u1 = clamp01(Math.max(...pts.map((p) => p[0])));
      const v0 = clamp01(Math.min(...pts.map((p) => p[1]))), v1 = clamp01(Math.max(...pts.map((p) => p[1])));
      const pix = (im.pix ||= im.image.toPixmap());
      const W = pix.getWidth(), H = pix.getHeight(), n = pix.getNumberOfComponents(), stride = pix.getStride(), px = pix.getPixels();
      const x0 = Math.floor(u0 * W), x1 = Math.min(W, Math.ceil(u1 * W)), y0 = Math.floor(v0 * H), y1 = Math.min(H, Math.ceil(v1 * H));
      if (x1 - x0 < 2 || y1 - y0 < 2) return true;
      // keep away from the edges of the region, where the picture meets what is around it
      const mx = Math.floor((x1 - x0) * 0.1), my = Math.floor((y1 - y0) * 0.1);
      const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 4000)));
      let lo = 255, hi = 0;
      for (let y = y0 + my; y < y1 - my; y += step) {
        for (let x = x0 + mx; x < x1 - mx; x += step) {
          const o = y * stride + x * n;
          for (let c = 0; c < Math.min(n, 3); c++) { const v = px[o + c]; if (v < lo) lo = v; if (v > hi) hi = v; }
        }
      }
      return hi - lo < 12;
    } catch {
      return false;
    }
  }

  // Camera details and GPS position inside a JPEG photo (its Exif block).
  function jpegSegments(u8) {
    if (u8[0] !== 0xff || u8[1] !== 0xd8) return null;
    const segs = [];
    let i = 2;
    while (i + 4 <= u8.length) {
      if (u8[i] !== 0xff) return segs;
      const m = u8[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xda || m === 0xd9) { segs.push({ m, start: i, end: u8.length }); return segs; }
      if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
      const len = (u8[i + 2] << 8) | u8[i + 3];
      segs.push({ m, start: i, end: Math.min(u8.length, i + 2 + len) });
      i += 2 + len;
    }
    return segs;
  }

  // What a photo (JPEG) carries besides the picture: camera, date taken, GPS position, software, author,
  // editing history (XMP), captions (IPTC) and comments. Shown in Hidden info, and removed on request.
  function exifInfo(u8) {
    const out = { exif: false, gps: false, camera: "", extra: false, taken: "", software: "", artist: "", copyright: "", lat: null, lon: null, xmp: false, xmpTool: "", iptc: false, comment: "" };
    const segs = jpegSegments(u8);
    if (!segs) return out;
    const latin = (a, b) => String.fromCharCode(...u8.subarray(a, Math.min(b, a + 4000)));
    for (const sg of segs) {
      if (sg.m === 0xed) { out.extra = true; out.iptc = true; } // IPTC captions and credits
      if (sg.m === 0xfe) { out.extra = true; out.comment = latin(sg.start + 4, sg.end).replace(/[^\x20-\x7e\u00a0-\u00ff]/g, "").trim().slice(0, 120); }
      if (sg.m !== 0xe1) continue;
      const head = String.fromCharCode(...u8.subarray(sg.start + 4, sg.start + 10));
      if (head.startsWith("http")) { // XMP: editing history, author
        out.extra = true;
        out.xmp = true;
        const m = /CreatorTool(?:="|>)([^"<]{1,80})/.exec(latin(sg.start + 4, sg.end));
        if (m) out.xmpTool = m[1].trim();
        continue;
      }
      if (head !== "Exif\0\0") continue;
      out.exif = true;
      const t = sg.start + 10;
      const le = u8[t] === 0x49;
      const u16 = (o) => (le ? u8[t + o] | (u8[t + o + 1] << 8) : (u8[t + o] << 8) | u8[t + o + 1]);
      const u32 = (o) => (le ? (u8[t + o] | (u8[t + o + 1] << 8) | (u8[t + o + 2] << 16)) + u8[t + o + 3] * 16777216 : ((u8[t + o + 1] << 16) | (u8[t + o + 2] << 8) | u8[t + o + 3]) + u8[t + o] * 16777216);
      const inSeg = (o, n) => t + o + n <= sg.end;
      const ascii = (o, n) => (inSeg(o, n) ? String.fromCharCode(...u8.subarray(t + o, t + o + n)).replace(/\0.*$/s, "").trim() : "");
      const at = (e) => (u32(e + 4) > 4 ? u32(e + 8) : e + 8); // where an entry's value sits
      const rational = (o) => (inSeg(o, 8) && u32(o + 4) ? u32(o) / u32(o + 4) : 0);
      const dms = (o) => rational(o) + rational(o + 8) / 60 + rational(o + 16) / 3600;
      const date = (v) => v.replace(/^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d).*$/, "$1-$2-$3 $4");
      const entries = (ifd, fn) => {
        if (!inSeg(ifd, 2)) return;
        const count = u16(ifd);
        for (let k = 0; k < count && inSeg(ifd + 2 + k * 12, 12); k++) { const e = ifd + 2 + k * 12; fn(u16(e), e); }
      };
      try {
        let make = "", model = "";
        entries(u32(4), (tag, e) => {
          const n = u32(e + 4);
          if (tag === 0x010f) make = ascii(at(e), n);
          if (tag === 0x0110) model = ascii(at(e), n);
          if (tag === 0x0131) out.software = ascii(at(e), n);
          if (tag === 0x0132 && !out.taken) out.taken = date(ascii(at(e), n));
          if (tag === 0x013b) out.artist = ascii(at(e), n);
          if (tag === 0x8298) out.copyright = ascii(at(e), n);
          if (tag === 0x8769) entries(u32(e + 8), (tg, ee) => { if (tg === 0x9003) out.taken = date(ascii(at(ee), u32(ee + 4))); });
          if (tag === 0x8825) {
            let latRef = "", lonRef = "", lat = null, lon = null;
            entries(u32(e + 8), (tg, ee) => {
              if (tg === 1) latRef = ascii(ee + 8, 2);
              if (tg === 2) lat = dms(u32(ee + 8));
              if (tg === 3) lonRef = ascii(ee + 8, 2);
              if (tg === 4) lon = dms(u32(ee + 8));
              if (tg === 2) out.gps = true;
            });
            if (lat != null && lon != null && (lat || lon)) {
              out.lat = Math.round((latRef === "S" ? -lat : lat) * 1e5) / 1e5;
              out.lon = Math.round((lonRef === "W" ? -lon : lon) * 1e5) / 1e5;
            }
          }
        });
        out.camera = model.startsWith(make) ? model : [make, model].filter(Boolean).join(" ");
      } catch { /* damaged Exif: still counts as present */ }
    }
    return out;
  }

  function forEachDict(doc, fn) {
    const n = doc.countObjects();
    for (let i = 1; i < n; i++) {
      const ref = doc.newIndirect(i);
      let obj;
      try { obj = ref.resolve(); } catch { continue; }
      if (obj.isDictionary()) fn(obj, ref);
    }
  }

  const isJpeg = (obj) => { const f = filters(obj); return f.length === 1 && f[0] === "DCTDecode"; };

  // Everything a PDF carries besides what you see. `bytes` is the document as it would be saved;
  // `srcIds` are the opened files, for the earlier versions and signatures they contain.
  function inspect(bytes, srcIds = []) {
    const doc = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
    try {
      const r = {
        pages: doc.countPages(), meta: {}, xmp: false, versions: 0, signed: 0,
        covered: [], pictures: 0, marks: 0, invisiblePages: 0,
        comments: 0, authors: [], attachments: [], scripts: 0, privateData: 0, thumbs: 0,
        photos: 0, gps: 0, cameras: [], photoExtra: 0, filled: 0, photoList: [],
      };
      // which page shows which picture, so the details can name the page
      const pageOfImage = new Map();
      for (let i = 0; i < r.pages; i++) {
        try {
          const xo = doc.findPage(i).getInheritable("Resources").get("XObject");
          if (xo.isDictionary()) xo.forEach((v) => { if (v.isIndirect() && !pageOfImage.has(v.asIndirect())) pageOfImage.set(v.asIndirect(), i); });
        } catch { /* no resources */ }
      }
      for (const k of META_KEYS) {
        let v = "";
        try { v = doc.getMetaData("info:" + k) || ""; } catch { /* missing */ }
        if (v && !(k === "Producer" && v === PRODUCER)) r.meta[k] = v;
      }
      for (const id of srcIds) {
        const e = docs.get(id);
        if (!e) continue;
        try { r.versions = Math.max(r.versions, e.doc.countVersions() - 1); } catch { /* not a PDF */ }
        try { r.signed += signatures(id).length; } catch { /* no form */ }
      }
      const authors = new Set();
      for (let i = 0; i < r.pages; i++) {
        const page = doc.loadPage(i);
        const cov = coveredText(page);
        for (const f of cov.text) r.covered.push({ page: i, text: f.text, dark: f.dark, rewrite: Boolean(f.rewrite), manual: f.manual });
        r.pictures += cov.pictures.length;
        r.marks += cov.marks;
        if (cov.invisible) r.invisiblePages++;
        for (const a of page.getAnnotations()) {
          const t = a.getType();
          if (["Link", "Widget", "Redact", "Popup"].includes(t)) continue;
          if (t === "FileAttachment") { r.attachments.push({ name: "attached to a comment" }); continue; }
          r.comments++;
          try { const au = a.getAuthor(); if (au && au !== "Anchor PDF") authors.add(au); } catch { /* no author */ }
        }
      }
      r.authors = [...authors].slice(0, 12);
      try {
        for (const [name, ref] of Object.entries(doc.getEmbeddedFiles())) {
          let size = 0;
          try { size = doc.getEmbeddedFileContents(ref)?.getLength() || 0; } catch { /* unreadable */ }
          r.attachments.push({ name, size });
        }
      } catch { /* no attachments */ }
      const cameras = new Set();
      forEachDict(doc, (obj, ref) => {
        if (BAD_ACTIONS.has(nameOf(obj.get("S")))) r.scripts++;
        for (const k of ["A", "OpenAction", "Next"]) { const v = obj.get(k); if (v.isDictionary() && !v.isIndirect() && BAD_ACTIONS.has(nameOf(v.get("S")))) r.scripts++; }
        const aa = obj.get("AA");
        if (aa.isDictionary() && !aa.isIndirect()) aa.forEach((v) => { if (v.isDictionary() && !v.isIndirect() && BAD_ACTIONS.has(nameOf(v.get("S")))) r.scripts++; });
        if (!obj.get("PieceInfo").isNull()) r.privateData++;
        if (!obj.get("Thumb").isNull()) r.thumbs++;
        if (!obj.get("Metadata").isNull()) r.xmp = true;
        if (nameOf(obj.get("FT")) && nameOf(obj.get("FT")) !== "Sig") {
          const v = obj.get("V");
          if (!v.isNull() && !(v.isString() && !v.asString()) && !(v.isName() && v.asName() === "Off")) r.filled++;
        }
        if (ref.isStream() && nameOf(obj.get("Subtype")) === "Image" && isJpeg(obj)) {
          let info;
          try { info = exifInfo(ref.readRawStream().asUint8Array()); } catch { return; }
          if (info.exif || info.extra) {
            r.photos++;
            if (r.photoList.length < 30) {
              const page = pageOfImage.get(ref.asIndirect());
              r.photoList.push({ page: page == null ? null : page + 1, camera: info.camera, taken: info.taken, software: info.software || info.xmpTool, artist: info.artist, copyright: info.copyright, lat: info.lat, lon: info.lon, xmp: info.xmp, iptc: info.iptc, comment: info.comment });
            }
          }
          if (info.gps) r.gps++;
          if (info.camera) cameras.add(info.camera);
        }
      });
      const acro = doc.getTrailer().get("Root").get("AcroForm");
      if (acro.isDictionary() && !acro.get("XFA").isNull()) r.scripts++;
      r.cameras = [...cameras].slice(0, 6);
      r.photoList.sort((a, b) => (a.page ?? 1e9) - (b.page ?? 1e9));
      return r;
    } finally {
      doc.destroy?.();
    }
  }

  function addRedact(page, b) {
    const a = page.createAnnotation("Redact");
    a.setRect([b.x0, b.y0, b.x1, b.y1]);
    a.update();
  }

  // Removes what `inspect` finds, as chosen in `c`:
  // { covered, metadata, comments: "keep" | "names" | "all", attachments, scripts, privateData, photoInfo }.
  async function cleanDoc(doc, c) {
    const root = doc.getTrailer().get("Root");
    const n = doc.countPages();
    for (let i = 0; i < n; i++) {
      let page = doc.loadPage(i);
      if (c.covered) {
        if (page.getAnnotations().some((a) => a.getType() === "Redact")) { page.applyRedactions(true, 2, 1, 0); page = doc.loadPage(i); }
        const cov = coveredText(page);
        const cuts = cov.text.flatMap((f) => (f.rewrite ? [f.rewrite.area] : f.cuts));
        if (cuts.length) { cuts.forEach((b) => addRedact(page, b)); page.applyRedactions(false, 0, 0, 0); page = doc.loadPage(i); }
        const runs = cov.text.flatMap((f) => f.rewrite?.runs || []);
        if (runs.length) {
          const cb = contentBuilder(doc, page);
          for (const r of runs) await drawText(doc, cb, { font: r.font, size: r.size, color: r.color, lines: [r.text], x: r.x, y: r.y });
          cb.finish();
          page = doc.loadPage(i);
        }
        if (cov.pictures.length) { cov.pictures.forEach((f) => addRedact(page, f.rect)); page.applyRedactions(false, 2, 0, 1); page = doc.loadPage(i); }
      }
      if (c.comments === "all" || c.attachments) {
        for (const a of page.getAnnotations()) {
          const t = a.getType();
          if (["Link", "Widget", "Redact"].includes(t)) continue;
          if (c.comments === "all" || (c.attachments && t === "FileAttachment")) page.deleteAnnotation(a);
        }
      }
    }
    if (c.attachments) {
      const names = root.get("Names");
      if (names.isDictionary()) names.delete("EmbeddedFiles");
      root.delete("AF");
    }
    if (c.scripts) {
      const names = root.get("Names");
      if (names.isDictionary()) names.delete("JavaScript");
      const af = root.get("AcroForm");
      if (af.isDictionary()) af.delete("XFA");
    }
    if (c.metadata) {
      const info = doc.addObject(doc.newDictionary());
      doc.getTrailer().put("Info", info);
    }
    forEachDict(doc, (obj, ref) => {
      if (c.metadata && !obj.get("Metadata").isNull()) obj.delete("Metadata");
      if (c.privateData) { if (!obj.get("PieceInfo").isNull()) obj.delete("PieceInfo"); if (!obj.get("Thumb").isNull()) obj.delete("Thumb"); }
      if (c.scripts) {
        if (!obj.get("AA").isNull()) obj.delete("AA");
        for (const k of ["A", "OpenAction", "Next"]) {
          const v = obj.get(k);
          if (v.isDictionary() && BAD_ACTIONS.has(nameOf(v.get("S")))) obj.delete(k);
        }
      }
      if (c.comments === "names") {
        const st = nameOf(obj.get("Subtype"));
        if (obj.get("Rect").isArray() && st && st !== "Widget" && st !== "Link" && !obj.get("T").isNull()) obj.delete("T");
      }
      if (c.photoInfo && ref.isStream() && nameOf(obj.get("Subtype")) === "Image" && isJpeg(obj)) {
        try {
          const clean = stripJpeg(ref.readRawStream().asUint8Array());
          if (clean) ref.writeRawStream(new mupdf.Buffer(clean));
        } catch { /* leave a photo we cannot read as it is */ }
      }
    });
  }

  /* ---------- personal details: account numbers, ID numbers, e-mail, phone ---------- */

  const IBAN_LENGTHS = { AD: 24, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GI: 23, GR: 27, HR: 21, HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27, TR: 26, VA: 22 };
  function ibanOk(s) {
    const t = s.replace(/[\s ]/g, "");
    const len = IBAN_LENGTHS[t.slice(0, 2)];
    if (len ? t.length !== len : t.length < 15 || t.length > 34) return false;
    let m = 0;
    for (const ch of t.slice(4) + t.slice(0, 4)) {
      const v = parseInt(ch, 36);
      if (Number.isNaN(v)) return false;
      m = (v > 9 ? m * 100 + v : m * 10 + v) % 97;
    }
    return m === 1;
  }
  // Belgian national register (and BIS) number: birth date, then a serial, then 97 minus the rest after dividing by 97.
  function nationalOk(d) {
    if (d.length !== 11) return false;
    const month = Number(d.slice(2, 4)), day = Number(d.slice(4, 6));
    if (month > 52 || month % 20 > 12 || day > 31) return false;
    const base = Number(d.slice(0, 9)), cc = Number(d.slice(9));
    return 97 - (base % 97) === cc || 97 - ((2000000000 + base) % 97) === cc;
  }
  const companyOk = (d) => d.length === 10 && 97 - (Number(d.slice(0, 8)) % 97) === Number(d.slice(8));
  function luhn(d) {
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
      let v = Number(d[d.length - 1 - i]);
      if (i % 2) { v *= 2; if (v > 9) v -= 9; }
      sum += v;
    }
    return sum % 10 === 0;
  }
  const digits = (s) => s.replace(/\D/g, "");
  const PERSONAL = [
    ["iban", /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:[  ]?[A-Z0-9]{4}){2,7}(?:[  ]?[A-Z0-9]{1,3})?(?![A-Z0-9])/g, ibanOk],
    ["national", /(?<![\d.])\d{2}[. ]?\d{2}[. ]?\d{2}[-. ]?\d{3}[-. ]?\d{2}(?![\d])/g, (s) => nationalOk(digits(s))],
    ["card", /(?<![\d])\d(?:[ -]?\d){12,18}(?!\d)/g, (s) => { const d = digits(s); return /^[3-6]/.test(d) && !/^(\d)\1+$/.test(d) && luhn(d); }],
    ["company", /(?<![A-Z\d])(?:BE[  ]?)?[01]\d{3}[. ]?\d{3}[. ]?\d{3}(?!\d)/g, (s) => companyOk(digits(s))],
    ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, () => true],
    // Without a + in front, a phone number needs spaces, dots or slashes, or must be a Belgian mobile number (04...),
    // so order and invoice numbers are not taken for phone numbers.
    ["phone", /(?<![\d+])(?:\+\d{2,3}|00\d{2,3}|0)[  ./-]?(?:\(0\)[  ]?)?\d{1,4}(?:[  ./-]?\d{2,4}){2,4}(?!\d)/g, (s) => {
      const t = s.trim(), d = digits(t);
      if (d.length < 9 || d.length > 15) return false;
      return t.startsWith("+") || /[ \u00a0./-]/.test(t) || /^04\d{8}$/.test(d);
    }],
  ];

  // Finds personal details, line by line, with a box around each one for redaction.
  function findPersonal(id, maxHits = 2000) {
    const { doc } = entry(id);
    const hits = [];
    const n = doc.countPages();
    for (let i = 0; i < n && hits.length < maxHits; i++) {
      const st = doc.loadPage(i).toStructuredText("preserve-whitespace");
      let text = "", quads = [];
      const flush = () => {
        if (text.trim().length >= 6) {
          const taken = [];
          for (const [kind, re, ok] of PERSONAL) {
            re.lastIndex = 0;
            for (const m of text.matchAll(re)) {
              const a = m.index, b = a + m[0].length;
              if (taken.some(([x, y]) => a < y && x < b) || !ok(m[0])) continue;
              taken.push([a, b]);
              const qs = quads.slice(a, b).filter((q, k) => text[a + k].trim());
              if (!qs.length) continue;
              const xs = qs.flatMap((q) => [q[0], q[2], q[4], q[6]]), ys = qs.flatMap((q) => [q[1], q[3], q[5], q[7]]);
              const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
              hits.push({ page: i, kind, text: m[0].trim(), quad: [x0, y0, x1, y0, x0, y1, x1, y1] });
            }
          }
        }
        text = ""; quads = [];
      };
      st.walk({
        beginLine() { flush(); },
        onChar(c, origin, f, size, q) { for (const ch of c) { text += ch; quads.push(q); } },
        endLine() { flush(); },
      });
      flush();
    }
    return hits;
  }

  /* ---------- building the output file ---------- */

  function sameAsSource(spec) {
    if (!spec.pages.length) return null;
    const src = spec.pages[0].src;
    const e = docs.get(src);
    if (!e || e.doc.countPages() !== spec.pages.length) return null;
    for (let i = 0; i < spec.pages.length; i++) if (spec.pages[i].src !== src || spec.pages[i].index !== i) return null;
    return src;
  }

  function cloneDoc(doc) {
    return new mupdf.PDFDocument(doc.saveToBuffer("encrypt=none"));
  }

  // graftPage copies a page without its annotations. This puts the comments (with their pop-ups and
  // replies) back on the copy, and the form fields when the whole form comes along (graftForms).
  // Each comment is copied key by key: grafting it whole would also copy its old page (/P), and with that
  // page the whole page tree of the source.
  function copyAnnots(out, map, src, srcIndex, outIndex, withWidgets) {
    const arr = src.findPage(srcIndex).get("Annots");
    if (!arr.isArray() || !arr.length) return;
    const op = out.findPage(outIndex);
    const list = [];
    arr.forEach((a) => {
      const type = nameOf(a.get("Subtype"));
      if (!type || type === "Link" || (type === "Widget" && !withWidgets)) return;
      list.push({ a, type, num: a.isIndirect() ? a.asIndirect() : 0 });
    });
    if (!list.length) return;
    const refs = new Map();
    for (const it of list) {
      if (it.type === "Widget") it.ref = map.graftObject(it.a); // the same object as the field graftForms copies
      else it.ref = out.addObject(out.newDictionary());
      if (it.num) refs.set(it.num, it.ref);
    }
    const annots = out.newArray();
    for (const it of list) {
      if (it.type !== "Widget") {
        it.a.forEach((v, k) => {
          if (k === "P" || k === "StructParent") return;
          if (v.isIndirect() && refs.has(v.asIndirect())) return it.ref.put(k, refs.get(v.asIndirect()));
          if ((k === "IRT" || k === "Popup" || k === "Parent") && v.isIndirect()) return; // on another page
          it.ref.put(k, map.graftObject(v));
        });
      }
      it.ref.put("P", op);
      annots.push(it.ref);
    }
    op.put("Annots", annots);
  }

  // Links are made again on the copy: one to a page that is still in the file points to its new place,
  // one to a page that was left out is dropped.
  function copyLinks(out, src, srcIndex, outIndex, placeOf) {
    let links;
    try { links = src.loadPage(srcIndex).getLinks(); } catch { return; }
    if (!links.length) return;
    const page = out.loadPage(outIndex);
    for (const l of links) {
      try {
        if (l.isExternal()) { if (l.getURI()) page.createLink(l.getBounds(), l.getURI()); continue; }
        const d = src.resolveLinkDestination(l);
        const to = placeOf(d.page);
        if (to < 0) continue;
        page.createLink(l.getBounds(), out.formatLinkURI({ ...d, chapter: 0, page: to }));
      } catch { /* a link that cannot be read is left out */ }
    }
  }

  // Copies the interactive form of every source whose pages are all included.
  function graftForms(out, used) {
    const fields = [];
    let dr = null, da = null;
    for (const [src, info] of used) {
      const doc = entry(src).doc;
      if (info.pages.size !== doc.countPages()) continue;
      const af = doc.getTrailer().get("Root").get("AcroForm");
      if (af.isNull()) continue;
      const f = af.get("Fields");
      if (f.isArray()) f.forEach((v) => fields.push(info.map.graftObject(v)));
      if (!dr && !af.get("DR").isNull()) dr = info.map.graftObject(af.get("DR"));
      if (!da && !af.get("DA").isNull()) da = af.get("DA").asString();
    }
    if (!fields.length) return;
    const acro = out.newDictionary();
    const arr = out.newArray();
    fields.forEach((f) => arr.push(f));
    acro.put("Fields", arr);
    if (dr) acro.put("DR", dr);
    if (da) acro.put("DA", out.newString(da));
    out.getTrailer().get("Root").put("AcroForm", acro);
  }

  async function build(spec, onProgress = () => {}) {
    let out;
    const src = sameAsSource(spec);
    if (src) {
      out = cloneDoc(entry(src).doc);
    } else {
      out = new mupdf.PDFDocument();
      const used = new Map();
      spec.pages.forEach((p, i) => {
        let u = used.get(p.src);
        if (!u) used.set(p.src, (u = { map: out.newGraftMap(), pages: new Set() }));
        u.map.graftPage(-1, entry(p.src).doc, p.index);
        u.pages.add(p.index);
        if (i % 20 === 0) onProgress({ step: "pages", done: i, total: spec.pages.length });
      });
      const first = new Map(); // "source:page" -> its first place in the new file
      spec.pages.forEach((p, i) => { const k = `${p.src}:${p.index}`; if (!first.has(k)) first.set(k, i); });
      spec.pages.forEach((p, i) => {
        const doc = entry(p.src).doc;
        const whole = used.get(p.src).pages.size === doc.countPages();
        copyAnnots(out, used.get(p.src).map, doc, p.index, i, whole && first.get(`${p.src}:${p.index}`) === i);
        copyLinks(out, doc, p.index, i, (n) => first.get(`${p.src}:${n}`) ?? -1);
      });
      graftForms(out, used);
    }
    // User edits, page by page (ctx: what the pages share, such as the names of new form fields, and where each
    // page landed, for links to a page)
    const ctx = { keyIndex: new Map() };
    spec.pages.forEach((p, i) => { if (p.key && !ctx.keyIndex.has(p.key)) ctx.keyIndex.set(p.key, i); });
    for (let i = 0; i < spec.pages.length; i++) {
      const objs = spec.objects?.[spec.pages[i].key];
      if (objs && objs.length) await applyObjects(out, i, objs, ctx);
    }
    if (spec.background && (spec.background.color || spec.background.image)) await stampBackground(out, spec.background);
    if (spec.watermark?.text) await stampWatermark(out, spec.watermark);
    if (spec.pageNumbers) await stampPageNumbers(out, spec.pageNumbers);
    if (spec.pageLabels) setPageLabels(out, spec.pageLabels);
    if (spec.transitions) setTransitions(out, spec.transitions);
    // Export comments / form data: read from the document as it would be saved, then nothing is saved
    if (spec.collect) {
      const ids = spec.pages[0] ? fileIds(entry(spec.pages[0].src).doc) : null;
      const res = spec.collect === "fields" ? { fields: fieldRecords(out), ids } : { comments: annotRecords(out), ids };
      out.destroy?.();
      mupdf.emptyStore?.();
      return res;
    }
    // Bookmarks: the ones made or changed here, else the files' own on the pages that came along
    if (Array.isArray(spec.outline)) writeOutline(out, spec.outline);
    else if (!src) writeOutline(out, derivedOutline(spec.pages));
    if (spec.attachments) setAttachments(out, spec.attachments);
    if (spec.clean) await cleanDoc(out, spec.clean);
    if (spec.flatten?.forms || spec.flatten?.annots) out.bake(Boolean(spec.flatten.annots), Boolean(spec.flatten.forms));
    if (spec.metadata && !spec.clean?.metadata) {
      for (const [k, v] of Object.entries(spec.metadata)) if (v != null) out.setMetaData("info:" + k, String(v));
    }
    out.setMetaData("info:Producer", PRODUCER);
    let report = null;
    const level = spec.compress || "normal";
    if (level === "medium") report = downsampleImages(out, 2000, 75);
    if (level === "strong") report = downsampleImages(out, 1400, 60);
    if (level === "smaller") report = downsampleImages(out, 1000, 55);
    if (level === "smallest") report = downsampleImages(out, 700, 45);
    if (spec.subsetFonts !== false) {
      try { out.subsetFonts(); } catch (e) { host.warn?.("Font subsetting skipped: " + e.message); }
    }
    const opts = ["garbage=compact", "compress=yes", "compress-images=yes", "compress-fonts=yes"];
    if (level !== "normal") opts.push("clean=yes", "objstms=yes");
    if (spec.security?.userPassword || spec.security?.ownerPassword) {
      opts.push("encrypt=aes-256");
      if (spec.security.userPassword) opts.push("user-password=" + spec.security.userPassword);
      opts.push("owner-password=" + (spec.security.ownerPassword || spec.security.userPassword));
      if (spec.security.permissions != null) opts.push("permissions=" + spec.security.permissions);
    } else {
      opts.push("encrypt=none");
    }
    const saved = out.saveToBuffer(opts.join(","));
    const bytes = new Uint8Array(saved.asUint8Array());
    // free the engine's copies right away; waiting for the garbage collector can double the memory in use
    saved.destroy?.();
    out.destroy?.();
    mupdf.emptyStore?.();
    return { bytes, report };
  }

  /* ---------- other exports ---------- */

  function pageImages(id, indexes, format, dpi, quality) {
    const { doc } = entry(id);
    const scale = dpi / 72;
    return indexes.map((i) => {
      const pix = doc.loadPage(i).toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
      const data = format === "jpg" ? pix.asJPEG(quality || 85) : pix.asPNG();
      const out = new Uint8Array(data);
      pix.destroy?.();
      return out;
    });
  }

  function toDocx(id, indexes) {
    const { doc } = entry(id);
    const buf = new mupdf.Buffer();
    const writer = new mupdf.DocumentWriter(buf, "docx", "");
    for (const i of indexes || [...Array(doc.countPages()).keys()]) {
      const page = doc.loadPage(i);
      const dev = writer.beginPage(page.getBounds());
      page.run(dev, mupdf.Matrix.identity);
      writer.endPage();
    }
    writer.close();
    return new Uint8Array(buf.asUint8Array());
  }

  // Keeps user images (signatures, photos, stamps). Big opaque PNG photos are stored as JPEG,
  // because PDF has no PNG compression and they would otherwise grow several times.
  // Page text and pictures in reading order, for the Word writer (docx.js).
  function docxData(id, indexes, onProgress = () => {}) {
    const { doc } = entry(id);
    const list = indexes || [...Array(doc.countPages()).keys()];
    return list.map((i, k) => {
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const st = page.toStructuredText("preserve-images,preserve-whitespace");
      const blocks = [];
      let block = null, line = null;
      st.walk({
        onImageBlock(bbox, transform, image) {
          try {
            const pix = image.toPixmap();
            const rgb = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, true);
            const alpha = Boolean(rgb.getAlpha());
            const data = alpha ? rgb.asPNG() : rgb.asJPEG(85);
            blocks.push({ type: "image", bbox, data: new Uint8Array(data), jpeg: !alpha });
          } catch { /* skip pictures MuPDF cannot decode */ }
        },
        beginTextBlock(bbox) { block = { type: "text", bbox, lines: [] }; },
        beginLine(bbox) { line = { bbox, spans: [] }; },
        onChar(c, origin, f, size, quad, color) {
          if (!line) return;
          const fname = f.getName();
          const bold = f.isBold() || /bold|black|heavy|semibold/i.test(fname);
          const italic = f.isItalic() || /italic|oblique/i.test(fname);
          const serif = f.isSerif() || /times|serif|roman|georgia|garamond|cambria/i.test(fname) && !/sans/i.test(fname);
          const mono = f.isMono() || /courier|mono|consolas/i.test(fname);
          const s = Math.round(size * 2) / 2;
          const last = line.spans[line.spans.length - 1];
          if (last && last.bold === bold && last.italic === italic && last.size === s && last.serif === serif && last.mono === mono && String(last.color) === String(color)) last.text += c;
          else line.spans.push({ text: c, bold, italic, size: s, serif, mono, color });
        },
        endLine() { if (line && line.spans.length && block) block.lines.push(line); line = null; },
        endTextBlock() { if (block && block.lines.length) blocks.push(block); block = null; },
      });
      onProgress({ done: k + 1, total: list.length });
      return { width: b[2] - b[0], height: b[3] - b[1], blocks };
    });
  }

  function registerImage(id, bytes) {
    let img = new mupdf.Image(bytes);
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    if (isPng && img.getWidth() * img.getHeight() > 300000 && !img.getMask()) {
      const pix = img.toPixmap();
      if (!pix.getAlpha()) {
        bytes = new Uint8Array(pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB).asJPEG(90));
        img = new mupdf.Image(bytes);
      }
    }
    images.set(id, bytes);
    return { w: img.getWidth(), h: img.getHeight() };
  }

  return {
    open, unlock, openImage, blank, close, info: docInfo,
    render, renderPng, lines, ownText, words, slidesData, prepareSignature, signatures, signatureData, rangeDigest, selection, search, text, outline, links, props,
    headings, webLinks, resizePages,
    annots, markedText, caretAt, commentSummary, pageLabels,
    addAnnots, removeAnnots, importFdf, mergeComments, fieldValues, fillFields, detectFields, textStats, transitions,
    attachments, attachmentData, extractImages,
    inspect, findPersonal,
    widgets, setWidget, rotate, duplicatePage, cropPage, setCropBox, resetForm, setWidgets,
    registerImage, measure, addTextLayer,
    build, pageImages, toDocx, docxData,
    _docs: docs,
  };
}
