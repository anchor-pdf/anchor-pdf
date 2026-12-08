// Engine tests in Node: node tests/engine.test.mjs <fixtures-dir> <out-dir>
import * as mupdf from "../vendor/mupdf/mupdf.js";
import { createEngine } from "../src/engine.js";
import { buildDocx } from "../src/docx.js";
import { matchFont } from "../src/fontmatch.js";
const CLASS_SERIF = new Set(["serif", "caladea", "gelasio", "pagella", "bonum", "schola", "garamond"]);
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FIX = process.argv[2] || join(here, "fixtures");
const OUT = process.argv[3] || join(here, "out");
mkdirSync(OUT, { recursive: true });

const engine = createEngine(mupdf, {
  loadFont: async (file) => new Uint8Array(readFileSync(join(here, "..", "fonts", file))),
  warn: (m) => console.warn("warn:", m),
});
const read = (f) => new Uint8Array(readFileSync(join(FIX, f)));
const save = (f, bytes) => writeFileSync(join(OUT, f), bytes);
let failures = 0;
const check = (cond, msg) => { console.log((cond ? "PASS " : "FAIL ") + msg); if (!cond) failures++; };

// 0. navigation: bookmarks, links and properties
{
  const nav = engine.open(read("nav.pdf"), "nav.pdf");
  const ol = engine.outline(nav.id);
  check(ol.length === 3 && ol[2].title === "Chapter 2" && ol[2].page === 2, `outline: ${ol.map((o) => `${o.title}@${o.page}`).join(", ")}`);
  check(ol[2].children.length === 1 && ol[2].children[0].page === 3, "outline child: Section 2.1 on page 4");
  const ln = engine.links(nav.id, 0);
  const internal = ln.find((l) => !l.uri), external = ln.find((l) => l.uri);
  check(internal && internal.page === 2 && internal.w > 50, `internal link to page 3: ${JSON.stringify(internal)}`);
  check(external && external.uri === "https://example.com/", `external link: ${external?.uri}`);
  const pr = engine.props(nav.id);
  check(pr.title === "Navigation test" && pr.author === "Anchor PDF tests" && /PDF/.test(pr.format), `properties: ${pr.title}, ${pr.author}, ${pr.format}`);
  check(engine.outline(engine.blank(595, 842).id).length === 0, "blank page has no outline");
  engine.close(nav.id);
}

// 1. open and inspect
const s = engine.open(read("sample.pdf"), "sample.pdf");
check(s.pageCount === 3, `open sample: ${s.pageCount} pages, title "${s.title}"`);
check(Math.round(s.pages[2].w) === 842 && Math.round(s.pages[2].h) === 595, `rotated page 3 reported landscape ${JSON.stringify(s.pages[2])}`);
const r = engine.render(s.id, 0, 1);
check(r.width === 596 && r.pixels.length === r.width * r.height * 4, `render page 1: ${r.width}x${r.height}`);
const ln = engine.lines(s.id, 0);
check(ln.length > 10 && /Sample contract/.test(ln[0].text), `lines: ${ln.length}, first "${ln[0].text}" size ${ln[0].size.toFixed(1)} font ${ln[0].font.name}`);
const hits = engine.search(s.id, "IBAN");
check(hits.length === 3, `search IBAN: ${hits.length} hits`);
const lb = ln[3].bbox; const sel = engine.selection(s.id, 0, [lb[0] + 1, (lb[1] + lb[3]) / 2], [lb[2] - 1, (lb[1] + lb[3]) / 2]);
check(sel.text.length > 5, `selection text "${sel.text.slice(0, 40)}"`);

// 2. edits on the original file (in-place path)
const imgInfo = engine.registerImage("sig1", read("photo_small.png"));
check(imgInfo.w === 1200, "register image");
const ibanLine = ln.find((l) => l.text.includes("IBAN"));
const p0 = hits.filter((h) => h.page === 0)[0];
const edits = {
  "k0": [
    { type: "text", x: 72, y: 700, size: 14, font: "sans", color: [0, 0, 0.6], lines: ["Elif Şahin — Școală Țară", "İlk, Işık, ğüöç"] },
    { type: "text", x: 320, y: 60, size: 28, font: "script-2", color: [0.1, 0.1, 0.4], lines: ["Sam Rivera"] },
    { type: "image", image: "sig1", x: 360, y: 640, w: 180, h: 120 },
    { type: "rect", x: 60, y: 120, w: 200, h: 40, stroke: [1, 0, 0], lineWidth: 2 },
    { type: "ellipse", x: 300, y: 120, w: 120, h: 50, stroke: [0, 0.5, 0], fill: [0.8, 1, 0.8] },
    { type: "line", x1: 60, y1: 200, x2: 260, y2: 240, stroke: [0, 0, 1], lineWidth: 2, arrow: true },
    { type: "ink", stroke: [0.5, 0, 0.5], lineWidth: 2, paths: [[400, 300, 420, 310, 440, 305, 460, 330, 480, 320]] },
    { type: "whiteout", x: 70, y: 250, w: 150, h: 16 },
    { type: "highlight", quads: engine.search(s.id, "quick brown fox")[0].quads, color: [1, 0.9, 0] },
    { type: "redact", mode: "all", quads: p0.quads.length ? [ibanLine ? [ibanLine.bbox[0], ibanLine.bbox[1], ibanLine.bbox[2], ibanLine.bbox[1], ibanLine.bbox[0], ibanLine.bbox[3], ibanLine.bbox[2], ibanLine.bbox[3]] : p0.quads[0]] : [] },
    { type: "note", x: 500, y: 40, text: "Check this clause" },
  ],
  "k2": [
    { type: "text", x: 60, y: 80, size: 18, font: "serif-bold", color: [0.6, 0, 0], lines: ["On the rotated page: Ş ğ ș ț"] },
  ],
};
// fix the redact quad: the IBAN line bbox as a quad
if (ibanLine) {
  const [x0, y0, x1, y1] = [ibanLine.bbox.x ?? ibanLine.bbox[0], ibanLine.bbox.y ?? ibanLine.bbox[1], 0, 0];
}
const lineBox = (l) => {
  const b = Array.isArray(l.bbox) ? l.bbox : [l.bbox.x, l.bbox.y, l.bbox.x + l.bbox.w, l.bbox.y + l.bbox.h];
  return { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] };
};
edits.k0 = edits.k0.filter((o) => o.type !== "redact");
edits.k0.push({ type: "redact", mode: "all", ...lineBox(ibanLine) });
// "edit text": replace line 4 of page 1 with new words
const l4 = ln.find((l) => l.text.startsWith("Line 4:"));
edits.k0.push({ type: "redact", mode: "text", ...lineBox(l4) });
edits.k0.push({ type: "text", x: l4.origin[0], y: l4.origin[1], size: l4.size, font: "sans", color: [0, 0, 0], lines: ["Line 4 was edited by Anchor PDF ✓"] });

