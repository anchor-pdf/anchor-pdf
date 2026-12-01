// SPDX-License-Identifier: AGPL-3.0-or-later
// PDF to Excel: rebuilds rows and columns from where the words sit on the page, turns amounts and
// dates into real numbers and dates, and writes a small .xlsx file. Runs in the PDF worker.
// Works on tables made of text (bank statements, invoices, price lists). Scans need OCR first.
import { zipSync, strToU8 } from "../vendor/fflate/fflate.js";

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

/* ---------- rows and cells on one page ---------- */

// words: [{ t, x0, y0, x1, y1, size, bold }] -> rows: [{ y, cells: [{ t, x0, x1, bold }] }]
function rowsOf(words) {
  const ws = words.filter((w) => w.t.trim()).map((w) => ({ ...w, yc: (w.y0 + w.y1) / 2, ht: Math.max(1, w.y1 - w.y0) }));
  ws.sort((a, b) => a.yc - b.yc || a.x0 - b.x0);
  const rows = [];
  for (const w of ws) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(w.yc - row.yc) < 0.5 * Math.min(w.ht, row.ht)) {
      row.words.push(w);
      row.yc = (row.yc * (row.words.length - 1) + w.yc) / row.words.length;
    } else {
      rows.push({ yc: w.yc, ht: w.ht, words: [w] });
    }
  }
  return rows.map((r) => {
    r.words.sort((a, b) => a.x0 - b.x0);
    const size = median(r.words.map((w) => w.size || w.ht));
    const cells = [];
    for (const w of r.words) {
      const c = cells[cells.length - 1];
      // a gap of about one letter height or more starts a new cell
      if (c && w.x0 - c.x1 < 0.8 * size) { c.t += " " + w.t; c.x1 = Math.max(c.x1, w.x1); c.bold = c.bold && w.bold; }
      else cells.push({ t: w.t, x0: w.x0, x1: w.x1, bold: Boolean(w.bold) });
    }
    return { y: r.yc, cells };
  });
}

/* ---------- columns shared by the rows ---------- */

// Column bands from where text sits in rows that have two or more cells: x ranges covered by
// enough rows are columns, the empty strips between them are the borders.
function columnBands(rows, width) {
  const multi = rows.filter((r) => r.cells.length >= 2);
  if (multi.length < 2) return null;
  const W = Math.ceil(width) + 2;
  const cover = new Uint16Array(W);
  for (const r of multi) for (const c of r.cells) {
    for (let x = Math.max(0, Math.floor(c.x0)); x <= Math.min(W - 1, Math.ceil(c.x1)); x++) cover[x]++;
  }
  const min = Math.max(1, Math.floor(multi.length * 0.12));
  const bands = [];
  let start = -1, gap = 0;
  for (let x = 0; x < W; x++) {
    if (cover[x] >= min) {
      if (start < 0) start = x;
      gap = 0;
    } else if (start >= 0) {
      gap++;
      if (gap >= 4) { bands.push([start, x - gap + 1]); start = -1; gap = 0; }
    }
  }
  if (start >= 0) bands.push([start, W - 1 - gap]);
  return bands.length >= 2 ? bands : null;
}

function bandOf(bands, c) {
  let best = 0, bestOverlap = -Infinity;
  bands.forEach(([a, b], i) => {
    const overlap = Math.min(b, c.x1) - Math.max(a, c.x0);
    if (overlap > bestOverlap) { bestOverlap = overlap; best = i; }
  });
  if (bestOverlap > 0) return best;
  // no overlap: the band whose left edge is nearest on its left
  let k = 0;
  bands.forEach(([a], i) => { if (a <= c.x0) k = i; });
  return k;
}

function toGrid(rows, bands) {
  if (!bands) return rows.map((r) => r.cells.map((c) => ({ t: c.t, bold: c.bold })));
  // a lone piece of text in a row (a title, a sentence) goes where it starts, not where most of it lies
  const startBand = (c) => { let k = 0; bands.forEach(([a], i) => { if (a <= c.x0 + 2) k = i; }); return k; };
  return rows.map((r) => {
    const line = [];
    for (const c of r.cells) {
      const k = r.cells.length === 1 ? startBand(c) : bandOf(bands, c);
      line[k] = line[k] ? { t: line[k].t + " " + c.t, bold: line[k].bold && c.bold } : { t: c.t, bold: c.bold };
    }
    return line;
  });
}

/* ---------- numbers and dates ---------- */

// Which character separates decimals in this document: "," (1.234,56) or "." (1,234.56)
function decimalMark(texts) {
  let comma = 0, point = 0;
  for (const t of texts) {
    if (/\d\.\d{3},\d{1,2}(?!\d)/.test(t) || /(?:^|[^\d.,])\d+,\d{2}(?![\d.,])/.test(t)) comma++;
    if (/\d,\d{3}\.\d{1,2}(?!\d)/.test(t) || /(?:^|[^\d.,])\d+\.\d{2}(?![\d.,])/.test(t)) point++;
  }
  return comma >= point ? "," : ".";
}

const CURRENCY = /^(?:EUR|USD|GBP|CHF|TRY|RON|PLN|€|\$|£|₺)\s?|\s?(?:EUR|USD|GBP|CHF|TRY|RON|PLN|€|\$|£|₺)$/i;