const pages = [0, 1, 2].map((i) => ({ src: s.id, index: i, key: "k" + i }));
let t0 = Date.now();
const b1 = await engine.build({
  pages,
  objects: edits,
  pageNumbers: { position: "bottom-center", format: "Page {n} of {total}", size: 9 },
  watermark: { text: "CONFIDENTIAL", size: 64, opacity: 0.2, angle: 45 },
});
save("edited.pdf", b1.bytes);
check(b1.bytes.length > 1000, `build edited.pdf ${(b1.bytes.length / 1024).toFixed(0)} KB in ${Date.now() - t0} ms`);
// comments and highlights carry a creation and a change date (Foxit showed 1698 for undated ones)
{
  const d = new mupdf.PDFDocument(b1.bytes);
  const dated = d.loadPage(0).getAnnotations().filter((a) => ["Highlight", "Text"].includes(a.getType()));
  const year = (dt) => dt.getUTCFullYear();
  check(dated.length >= 2 && dated.every((a) => year(a.getCreationDate()) >= 2024 && year(a.getModificationDate()) >= 2024),
    `comments carry dates: ${dated.map((a) => a.getType() + " " + a.getModificationDate().toISOString().slice(0, 10)).join(", ")}`);
  d.destroy?.();
}

// verify the result with MuPDF itself
const e1 = engine.open(b1.bytes, "edited.pdf");
const txt = engine.text(e1.id);
check(!txt.split("\f")[0].includes("GB82") && txt.split("\f")[1].includes("GB82"), "redacted IBAN is gone from page 1 only");
check(txt.includes("Elif Şahin") && txt.includes("Școală Țară") && txt.includes("İlk"), "Turkish and Romanian text is extractable");
check(txt.includes("Line 4 was edited"), "edited line text present");
check(!/Line 4: Lorem/.test(txt.split("\f")[0]), "old line 4 text removed");
check(txt.includes("Page 1 of 3") && txt.includes("Page 3 of 3"), "page numbers present");
check(txt.includes("CONFIDENTIAL"), "watermark text present");
check(txt.includes("On the rotated page"), "text on rotated page present");
const rr = engine.renderPng(e1.id, 0, 1.2); save("edited-p1.png", rr.png);
const rr3 = engine.renderPng(e1.id, 2, 1.0); save("edited-p3.png", rr3.png);

// 3. merge and reorder
const s2 = engine.open(read("second.pdf"), "second.pdf");
const b2 = await engine.build({ pages: [
  { src: s.id, index: 0, key: "a" }, { src: s2.id, index: 1, key: "b" }, { src: s.id, index: 2, key: "c" }, { src: s2.id, index: 0, key: "d" },
] });
save("merged.pdf", b2.bytes);
const e2 = engine.open(b2.bytes, "merged.pdf");
check(e2.pageCount === 4, `merged has ${e2.pageCount} pages`);
const t2 = engine.text(e2.id).split("\f");
check(/page 2/.test(t2[1]) && /Second/.test(t2[1]) && /page 1/.test(t2[3]), "merged page order correct");

// 4. rotate a page in a source and export
engine.rotate(s2.id, 0, 90);
const b2b = await engine.build({ pages: [{ src: s2.id, index: 0, key: "x" }, { src: s2.id, index: 1, key: "y" }] });
const e2b = engine.open(b2b.bytes, "rot.pdf");
check(Math.round(e2b.pages[0].w) === 595, `rotated page exported portrait: ${JSON.stringify(e2b.pages[0])}`);

// 5. password
const b3 = await engine.build({ pages, security: { userPassword: "geheim123" } });
save("protected.pdf", b3.bytes);
const e3 = engine.open(b3.bytes, "protected.pdf");
check(e3.needsPassword === true, "protected file asks for a password");
const e3b = engine.unlock(e3.id, "wrong");
check(e3b.wrongPassword === true, "wrong password refused");
const e3c = engine.unlock(e3.id, "geheim123");
check(e3c.pageCount === 3, "right password opens it");

// 6. compression
const big = engine.open(read("sample.pdf"), "sample.pdf");
for (const level of ["normal", "medium", "strong"]) {
  t0 = Date.now();
  const b = await engine.build({ pages: [0, 1, 2].map((i) => ({ src: big.id, index: i, key: "z" + i })), compress: level });
  save(`compress-${level}.pdf`, b.bytes);
  console.log(`  ${level}: ${(b.bytes.length / 1024).toFixed(0)} KB (input ${(read("sample.pdf").length / 1024).toFixed(0)} KB) ${JSON.stringify(b.report)} ${Date.now() - t0} ms`);
}

// 6b. compression with the same photo twice (as in merged files) and a palette picture: it must work and keep the colours
{
  const d = new mupdf.PDFDocument();
  const W = 700, H = 500;
  const rgb = new Uint8Array(W * H * 3), idx = new Uint8Array(W * H), pal = new Uint8Array(256 * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 3;
    rgb[o] = Math.round((x * 255) / W); rgb[o + 1] = Math.round((y * 255) / H); rgb[o + 2] = 128;
    idx[y * W + x] = Math.round((x * 255) / W);
  }
  for (let i = 0; i < 256; i++) { pal[i * 3] = 255 - i; pal[i * 3 + 1] = 0; pal[i * 3 + 2] = i; }
  const image = (bytes, cs) => {
    const o = d.newDictionary();
    o.put("Type", "XObject"); o.put("Subtype", "Image"); o.put("Width", W); o.put("Height", H); o.put("BitsPerComponent", 8); o.put("ColorSpace", cs);
    return d.addRawStream(bytes, o);
  };
  const indexed = d.newArray();
  indexed.push(d.newName("Indexed")); indexed.push(d.newName("DeviceRGB")); indexed.push(255); indexed.push(d.addRawStream(pal, d.newDictionary()));
  const imgs = [image(rgb, d.newName("DeviceRGB")), image(rgb, d.newName("DeviceRGB")), image(idx, indexed)];
  imgs.forEach((im, i) => {
    const res = d.newDictionary(), xo = d.newDictionary();
    xo.put("Im", im); res.put("XObject", xo);
    d.insertPage(-1, d.addPage([0, 0, 595, 842], 0, res, "q 500 0 0 357 47 400 cm /Im Do Q"));
  });
  const src = engine.open(new Uint8Array(d.saveToBuffer("").asUint8Array()), "twins.pdf");
  let res, err = "";
  try { res = await engine.build({ pages: [0, 1, 2].map((i) => ({ src: src.id, index: i, key: "t" + i })), compress: "medium" }); } catch (e) { err = e.message; }
  check(res && res.report.changed === 3, `compress: the same photo twice and a palette picture all shrink ${err || JSON.stringify(res?.report)}`);
  if (res) {
    const o = new mupdf.PDFDocument(res.bytes);
    const spaces = [];
    for (let i = 1; i < o.countObjects(); i++) {
      const obj = o.newIndirect(i).resolve();
      if (obj.isDictionary() && obj.get("Subtype").isName() && obj.get("Subtype").asName() === "Image") spaces.push(obj.get("ColorSpace").asName());
    }
    check(spaces.length === 3 && !spaces.includes("DeviceGray"), `compress keeps the palette picture in colour: ${spaces.join(", ")}`);
  }
}

// 7. images to PDF
const im = engine.openImage(read("photo.jpg"), "photo.jpg", { size: "a4", margin: 20 });
check(im.pageCount === 1 && Math.round(im.pages[0].w) === 842, `image page A4 landscape ${JSON.stringify(im.pages[0])}`);
const b5 = await engine.build({ pages: [{ src: im.id, index: 0, key: "i" }, { src: s.id, index: 0, key: "j" }] });
save("image-plus-pdf.pdf", b5.bytes);

// 8. forms
const f = engine.open(read("form.pdf"), "form.pdf");
check(f.hasForm, "form detected");
let ws = engine.widgets(f.id, 0);
console.log("  widgets:", ws.map((w) => `${w.name}:${w.type}=${w.value}${w.options ? "[" + w.options.join("|") + "]" : ""}`).join(", "));
const idx = (n, t) => ws.findIndex((w) => w.name === n && (!t || w.type === t));
ws = engine.setWidget(f.id, 0, idx("fullname"), "Elif Şahin");
ws = engine.setWidget(f.id, 0, idx("agree"), true);
ws = engine.setWidget(f.id, 0, idx("lang"), "Nederlands");
const radios = ws.filter((w) => w.name === "gender");
ws = engine.setWidget(f.id, 0, ws.indexOf(radios[1]), true);
ws = engine.setWidget(f.id, 0, idx("comments"), "Line one\nLine two");
const b6 = await engine.build({ pages: [{ src: f.id, index: 0, key: "f" }] });
save("form-filled.pdf", b6.bytes);
const b6f = await engine.build({ pages: [{ src: f.id, index: 0, key: "f" }], flatten: { forms: true } });
save("form-flattened.pdf", b6f.bytes);
const ef = engine.open(b6.bytes, "filled");
const wf = engine.widgets(ef.id, 0);
check(wf.find((w) => w.name === "fullname").value === "Elif Şahin", "form value saved");
check(engine.open(b6f.bytes, "flat").hasForm === false, "flattened form has no fields left");
check(engine.text(engine.open(b6f.bytes, "flat2").id).includes("Elif"), "flattened value is page text");

// 9. Word
t0 = Date.now();
const docx = buildDocx(engine.docxData(s.id));
save("sample.docx", docx);
check(docx[0] === 0x50 && docx[1] === 0x4b, `docx written ${(docx.length / 1024).toFixed(0)} KB in ${Date.now() - t0} ms`);

// 10. OCR text layer
const sc = engine.open(read("scan.pdf"), "scan.pdf");
check(engine.text(sc.id).trim() === "", "scan has no text before OCR");
await engine.addTextLayer(sc.id, 0, [
  { text: "lighthouse", x0: 160, y0: 600, x1: 400, y1: 650 },
  { text: "Şahin", x0: 420, y0: 600, x1: 560, y1: 650 },
], 1654, 2339);
check(engine.search(sc.id, "lighthouse").length === 1, "OCR layer makes the scan searchable");
const b7 = await engine.build({ pages: [{ src: sc.id, index: 0, key: "s" }] });
save("scan-ocr.pdf", b7.bytes);

// 11. other formats
const pngs = engine.pageImages(s.id, [0], "png", 100);
save("page1.png", pngs[0]);
check(pngs[0][1] === 0x50, "page to PNG");

// 12. Excel, PowerPoint and Compare
{
  const { pagesToSheets, buildXlsx } = await import("../src/xlsx.js");
  const { buildPptx } = await import("../src/pptx.js");
  const { compareWords } = await import("../src/diff.js");
  const st = engine.open(read("statement.pdf"), "statement.pdf");
  const sheets = pagesToSheets(engine.words(st.id));
  const rows = sheets[0].rows;
  const salary = rows.find((r) => r[1]?.t === "Salary November");
  check(salary && salary[0].date && salary[3].v === 3250 && salary[4].v === 4450, "statement row: date, amount 3.250,00 and balance as numbers");
  const xlsx = buildXlsx(sheets);
  save("statement.xlsx", xlsx);
  check(xlsx[0] === 0x50 && xlsx[1] === 0x4b, "Excel file is a zip package");
  const slides = engine.slidesData(st.id, null, 120);
  check(slides.length === 2 && slides[0].lines.some((l) => l.spans.map((x) => x.text).join("") === "Salary November"), "slides keep each line of text as text");
  const pptx = buildPptx(slides, { title: "statement" });
  save("statement.pptx", pptx);
  check(pptx.length > 2000, "PowerPoint file written");
  const ph = engine.open(read("photo.pdf"), "photo.pdf");
  check(engine.slidesData(ph.id, null, 72)[0].lines.length === 0, "a scan without OCR gives no text boxes (its words stay in the picture)");
  const flat = (id) => engine.words(id).flatMap((pg) => pg.words);
  const ca = engine.open(read("compare-old.pdf"), "old"), cb = engine.open(read("compare-new.pdf"), "new");
  const r = compareWords(flat(ca.id), flat(cb.id));
  check(r.mode === "words" && r.changes.length === 6, `compare finds 6 differences (${r.changes.length})`);
  check(r.changes.some((c) => c.type === "added" && c.b.text === "The rent is indexed every year in January."), "an added sentence is reported whole");
  check(r.changes.some((c) => c.type === "removed" && c.a.boxes[0].page === 1), "a removed line is located on page 2");
  const same = compareWords(flat(ca.id), flat(ca.id));
  check(same.changes.length === 0, "a document compared with itself has no differences");
}

// 13. Safe to send: what a PDF hides, personal details, and the clean copy
{
  const bytes = read("leaky.pdf");
  const d = engine.open(bytes, "leaky.pdf");
  const r = engine.inspect(bytes, [d.id]);
  check(r.covered.length === 2 && r.covered.some((c) => c.text.includes("4250")) && r.covered.some((c) => c.text.includes("Old price") && c.rewrite), `text under a black box and under a white box with new text on top: ${r.covered.map((c) => c.text).join(" | ")}`);
  check(r.pictures === 1, "a box over part of a photo: the covered pixels are still there");
  check(r.meta.Author === "Sam Rivera" && r.xmp, "author and a hidden metadata block");
  check(r.versions === 1, "one earlier version kept inside the file");
  check(r.comments === 1 && r.authors[0] === "Sam Rivera", "a comment with the author's name");
  check(r.attachments.length === 1 && r.attachments[0].name === "notes.txt", "an attached file");
  check(r.scripts === 1, "a script that runs when the file opens");
  check(r.photos === 1 && r.gps === 1 && r.cameras[0] === "Apple iPhone 15", `a photo with GPS and camera details (${r.cameras})`);
  check(r.privateData === 1, "private program data on a page");
  const kinds = engine.findPersonal(d.id).map((x) => x.kind).sort().join(",");
  check(kinds === "company,email,iban,national,phone", `personal details found, without order or invoice numbers: ${kinds}`);
  const clean = { covered: true, metadata: true, comments: "names", attachments: true, scripts: true, privateData: true, photoInfo: true };
  const out = await engine.build({ pages: [{ src: d.id, index: 0, key: "q0" }], objects: {}, clean });
  save("leaky-clean.pdf", out.bytes);
  const after = engine.inspect(out.bytes, []);
  check(!after.covered.length && !after.pictures && !Object.keys(after.meta).length && !after.xmp && !after.authors.length && !after.attachments.length && !after.scripts && !after.photos && !after.privateData, "the clean copy has none of it left");
  const c = engine.open(out.bytes, "clean.pdf");
  const txt = engine.text(c.id);
  check(!txt.includes("4250") && !txt.includes("Old price") && txt.includes("New price 950 EUR") && txt.includes("Salary:"), "hidden words are gone, the visible ones stay (the typed-over line is written again)");
  check(after.comments === 1, "the comment stays, without its author");
  // White-out now removes what it covers
  const s2 = engine.open(read("sample.pdf"), "sample.pdf");
  const line = engine.lines(s2.id, 0).find((l) => l.text.startsWith("Line 2:"));
  const b = Array.isArray(line.bbox) ? line.bbox : [line.bbox.x, line.bbox.y, line.bbox.x + line.bbox.w, line.bbox.y + line.bbox.h];
  const w = await engine.build({ pages: [{ src: s2.id, index: 0, key: "w0" }], objects: { w0: [{ type: "whiteout", x: b[0] - 1, y: b[1] - 1, w: b[2] - b[0] + 2, h: b[3] - b[1] + 2 }] } });
  const wd = engine.open(w.bytes, "w.pdf");
  check(!engine.text(wd.id, [0]).includes("Line 2:") && engine.text(wd.id, [0]).includes("Line 3:"), "white-out removes the text under it, and only that");
}