export function parseNumber(s, dec) {
  let t = s.trim();
  if (!t || t.length > 30) return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1).trim(); }
  t = t.replace(/[−–]/g, "-");
  t = t.replace(CURRENCY, "").trim();
  if (/^[-+]/.test(t)) { neg = neg || t[0] === "-"; t = t.slice(1).trim(); }
  if (/-$/.test(t)) { neg = true; t = t.slice(0, -1).trim(); }
  t = t.replace(CURRENCY, "").trim();
  if (!/^\d[\d.,\s  ']*$/.test(t)) return null;
  const thou = dec === "," ? "." : ",";
  // groups of three digits only: keeps phone and account numbers as text
  if (/[\s  ']/.test(t)) {
    if (!/^\d{1,3}([\s  ']\d{3})+([.,]\d+)?$/.test(t)) return null;
    t = t.replace(/[\s  ']/g, "");
  }
  if (t.includes(thou)) {
    const re = new RegExp(`^\\d{1,3}(\\${thou}\\d{3})+(\\${dec}\\d+)?$`);
    if (!re.test(t)) return null;
    t = t.split(thou).join("");
  }
  if (dec === ",") t = t.replace(",", ".");
  if (/^0\d/.test(t) && !t.includes(".")) return null; // leading zero: a code, not an amount
  if (t.replace(".", "").length > 15) return null; // longer than Excel keeps exactly
  const v = Number(t);
  return Number.isFinite(v) ? (neg ? -v : v) : null;
}

// d/m/y or m/d/y, decided for the whole document
function dateOrder(texts) {
  let dm = 0, md = 0;
  for (const t of texts) {
    const m = t.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
    if (!m) continue;
    if (Number(m[1]) > 12) dm++;
    if (Number(m[2]) > 12) md++;
  }
  return md > dm ? "md" : "dm";
}

export function parseDate(s, order) {
  const m = s.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (!m) return null;
  let d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  if (order === "md") [d, mo] = [mo, d];
  if (m[3].length === 2) y += y < 50 ? 2000 : 1900;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const t = Date.UTC(y, mo - 1, d);
  if (new Date(t).getUTCDate() !== d) return null;
  return Math.round((t - Date.UTC(1899, 11, 30)) / 86400000); // Excel's day number
}

/* ---------- pages to sheets ---------- */

// pages: [{ index, w, h, words }]. Returns [{ name, rows: [[{ t, v?, date?, bold }]] }]
export function pagesToSheets(pages, { oneSheet = true } = {}) {
  const pageRows = pages.map((p) => ({ p, rows: rowsOf(p.words) }));
  const allTexts = pageRows.flatMap(({ rows }) => rows.flatMap((r) => r.cells.map((c) => c.t)));
  const dec = decimalMark(allTexts);
  const order = dateOrder(allTexts);
  const typed = (cell) => {
    if (!cell) return null;
    const date = parseDate(cell.t, order);
    if (date != null) return { ...cell, v: date, date: true };
    const v = parseNumber(cell.t, dec);
    // written with decimals (3.250,00): keep two decimals in Excel too
    return v != null ? { ...cell, v, money: new RegExp(`\\${dec}\\d{1,4}\\D*$`).test(cell.t.trim()) } : cell;
  };
  const sheets = [];
  if (oneSheet) {
    const rows = pageRows.flatMap(({ rows }) => rows);
    const width = Math.max(...pages.map((p) => p.w), 1);
    const bands = columnBands(rows, width);
    const grid = [];
    for (const { rows: pr } of pageRows) grid.push(...toGrid(pr, bands));
    sheets.push({ name: "Tables", rows: grid.map((r) => r.map(typed)) });
  } else {
    for (const { p, rows } of pageRows) {
      const grid = toGrid(rows, columnBands(rows, p.w));
      sheets.push({ name: `Page ${p.index + 1}`, rows: grid.map((r) => r.map(typed)) });
    }
  }
  return sheets;
}

/* ---------- the .xlsx file ---------- */

const esc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colName(i) {
  let s = "";
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

function sheetXml(rows) {
  const ncol = Math.max(1, ...rows.map((r) => r.length));
  const widths = Array(ncol).fill(8);
  rows.forEach((r) => r.forEach((c, i) => { if (c) widths[i] = Math.min(60, Math.max(widths[i], (c.date ? 10 : String(c.t).length) + 2)); }));
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  const body = rows.map((r, ri) => {
    const cells = r.map((c, ci) => {
      if (!c) return "";
      const ref = colName(ci) + (ri + 1);
      if (c.date) return `<c r="${ref}" s="2"><v>${c.v}</v></c>`;
      if (c.v != null) return `<c r="${ref}" s="${c.money || !Number.isInteger(c.v) ? (c.bold ? 4 : 3) : c.bold ? 1 : 0}"><v>${c.v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${c.bold ? ' s="1"' : ""}><is><t xml:space="preserve">${esc(c.t)}</t></is></c>`;
    }).join("");
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${body}</sheetData></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function safeSheetName(name, used) {
  let n = name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31).trim() || "Sheet";
  let k = 2;
  const base = n;
  while (used.has(n.toLowerCase())) n = `${base.slice(0, 27)} (${k++})`;
  used.add(n.toLowerCase());
  return n;
}

export function buildXlsx(sheets) {
  const used = new Set();
  const named = sheets.map((s) => ({ ...s, name: safeSheetName(s.name, used) }));
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
    "docProps/core.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>Anchor PDF</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</dcterms:created></cp:coreProperties>`,
    "docProps/app.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Anchor PDF</Application></Properties>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${named.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": STYLES,
  };
  named.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(s.rows); });
  const out = {};
  for (const [k, v] of Object.entries(files)) out[k] = strToU8(v);
  return zipSync(out, { level: 6 });
}