// Comments (1.19): reading the file's own comments, hiding and deleting them, the new comment kinds,
// keeping comments and links when pages are reordered, and the summary
{
  const c = engine.open(read("commented.pdf"), "commented.pdf");
  const list = engine.annots(c.id);
  const note = list.find((a) => a.type === "Text" && a.irt == null), reply = list.find((a) => a.irt != null), hl = list.find((a) => a.type === "Highlight");
  check(list.length === 4 && note?.author === "Reviewer" && reply?.contents === "Agreed." && reply.irt === note.i, `the file's comments are listed with their replies: ${list.map((a) => a.type).join(", ")}`);
  check(hl?.marked === "fifth day" && hl.contents === "Is the fifth day right?", `a highlight comes with the words under it: "${hl?.marked}"`);
  check(note.date === Date.UTC(2026, 10, 20, 9, 30), "the date of a comment is read");
  const ink = (r) => { let n = 0; for (let i = 0; i < r.pixels.length; i += 4) if (r.pixels[i] < 200 || r.pixels[i + 2] < 120) n++; return n; };
  const all = ink(engine.render(c.id, 0, 1)), noHl = ink(engine.render(c.id, 0, 1, { hide: [hl.i] })), none = ink(engine.render(c.id, 0, 1, { annots: false }));
  check(all > noHl && noHl > none, `a deleted comment and "Hide comments" leave the screen (${all} > ${noHl} > ${none} dark pixels)`);
  check(ink(engine.render(c.id, 0, 1)) === all, "hiding is only for that one drawing");
  const at = engine.caretAt(c.id, 0, [200, 76]);
  check(at && Math.abs(at.x - 198.7) < 1 && at.bottom > at.top, `an insertion snaps to the gap between two letters (x ${at?.x.toFixed(1)})`);
  check(engine.markedText(c.id, 0, [[[72, 68, 160, 68, 72, 86, 160, 86]]])[0].startsWith("The tenant"), "the words under a highlight of the app");
  const objs = [
    { type: "delannot", i: note.i },
    { type: "highlight", style: "squiggly", quads: [[72, 70, 200, 70, 72, 84, 200, 84]], color: [0.8, 0.1, 0.1], text: "wavy" },
    { type: "highlight", style: "replace", quads: [[72, 86, 150, 86, 72, 100, 150, 100]], color: [0.1, 0.3, 0.9], text: "new words" },
    { type: "caret", x: 300, top: 70, bottom: 84, text: "insert me" },
    { type: "freetext", x: 100, y: 300, w: 200, h: 60, text: "A text box with ș ğ ł", size: 12, color: [0.8, 0.1, 0.1], fill: [1, 1, 0.8], border: 1 },
    { type: "freetext", x: 350, y: 400, w: 160, h: 40, text: "A callout", size: 11, color: [0.8, 0.1, 0.1], fill: null, border: 1, callout: [[250, 500], [336, 420], [350, 420]] },
    { type: "cloud", x: 100, y: 600, w: 200, h: 100, stroke: [0.8, 0.1, 0.1], fill: null, lineWidth: 2 },
  ];
  const built = await engine.build({ pages: [{ src: c.id, index: 0, key: "c0" }, { src: c.id, index: 1, key: "c1" }], objects: { c0: objs } });
  save("comments.pdf", built.bytes);
  const out = new mupdf.PDFDocument(built.bytes);
  const got = out.loadPage(0).getAnnotations().map((a) => a.getType());
  check(JSON.stringify(got) === JSON.stringify(["Highlight", "Squiggly", "StrikeOut", "Caret", "Caret", "FreeText", "FreeText"]), `the note and its reply are gone, the new comments are real annotations: ${got.join(", ")}`);
  const strike = out.loadPage(0).getAnnotations().find((a) => a.getType() === "StrikeOut").getObject();
  const caretFor = out.loadPage(0).getAnnotations().find((a) => a.getContents() === "new words");
  check(strike.get("RT").toString() === "/Group" && strike.get("IT").toString() === "/StrikeOutTextEdit" && strike.get("IRT").asIndirect() === caretFor.getObject().asIndirect(), "Replace text is a caret with the new words and the strike-out grouped under it");
  const callout = out.loadPage(0).getAnnotations().filter((a) => a.getType() === "FreeText")[1];
  check(callout.getIntent() === "FreeTextCallout" && callout.getCalloutLine()?.length === 3, "a callout keeps its line");
  check(engine.text(engine.open(built.bytes, "x.pdf").id, [0]).includes("tenant"), "the page text is untouched");
  // reorder: comments (pop-ups, replies) and links come along; a link to a page that is left out goes
  const r = await engine.build({ pages: [{ src: c.id, index: 1, key: "r1" }, { src: c.id, index: 0, key: "r0" }], objects: { r0: [{ type: "delannot", i: hl.i }] } });
  const rl = engine.annots(engine.open(r.bytes, "r.pdf").id);
  check(rl.length === 3 && rl[0].type === "FreeText" && rl.filter((a) => a.page === 1).length === 2 && rl.find((a) => a.irt != null), `reordered pages keep their comments and replies, minus the deleted one: ${rl.map((a) => a.page + ":" + a.type).join(", ")}`);
  const rp = new mupdf.PDFDocument(r.bytes);
  check(rp.findPage(1).get("Annots").length === 4 && rp.countObjects() < 40, `no copy of the old page comes along (${rp.countObjects()} objects)`);
  const nav = engine.open(read("nav.pdf"), "nav.pdf");
  const rev = engine.open((await engine.build({ pages: [3, 2, 1, 0].map((i) => ({ src: nav.id, index: i, key: "n" + i })) })).bytes, "rev.pdf");
  const ln = engine.links(rev.id, 3);
  check(ln.length === 2 && ln.find((l) => !l.uri)?.page === 1 && ln.find((l) => l.uri === "https://example.com/"), `links survive a new page order and point to the page's new place: ${JSON.stringify(ln.map((l) => l.uri || l.page))}`);
  const cut = engine.open((await engine.build({ pages: [{ src: nav.id, index: 0, key: "x0" }, { src: nav.id, index: 1, key: "x1" }] })).bytes, "cut.pdf");
  check(engine.links(cut.id, 0).length === 1, "a link to a page that was left out is dropped");
  // the summary
  const sum = await engine.commentSummary({ title: "Comments on commented.pdf", sub: "4 comments", footer: "{n}/{total}", groups: [
    { heading: "Page 1", items: [{ kind: "Highlight", who: "Reviewer", color: [1, 0.85, 0.1], quote: "fifth day", text: "Is the fifth day right?" }, { kind: "Comment", who: "Reviewer", text: "Long. ".repeat(900) }] },
  ] });
  save("summary.pdf", sum);
  const sd = engine.open(sum, "summary.pdf");
  const st = engine.text(sd.id);
  check(engine.info(sd.id).pages.length >= 2 && st.includes("“fifth day”") && st.includes("Is the fifth day right?") && st.includes("1/") , `the summary lists the comments over ${engine.info(sd.id).pages.length} pages, numbered`);
}


// Header and footer in six places, Bates numbers and page labels (1.19)
{
  const nav = engine.open(read("nav.pdf"), "nav.pdf");
  const texts = [0, 1, 2, 3].map((i) => (i === 0 ? null : { "top-left": "Contract", "bottom-right": `ACME00000${i}`, "bottom-center": `Page ${i} of 3` }));
  const b = await engine.build({ pages: [0, 1, 2, 3].map((i) => ({ src: nav.id, index: i, key: "h" + i })), pageNumbers: { size: 9, margin: 24, texts }, pageLabels: [{ from: 1, style: "r", prefix: "", start: 1 }, { from: 2, style: "D", prefix: "A-", start: 1 }] });
  save("headerfooter.pdf", b.bytes);
  const o = engine.open(b.bytes, "hf.pdf");
  const t0 = engine.text(o.id, [0]), t2 = engine.text(o.id, [2]);
  check(!t0.includes("ACME") && t2.includes("ACME000002") && t2.includes("Page 2 of 3") && t2.includes("Contract"), "header and footer words land on the pages they belong to");
  const l2 = engine.lines(o.id, 2);
  const bates = l2.find((l) => l.text.includes("ACME")), head = l2.find((l) => l.text.includes("Contract"));
  check(bates.bbox[2] > 595 - 30 && bates.bbox[3] > 842 - 30 && head.bbox[0] < 30 && head.bbox[1] < 30, "bottom right and top left are where they say");
  check(JSON.stringify(engine.pageLabels(o.id)) === JSON.stringify(["i", "A-1", "A-2", "A-3"]), `page labels: ${engine.pageLabels(o.id).join(", ")}`);
  check(engine.pageLabels(nav.id).length === 0, "a file without labels has none");
  // older callers: format and position
  const old = await engine.build({ pages: [{ src: nav.id, index: 0, key: "o0" }, { src: nav.id, index: 1, key: "o1" }], pageNumbers: { format: "{n} / {total}", position: "top-right", from: 1, start: 1 } });
  check(engine.text(engine.open(old.bytes, "old.pdf").id, [1]).includes("2 / 2"), "format and position still work");
}


// New form fields (1.19): a file without a form gets one; a file with a form keeps its own fields and names stay unique
{
  const objs = [
    { type: "field", kind: "text", name: "fullname", x: 72, y: 500, w: 200, h: 22, required: true, tip: "Your full name" },
    { type: "field", kind: "check", name: "Agree", x: 72, y: 600, w: 14, h: 14 },
    { type: "field", kind: "radio", group: "Size", choice: "Small", x: 72, y: 630, w: 14, h: 14 },
    { type: "field", kind: "radio", group: "Size", choice: "Large", x: 130, y: 630, w: 14, h: 14, value: true },
    { type: "field", kind: "choice", name: "Country", options: ["Belgium", "Türkiye"], x: 72, y: 660, w: 160, h: 22 },
    { type: "field", kind: "date", name: "When", dateFmt: "yyyy-mm-dd", x: 250, y: 660, w: 110, h: 22 },
    { type: "field", kind: "sign", name: "Signature", x: 72, y: 700, w: 200, h: 50 },
  ];
  const plain = engine.open(read("nav.pdf"), "nav.pdf");
  const a = await engine.build({ pages: [{ src: plain.id, index: 0, key: "n0" }], objects: { n0: objs } });
  save("fields.pdf", a.bytes);
  const fa = engine.open(a.bytes, "fields.pdf");
  const wa = engine.widgets(fa.id, 0);
  check(wa.map((w) => w.type).join(",") === "text,checkbox,radiobutton,radiobutton,combobox,text,signature", `a file without a form gets every kind of field: ${wa.map((w) => w.type).join(",")}`);
  check(wa.filter((w) => w.name === "Size").length === 2 && wa.find((w) => w.name === "Size" && w.checked), "two radio buttons in one group, the second chosen");
  check(engine.info(fa.id).hasForm, "the file now counts as a form");
  const form = engine.open(read("form.pdf"), "form.pdf");
  const b = await engine.build({ pages: [{ src: form.id, index: 0, key: "f0" }], objects: { f0: objs.slice(0, 1) } });
  const wb = engine.widgets(engine.open(b.bytes, "f.pdf").id, 0);
  check(wb.length === 8 && wb.filter((w) => w.name.startsWith("fullname")).map((w) => w.name).join(",") === "fullname,fullname_2", `a file with a form keeps its fields; a name already taken gets _2 (${wb.map((w) => w.name).join(",")})`);
  const mu = new mupdf.PDFDocument(a.bytes);
  const w0 = mu.loadPage(0).getWidgets()[0];
  check(w0.getObject().get("TU").asString() === "Your full name" && (w0.getFieldFlags() & 2) === 2, "the description and Required are kept");
  check(mu.loadPage(0).getWidgets()[5].getObject().get("AA").get("F").get("JS").asString().includes('AFDate_FormatEx("yyyy-mm-dd")'), "the date field checks its format");
}


// 22. comments in and out (XFDF, FDF), review status, merging a reviewer's copy, form data, finding fields
{
  const { commentsToXfdf, commentsToFdf, fieldsToXfdf, fieldsToFdf, rowsToCsv, parseCsv } = await import("../src/xfdf.js");
  const flat = engine.open(read("flatform.pdf"), "flatform.pdf");
  const objs = [
    { type: "highlight", id: "h1", quads: [[72, 90, 130, 90, 72, 104, 130, 104]], color: [1, 0.85, 0.1], style: "highlight", text: "Spelled right?", author: "Mihai", created: Date.UTC(2026, 11, 3, 10),
      status: { state: "Accepted", author: "Mihai", text: "Accepted set by Mihai", created: Date.UTC(2026, 11, 3, 11), id: "st1" } },
    { type: "note", id: "n1", x: 450, y: 100, text: "A note", author: "Mihai" },
  ];
  const col = await engine.build({ pages: [{ src: flat.id, index: 0, key: "k0" }], objects: { k0: objs }, collect: "comments" });
  const hl = col.comments.find((r) => r.type === "Highlight"), st = col.comments.find((r) => r.state);
  check(col.comments.length === 3 && hl?.name === "anchor-h1" && hl.title === "Mihai" && hl.quads.length === 8, `comments as records: ${col.comments.map((r) => r.type + (r.state ? ":" + r.state : "")).join(", ")}`);
  check(st && st.irt === "anchor-h1" && st.stateModel === "Review" && (st.flags & 2) === 2, "a review status is a hidden reply that points at its comment by name");
  const xf = commentsToXfdf(col.comments, { href: "flatform.pdf", ids: col.ids });
  check(xf.includes('<highlight page="0"') && xf.includes('state="Accepted"') && xf.includes('inreplyto="anchor-h1"') && xf.includes("<contents>Spelled right?</contents>"), "XFDF has the highlight, its words and its status");
  const fdf = commentsToFdf(col.comments, { href: "flatform.pdf" });
  check(new TextDecoder("latin1").decode(fdf.subarray(0, 9)) === "%FDF-1.2\n", "FDF starts with its own header");
  const copy = engine.open(read("flatform.pdf"), "copy.pdf");
  const imp = engine.importFdf(fdf, [[copy.id, 0]]);
  check(imp.added[0]?.nums.length === 3 && engine.importFdf(fdf, [[copy.id, 0]]).added.length === 0, "an FDF file goes in once; the second time everything is already there");
  check(engine.annots(copy.id).some((a) => a.state === "Accepted" && a.irt != null), "the status comes along");
  engine.removeAnnots(copy.id, 0, imp.added[0].nums);
  check(engine.annots(copy.id).length === 0, "undo takes the imported comments away");
  const acro = engine.importFdf(read("comments.fdf"), [[copy.id, 0]]);
  check(acro.added[0]?.nums.length === 2 && engine.annots(copy.id).find((a) => a.type === "Text")?.irt != null, "an FDF file as Acrobat writes it (no cross-reference table): a square and its reply");
  check(engine.addAnnots(copy.id, 0, col.comments).length === 3 && engine.addAnnots(copy.id, 0, col.comments).length === 0, "XFDF records go on the page once");
  const saved = new mupdf.PDFDocument((await engine.build({ pages: [{ src: copy.id, index: 0, key: "x" }], objects: {} })).bytes);
  const hl2 = saved.loadPage(0).getAnnotations().find((a) => a.getType() === "Highlight");
  check(hl2 && hl2.getContents() === "Spelled right?" && hl2.getObject().get("AP").isDictionary(), "an imported highlight is saved with its look");
  const rev = engine.open((await engine.build({ pages: [{ src: flat.id, index: 0, key: "k0" }], objects: { k0: objs } })).bytes, "reviewer.pdf");
  const mine = engine.open(read("flatform.pdf"), "mine.pdf");
  check(engine.mergeComments(rev.id, [[mine.id, 0]]).added[0]?.nums.length === 3 && engine.mergeComments(rev.id, [[mine.id, 0]]).added.length === 0, "a reviewer's copy merges once");
  // form data
  const form = engine.open(read("form.pdf"), "form.pdf");
  const fv = engine.fieldValues(form.id).fields;
  const second = fv.find((f) => f.name === "gender").states[1];
  const filled = engine.fillFields(form.id, { fullname: "Alex Morgan", agree: "Yes", gender: second, nosuch: "x" });
  const fv2 = engine.fieldValues(form.id).fields;
  check(fv2.find((f) => f.name === "fullname").value === "Alex Morgan" && fv2.find((f) => f.name === "agree").value !== "Off" && fv2.find((f) => f.name === "gender").value === second, "form data fills text, a check box and a radio group");
  check(filled.found.join(",") === "fullname,agree,gender", "names that are not in the form are reported");
  engine.setWidgets(form.id, filled.before);
  const fv3 = engine.fieldValues(form.id).fields;
  check(fv3.find((f) => f.name === "fullname").value === "" && fv3.find((f) => f.name === "agree").value === "Off" && fv3.find((f) => f.name === "gender").value === "Off", "undo empties them again, the radio group too");
  const ff = fieldsToFdf(fv2, { href: "form.pdf" });
  const back = engine.importFdf(ff, [[form.id, 0]], false).fields;
  check(back.find((f) => f.name === "fullname")?.value === "Alex Morgan" && back.find((f) => f.name === "agree")?.value === "Yes", "form data written as FDF reads back");
  check(fieldsToXfdf(fv2).includes('<field name="fullname"><value>Alex Morgan</value></field>'), "form data as XFDF");
  const rows = parseCsv(rowsToCsv(["fullname", "city"], [["Alex Morgan", 'Main "1", Town']]));
  check(rows[1][1] === 'Main "1", Town' && parseCsv("a;b\n1;2\n")[1][1] === "2", "CSV round trip, also with semicolons");
  const nf = await engine.build({ pages: [{ src: flat.id, index: 0, key: "k0" }], objects: { k0: [{ type: "field", kind: "text", name: "Full name", x: 135, y: 86, w: 265, h: 18, value: "Sam" }] }, collect: "fields" });
  check(nf.fields.length === 1 && nf.fields[0].value === "Sam", "a new field's value is read before the file is saved");
  // finding fields
  const found = engine.detectFields(flat.id, 0);
  const want = "text:Full name,date:Date of birth,text:E-mail,text:City,text:Postcode,check:I agree to the terms,check:Send me the newsletter,text:Comments,text:Company,text:VAT number,text:Phone,sign:Signature,date:Date";
  check(found.fields.map((f) => f.kind + ":" + f.label).join(",") === want, `a flat form: every answer line, box, cell and check box, named after its label (${found.fields.length})`);
  check(!found.fields.some((f) => /Section/.test(f.label)), "a rule under a heading is not an answer line");
  const scan = engine.open(read("flatform-scan.pdf"), "scan.pdf");
  const fs = engine.detectFields(scan.id, 0);
  check(fs.scan && fs.fields.length === 13 && fs.fields.filter((f) => f.kind === "check").length === 2, `the same form as a scan: ${fs.fields.length} fields from its pixels, 2 check boxes`);
  const words = engine.words(flat.id, 0)[0].words.map((x) => ({ text: x.t, x0: x.x0, y0: x.y0, x1: x.x1, y1: x.y1 }));
  await engine.addTextLayer(scan.id, 0, words, 595.28, 841.89);
  const fo = engine.detectFields(scan.id, 0);
  check(fo.fields.map((f) => f.kind + ":" + f.label).join(",") === want, "a scan with a text layer (OCR) gets the labels too");
}

// 23. ways to look at a document: page transitions saved in the file and read back, the word count
{
  const doc = engine.open(read("sample.pdf"), "sample.pdf");
  const pages = [0, 1, 2].map((i) => ({ src: doc.id, index: i, key: "t" + i }));
  const out = await engine.build({ pages, objects: {}, transitions: [{ s: "Fade", d: 1, dur: 3 }, { s: "Wipe", d: 0.5, di: 180 }, null] });
  const back = engine.open(out.bytes, "t.pdf");
  const tr = engine.transitions(back.id);
  check(tr[0].s === "Fade" && tr[0].d === 1 && tr[0].dur === 3, "a fade that turns the page after 3 seconds is saved in the file");
  check(tr[1].s === "Wipe" && tr[1].d === 0.5 && tr[1].di === 180 && tr[1].dur == null, "a wipe from right to left, at half a second");
  check(tr[2]?.s === "R", "a page left alone keeps the file's own transition (in sample.pdf: Replace, the plain one)");
  const pages2 = [0, 1].map((i) => ({ src: back.id, index: i, key: "u" + i }));
  const out2 = await engine.build({ pages: pages2, objects: {}, transitions: [{ s: "none", dur: 2 }, { s: "none" }] });
  const tr2 = engine.transitions(engine.open(out2.bytes, "u.pdf").id);
  check(tr2[0].s == null && tr2[0].dur === 2 && tr2[1] === null, "None takes the effect away and keeps a page's own time");
  const st = engine.textStats(doc.id, [0]);
  check(st.words > 100 && st.withSpaces > st.chars && st.pages === 1, `the word count of a page (${st.words} words, ${st.chars} characters without spaces)`);
  const all = engine.textStats(doc.id);
  check(all.pages === 3 && all.words >= st.words, "and of the whole document");
}

// 24. the whole document: a background under the page, attachments in and out, the pictures as files
{
  const doc = engine.open(read("sample.pdf"), "sample.pdf");
  const pages = [0, 1, 2].map((i) => ({ src: doc.id, index: i, key: "b" + i }));
  const out = await engine.build({ pages, objects: {}, background: { color: [1, 0.9, 0.5], opacity: 1, pages: [1] },
    attachments: { keep: [], add: [{ name: "figures.csv", mime: "text/csv", bytes: new TextEncoder().encode("a,b\n1,2\n") }] } });
  const back = engine.open(out.bytes, "b.pdf");
  const px = (i) => { const r = engine.render(back.id, i, 0.25); return [r.pixels[4 * (r.width * 2 + 2)], r.pixels[4 * (r.width * 2 + 2) + 2]]; };
  check(px(1)[0] > 240 && px(1)[1] < 150 && px(0)[1] > 240, "a background colour on page 2 only, under the page's own content");
  check(back.attachments === 1 && engine.attachments(back.id)[0].name === "figures.csv" && new TextDecoder().decode(engine.attachmentData(back.id, "figures.csv")).startsWith("a,b"), "an attached file is saved inside the PDF and read back");
  const merged = await engine.build({ pages: [{ src: back.id, index: 0, key: "m0" }, { src: doc.id, index: 0, key: "m1" }], objects: {}, attachments: { keep: [{ src: back.id, name: "figures.csv" }], add: [] } });
  check(engine.open(merged.bytes, "m.pdf").attachments === 1, "kept attachments survive a merge with another file");
  const none = await engine.build({ pages: [{ src: back.id, index: 0, key: "n0" }], objects: {}, attachments: { keep: [], add: [] } });
  check(engine.open(none.bytes, "n.pdf").attachments === 0, "and are gone when taken out");
  const photo = engine.open(read("photo.pdf"), "photo.pdf");
  const imgs = engine.extractImages(photo.id);
  check(imgs.length === 1 && imgs[0].name.endsWith(".jpg") && imgs[0].bytes[0] === 0xff && imgs[0].bytes[1] === 0xd8, "a JPEG photo comes out as its own JPEG bytes");
  check(engine.extractImages(doc.id).length === 1 && engine.extractImages(engine.open(read("nav.pdf"), "nav.pdf").id).length === 0, "each picture once, and none in a text-only PDF");
}

// 25. bookmarks written and kept, headings, web addresses, links, page size, polygons
{
  const nav = engine.open(read("nav.pdf"), "nav.pdf");
  const smp = engine.open(read("sample.pdf"), "sample.pdf");
  // the files' own bookmarks follow their pages through a merge and a new order; a page left out takes its own along
  const mixed = await engine.build({ pages: [{ src: smp.id, index: 0 }, { src: nav.id, index: 3 }, { src: nav.id, index: 2 }, { src: nav.id, index: 0 }], objects: {} });
  const ol = engine.outline(engine.open(mixed.bytes, "mx.pdf").id);
  const flat = []; const walk = (l, d) => l.forEach((o) => { flat.push(`${d}:${o.title}@${o.page}`); walk(o.children, d + 1); }); walk(ol, 0);
  check(flat.join(" ") === "0:Introduction@3 0:Chapter 2@2 1:Section 2.1@1", `bookmarks follow their pages: ${flat.join(" ")}`);
  // bookmarks made here replace the file's own, nested, with a spot on the page
  const own = await engine.build({ pages: [0, 1, 2, 3].map((i) => ({ src: nav.id, index: i, key: "n" + i })), objects: {},
    outline: [{ title: "Start", page: 0, open: true, children: [{ title: "Spot", page: 2, y: 300 }] }, { title: "End", page: 3 }] });
  const ol2 = engine.outline(engine.open(own.bytes, "own.pdf").id);
  check(ol2.length === 2 && ol2[0].title === "Start" && ol2[0].open && ol2[0].children[0].page === 2 && Math.abs(ol2[0].children[0].y - 300) < 0.5 && ol2[1].page === 3, "bookmarks made here are written nested, with their spot on the page");
  const empty = await engine.build({ pages: [0, 1, 2, 3].map((i) => ({ src: nav.id, index: i })), objects: {}, outline: [] });
  check(engine.outline(engine.open(empty.bytes, "e.pdf").id).length === 0, "an empty list takes the file's bookmarks away");
  // headings
  const hs = engine.headings(smp.id);
  check(hs.length === 3 && hs.every((x, i) => x.page === i && x.level === 1 && /^Sample contract - page/.test(x.title)), `one heading per page in sample.pdf: ${hs.map((x) => x.title).join(", ")}`);
  check(engine.headings(nav.id).map((x) => x.title).join("|") === "Introduction|Chapter 1|Chapter 2|Section 2.1", "Chapter 1 and Chapter 2 both count (numbers make them different)");
  // web and e-mail addresses that are no link yet; links drawn here
  const made = await engine.build({ pages: [{ src: engine.blank(595, 842).id, index: 0, key: "w" }], objects: { w: [
    { type: "text", font: "sans", size: 12, color: [0, 0, 0], lines: ["See https://example.org/a, or www.example.net.", "Mail info@example.com (any day)."], x: 72, y: 100 },
    { type: "link", x: 72, y: 200, w: 120, h: 20, uri: "https://anchor.fairdocks.com/" }, { type: "link", x: 72, y: 240, w: 120, h: 20, to: "w", toY: 50 },
    { type: "polygon", points: [100, 300, 300, 300, 200, 450], stroke: [0, 0, 0], fill: [1, 0, 0], lineWidth: 1 }] } });
  const w = engine.open(made.bytes, "w.pdf");
  const found = engine.webLinks(w.id)[0].links.map((l) => l.uri).sort();
  check(found.join(" ") === "https://example.org/a https://www.example.net mailto:info@example.com", `addresses in the text, without the full stop or bracket after them: ${found.join(" ")}`);
  const ln = engine.links(w.id, 0);
  check(ln.some((l) => l.uri === "https://anchor.fairdocks.com/") && ln.some((l) => !l.uri && l.page === 0), "drawn links to a web address and to a page");
  const r = engine.render(w.id, 0, 1);
  const at = (x, y) => r.pixels.slice(4 * (Math.round(y) * r.width + Math.round(x)), 4 * (Math.round(y) * r.width + Math.round(x)) + 3);
  check(at(200, 380)[0] > 200 && at(200, 380)[1] < 60 && at(120, 440)[1] > 200, "a filled polygon is drawn into the page");
  // page size: the copy has the new size, the content scaled and centred, comments moved along
  const cm = engine.open(read("commented.pdf"), "commented.pdf");
  const before = engine.annots(cm.id, 0).find((a) => a.type === "Highlight");
  const rs = engine.resizePages(cm.id, [0], { w: 420, h: 595, orient: "auto", mode: "fit" });
  const c = rs.changes[0];
  const after = engine.annots(rs.id, 0).find((a) => a.type === "Highlight");
  check(Math.round(rs.pages[0].w) === 420 && Math.round(rs.pages[0].h) === 595 && c.s < 1, `the page is A5 now (scale ${c.s.toFixed(3)})`);
  check(Math.abs(after.rect[0] - (before.rect[0] * c.s + c.ox)) < 0.5 && Math.abs(after.rect[1] - (before.rect[1] * c.s + c.oy)) < 0.5 && after.marked === before.marked, "a highlight moves with its words");
  const center = engine.resizePages(smp.id, [1], { w: 595.28, h: 1000, orient: "portrait", mode: "center" });
  check(center.changes[0].s === 1 && Math.round(center.pages[1].h) === 1000 && Math.round(center.pages[0].h) === 842, "keeping the size centres the content on the new paper; other pages stay as they were");
}

// 30. Edit text keeps the document's own font: fonts.pdf (made with LibreOffice) embeds subsets of Carlito,
// DejaVu Serif and Liberation Mono as simple TrueType fonts whose built-in character tables are unusable,
// so the glyphs come from how the page draws its own text.
{
  const fd = engine.open(read("fonts.pdf"), "fonts.pdf");
  const ls = engine.lines(fd.id, 0);
  const inv = ls.find((l) => l.text.startsWith("Invoice 2024"));
  check(inv && inv.font.own && inv.font.fid >= 0 && /Carlito/.test(inv.font.name), `the invoice line's font can be written again (${inv?.font.name}, own ${inv?.font.own})`);
  const m = matchFont({ ...inv.font, text: inv.text, width: inv.gw, size: inv.size });
  check(m.family === "carlito" && m.how === "name", `Calibri's twin Carlito is the open font for it (${m.family}, ${m.how})`);
  const thanks = ls.find((l) => l.text.startsWith("Thank you"));
  const mt = matchFont({ ...thanks.font, text: thanks.text, width: thanks.gw, size: thanks.size });
  check(CLASS_SERIF.has(mt.family) && mt.how === "width", `an unknown serif font gets the serif twin with the closest letter widths (${mt.family})`);
  const ref = ls.find((l) => l.text.startsWith("Ref."));
  check(matchFont({ ...ref.font, text: ref.text, width: ref.gw, size: ref.size }).family === "mono", "Liberation Mono stays mono");
  // a picture of new words in the document's font, and a clear answer when it lacks letters
  const pic = engine.ownText(fd.id, inv.font.fid, inv.font.name, "Invoice 2025 for Sample Company, total 1 534.50", inv.size, [0, 0, 0], 2);
  check(pic && pic.png && pic.png.length > 500 && pic.width > 100, `the new words drawn in the document's font (${pic?.width?.toFixed(0)} pt wide)`);
  const lack = engine.ownText(fd.id, inv.font.fid, inv.font.name, "Invoice 2025 Quarter", inv.size, [0, 0, 0], 2);
  check(lack && lack.missing && lack.missing.includes("Q") && !lack.png, `letters the font lacks are named (${lack?.missing})`);
  check(engine.ownText(fd.id, inv.font.fid, "Other-Font", "Invoice", inv.size, [0, 0, 0], 2) === null, "a font that is not the one asked for is never used");
  // saving: the document's font when it has every letter, the twin when it does not; the words stay text
  const edit = (txt, extra = {}) => [
    { type: "redact", mode: "text", x: inv.bbox[0], y: inv.bbox[1] + 2, w: inv.bbox[2] - inv.bbox[0], h: inv.bbox[3] - inv.bbox[1] - 4 },
    { type: "text", font: "carlito", size: inv.size, color: [0, 0, 0], lines: [txt], angle: 0, x: inv.origin[0], y: inv.origin[1], own: { src: fd.id, fid: inv.font.fid, name: inv.font.name }, ...extra },
  ];
  const fontsOf = (bytes) => {
    const d = new mupdf.PDFDocument(bytes);
    const names = [];
    const walk = (res, depth) => {
      if (!res || res.isNull() || depth > 3) return;
      const f = res.get("Font");
      if (f.isDictionary()) f.forEach((v) => names.push(`${v.get("Subtype").asName()}:${v.get("BaseFont").asName()}`));
      const x = res.get("XObject");
      if (x.isDictionary()) x.forEach((v) => walk(v.get("Resources"), depth + 1));
    };
    walk(d.loadPage(0).getObject().get("Resources"), 0);
    const words = d.loadPage(0).toStructuredText().asText();
    return { names, words };
  };
  const own = await engine.build({ pages: [{ src: fd.id, index: 0, key: "f" }], objects: { f: edit("Invoice 2025 for Sample Company, total 1 534.50") } });
  const o1 = fontsOf(own.bytes);
  check(o1.words.includes("Invoice 2025 for Sample Company, total 1 534.50") && !o1.words.includes("2024"), "the saved line reads as the new words (copy and search work)");
  check(o1.names.some((n) => /^Type0:.*Carlito-Regular$/.test(n)) && !o1.names.some((n) => /:[A-Z]*\+?carlito$/.test(n)), `the new words use the document's Carlito again (${o1.names.join(", ")})`);
  const twin = await engine.build({ pages: [{ src: fd.id, index: 0, key: "f" }], objects: { f: edit("Quarterly invoice") } });
  const o2 = fontsOf(twin.bytes);
  check(o2.words.includes("Quarterly invoice") && o2.names.some((n) => /:([A-Z]{6}\+)?carlito$/.test(n)) && !o2.names.some((n) => /^Type0:.*Carlito-Regular$/.test(n)), `missing letters: the line uses the bundled Carlito instead (${o2.names.join(", ")})`);
  // italic for a family without an italic cut: the letters lean, as on screen
  const slant = await engine.build({ pages: [{ src: fd.id, index: 0, key: "f" }], objects: { f: [{ type: "text", font: "selawik", size: 12, color: [0, 0, 0], lines: ["Leaning"], angle: 0, x: 72, y: 300, slant: true }] } });
  const sd = new mupdf.PDFDocument(slant.bytes);
  let streams = "";
  sd.loadPage(0).getObject().get("Resources").get("XObject").forEach((v) => { streams += v.readStream().asString(); });
  check(/ 1 0 0\.25 -1 72 300 Tm/.test(streams), "slanted italic: the text matrix leans the letters");
  check(sd.loadPage(0).toStructuredText().asText().includes("Leaning"), "the slanted words are still text");
  engine.close(fd.id);
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
