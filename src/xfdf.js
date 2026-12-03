// SPDX-License-Identifier: AGPL-3.0-or-later
// Comments and form data in the files other PDF apps exchange: XFDF (XML) and FDF (PDF syntax), and form
// answers as CSV. Writing works anywhere; reading XFDF needs DOMParser, so it runs on the page.
//
// A comment is a plain record (PDF page space, numbers as in the file):
// { page, type: "Highlight", rect, color, interior, opacity, name, title, subject, date, creation, flags,
//   contents, irt (name of the comment it answers), rt ("R" | "Group"), state, stateModel, icon, quads,
//   ink: [[x, y, …], …], vertices, line, le: [start, end], width, dash, bstyle, q, da, ds, callout,
//   intent, rd, sy, rotation, open }

const ELEMENT = {
  Text: "text", FreeText: "freetext", Line: "line", Square: "square", Circle: "circle", Polygon: "polygon",
  PolyLine: "polyline", Highlight: "highlight", Underline: "underline", Squiggly: "squiggly", StrikeOut: "strikeout",
  Stamp: "stamp", Caret: "caret", Ink: "ink",
};
const TYPE_OF = Object.fromEntries(Object.entries(ELEMENT).map(([k, v]) => [v, k]));
export const COMMENT_TYPES_XFDF = new Set(Object.keys(ELEMENT));

const FLAGS = [[1, "invisible"], [2, "hidden"], [4, "print"], [8, "nozoom"], [16, "norotate"], [32, "noview"], [64, "readonly"], [128, "locked"], [256, "togglenoview"], [512, "lockedcontents"]];
const BSTYLE = { S: "solid", D: "dash", B: "bevelled", I: "inset", U: "underline" };
const BSTYLE_OF = Object.fromEntries(Object.entries(BSTYLE).map(([k, v]) => [v, k]));

const num = (n) => String(Math.round(n * 10000) / 10000);
const nums = (a) => a.map(num).join(",");
const pairs = (a) => { const out = []; for (let i = 0; i + 1 < a.length; i += 2) out.push(num(a[i]) + "," + num(a[i + 1])); return out.join(";"); };
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const hex2 = (x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0").toUpperCase();
const color = (c) => (Array.isArray(c) && c.length >= 3 ? "#" + c.slice(0, 3).map(hex2).join("") : null);
const flagText = (f) => FLAGS.filter(([bit]) => f & bit).map(([, n]) => n).join(",");

function idsAttr(ids) {
  if (!ids || !ids.length) return "";
  return `<ids original="${xml(ids[0])}" modified="${xml(ids[1] || ids[0])}"/>`;
}
const head = `<?xml version="1.0" encoding="UTF-8"?>\n<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">\n`;

/* ---------- comments to XFDF ---------- */

export function commentsToXfdf(recs, { href = "", ids = null } = {}) {
  const out = [head, "<annots>\n"];
  for (const r of recs) {
    const el = ELEMENT[r.type];
    if (!el) continue;
    const at = [["page", String(r.page)]];
    if (r.rect) at.push(["rect", nums(r.rect)]);
    if (color(r.color)) at.push(["color", color(r.color)]);
    if (color(r.interior)) at.push(["interior-color", color(r.interior)]);
    if (r.opacity != null && r.opacity !== 1) at.push(["opacity", num(r.opacity)]);
    if (r.flags != null) at.push(["flags", flagText(r.flags)]);
    if (r.name) at.push(["name", r.name]);
    if (r.title) at.push(["title", r.title]);
    if (r.subject) at.push(["subject", r.subject]);
    if (r.date) at.push(["date", r.date]);
    if (r.creation) at.push(["creationdate", r.creation]);
    if (r.irt) { at.push(["inreplyto", r.irt]); at.push(["replyType", r.rt === "Group" ? "group" : "reply"]); }
    if (r.state) at.push(["state", r.state]);
    if (r.stateModel) at.push(["statemodel", r.stateModel]);
    if (r.icon && (el === "text" || el === "stamp")) at.push(["icon", r.icon]);
    if (r.quads && r.quads.length) at.push(["coords", nums(r.quads)]);
    if (r.width != null) at.push(["width", num(r.width)]);
    if (r.bstyle && BSTYLE[r.bstyle]) at.push(["style", BSTYLE[r.bstyle]]);
    if (r.dash && r.dash.length) at.push(["dashes", nums(r.dash)]);
    if (el === "line" && r.line && r.line.length === 4) { at.push(["start", nums(r.line.slice(0, 2))]); at.push(["end", nums(r.line.slice(2))]); }
    if ((el === "line" || el === "polyline") && r.le) { at.push(["head", r.le[0] || "None"]); at.push(["tail", r.le[1] || "None"]); }
    if (el === "freetext") {
      if (r.q != null) at.push(["justification", String(r.q)]);
      if (r.intent) at.push(["intent", r.intent]);
      if (r.callout && r.callout.length) at.push(["callout", nums(r.callout)]);
      if (r.le && r.le[0] && r.le[0] !== "None") at.push(["head", r.le[0]]);
    }
    if ((el === "freetext" || el === "caret" || el === "square" || el === "circle") && r.rd && r.rd.length === 4) at.push(["fringe", nums(r.rd)]);
    if (el === "caret" && r.sy) at.push(["symbol", r.sy === "P" ? "paragraph" : "none"]);
    if (r.rotation) at.push(["rotation", String(r.rotation)]);
    if (el === "text" && r.open != null) at.push(["open", r.open ? "yes" : "no"]);
    if (r.vertices && r.vertices.length && (el === "polygon" || el === "polyline")) at.push(["vertices", pairs(r.vertices)]);
    const kids = [];
    if (r.contents) kids.push(`<contents>${xml(r.contents)}</contents>`);
    if (el === "ink" && r.ink && r.ink.length) kids.push(`<inklist>${r.ink.map((g) => `<gesture>${pairs(g)}</gesture>`).join("")}</inklist>`);
    if (el === "freetext") {
      if (r.da) kids.push(`<defaultappearance>${xml(r.da)}</defaultappearance>`);
      if (r.ds) kids.push(`<defaultstyle>${xml(r.ds)}</defaultstyle>`);
    }
    const attrs = at.map(([k, v]) => ` ${k}="${xml(v)}"`).join("");
    out.push(kids.length ? `<${el}${attrs}>${kids.join("")}</${el}>\n` : `<${el}${attrs}/>\n`);
  }
  out.push("</annots>\n");
  if (href) out.push(`<f href="${xml(href)}"/>\n`);
  const idx = idsAttr(ids);
  if (idx) out.push(idx + "\n");
  out.push("</xfdf>\n");
  return out.join("");
}

/* ---------- PDF syntax for FDF ---------- */

export function pdfString(s) {
  s = String(s ?? "");
  if (/[^\x20-\x7e\t\r\n]/.test(s)) {
    let hex = "FEFF";
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (cp > 0xffff) {
        const v = cp - 0x10000;
        hex += (0xd800 + (v >> 10)).toString(16).padStart(4, "0") + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, "0");
      } else hex += cp.toString(16).padStart(4, "0");
    }
    return "<" + hex.toUpperCase() + ">";
  }
  return "(" + s.replace(/[\\()]/g, "\\$&").replace(/\r/g, "\\r").replace(/\n/g, "\\n") + ")";
}
export const pdfName = (n) => "/" + String(n).replace(/[^\x21-\x7e]|[#()<>[\]{}/%]/g, (c) => "#" + c.charCodeAt(0).toString(16).padStart(2, "0"));
const pdfNums = (a) => "[" + a.map(num).join(" ") + "]";
const fdfIds = (ids) => (ids && ids.length ? `/ID[<${ids[0]}><${ids[1] || ids[0]}>]` : "");

function fdfFile(rootBody, objects) {
  // objects: bodies of objects 2, 3, … (object 1 is the root)
  const parts = ["%FDF-1.2\n%âãÏÓ\n", `1 0 obj\n<<${rootBody}>>\nendobj\n`];
  objects.forEach((body, i) => parts.push(`${i + 2} 0 obj\n${body}\nendobj\n`));
  parts.push("trailer\n<</Root 1 0 R>>\n%%EOF\n");
  return latin1(parts.join(""));
}
// FDF is bytes: every character here is below 256 (strings outside ASCII are written as hex)
function latin1(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

export function commentsToFdf(recs, { href = "", ids = null } = {}) {
  const list = recs.filter((r) => ELEMENT[r.type]);
  const numOf = new Map(list.map((r, i) => [r.name, i + 2]));
  const bodies = list.map((r) => {
    const d = [`/Type/Annot/Subtype${pdfName(r.type)}/Page ${r.page}`];
    if (r.rect) d.push("/Rect" + pdfNums(r.rect));
    if (r.color) d.push("/C" + pdfNums(r.color));
    if (r.interior) d.push("/IC" + pdfNums(r.interior));
    if (r.opacity != null && r.opacity !== 1) d.push("/CA " + num(r.opacity));
    if (r.flags != null) d.push("/F " + r.flags);
    if (r.name) d.push("/NM" + pdfString(r.name));
    if (r.title) d.push("/T" + pdfString(r.title));
    if (r.subject) d.push("/Subj" + pdfString(r.subject));
    if (r.date) d.push("/M" + pdfString(r.date));
    if (r.creation) d.push("/CreationDate" + pdfString(r.creation));
    if (r.contents) d.push("/Contents" + pdfString(r.contents));
    if (r.irt && numOf.has(r.irt)) { d.push(`/IRT ${numOf.get(r.irt)} 0 R`); if (r.rt === "Group") d.push("/RT/Group"); }
    if (r.state) d.push("/State" + pdfString(r.state));
    if (r.stateModel) d.push("/StateModel" + pdfString(r.stateModel));
    if (r.icon) d.push("/Name" + pdfName(r.icon));
    if (r.quads && r.quads.length) d.push("/QuadPoints" + pdfNums(r.quads));
    if (r.ink && r.ink.length) d.push("/InkList[" + r.ink.map(pdfNums).join("") + "]");
    if (r.vertices && r.vertices.length) d.push("/Vertices" + pdfNums(r.vertices));
    if (r.line && r.line.length === 4) d.push("/L" + pdfNums(r.line));
    if (r.le) d.push(r.type === "FreeText" ? "/LE" + pdfName(r.le[0] || "None") : "/LE[" + r.le.map((x) => pdfName(x || "None")).join("") + "]");
    if (r.width != null || r.bstyle || r.dash) d.push(`/BS<<${r.width != null ? "/W " + num(r.width) : ""}${r.bstyle ? "/S" + pdfName(r.bstyle) : ""}${r.dash && r.dash.length ? "/D" + pdfNums(r.dash) : ""}>>`);
    if (r.q != null) d.push("/Q " + r.q);
    if (r.da) d.push("/DA" + pdfString(r.da));
    if (r.ds) d.push("/DS" + pdfString(r.ds));
    if (r.callout && r.callout.length) d.push("/CL" + pdfNums(r.callout));
    if (r.intent) d.push("/IT" + pdfName(r.intent));
    if (r.rd && r.rd.length === 4) d.push("/RD" + pdfNums(r.rd));
    if (r.sy) d.push("/Sy" + pdfName(r.sy));
    if (r.rotation) d.push("/Rotate " + r.rotation);
    if (r.open != null && r.type === "Text") d.push("/Open " + (r.open ? "true" : "false"));
    return "<<" + d.join("") + ">>";
  });
  const root = `/FDF<</Annots[${list.map((_, i) => `${i + 2} 0 R`).join(" ")}]${href ? "/F" + pdfString(href) : ""}${fdfIds(ids)}>>`;
  return fdfFile(root, bodies);
}

/* ---------- form data ---------- */

// fields: [{ name: "address.street", value: "…" | ["a", "b"] }] -> nested by the dots in the names
function tree(fields) {
  const root = { kids: new Map() };
  for (const f of fields) {
    let node = root;
    for (const part of String(f.name).split(".")) {
      if (!node.kids.has(part)) node.kids.set(part, { kids: new Map() });
      node = node.kids.get(part);
    }
    node.value = f.value;
    node.has = true;
  }
  return root;
}

export function fieldsToXfdf(fields, { href = "", ids = null } = {}) {
  const walk = (node) => [...node.kids].map(([name, n]) => {
    const vals = n.has ? (Array.isArray(n.value) ? n.value : [n.value]).map((v) => `<value>${xml(v ?? "")}</value>`).join("") : "";
    return `<field name="${xml(name)}">${vals}${walk(n)}</field>\n`;
  }).join("");
  return head + "<fields>\n" + walk(tree(fields)) + "</fields>\n" + (href ? `<f href="${xml(href)}"/>\n` : "") + (idsAttr(ids) ? idsAttr(ids) + "\n" : "") + "</xfdf>\n";
}

// Check boxes and radio buttons hold a name (/Yes, /Off); everything else a string.
export function fieldsToFdf(fields, { href = "", ids = null } = {}) {
  const value = (f) => {
    if (Array.isArray(f.value)) return "[" + f.value.map(pdfString).join("") + "]";
    if (f.kind === "checkbox" || f.kind === "radiobutton") return pdfName(f.value || "Off");
    return pdfString(f.value ?? "");
  };
  const kinds = new Map(fields.map((f) => [f.name, f]));
  const walk = (node, path) => [...node.kids].map(([name, n]) => {
    const full = path ? path + "." + name : name;
    const kids = n.kids.size ? "/Kids[" + walk(n, full) + "]" : "";
    return `<</T${pdfString(name)}${n.has ? "/V" + value(kinds.get(full) || { value: n.value }) : ""}${kids}>>`;
  }).join("");
  const root = `/FDF<</Fields[${walk(tree(fields), "")}]${href ? "/F" + pdfString(href) : ""}${fdfIds(ids)}>>`;
  return fdfFile(root, []);
}

const csvCell = (v) => { const s = Array.isArray(v) ? v.join("; ") : String(v ?? ""); return /[",;\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
// One header row with the field names, one row per filled-in form. UTF-8 with a byte order mark, so
// spreadsheet apps read accents right.
export function rowsToCsv(header, rows) {
  return "﻿" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// Reads CSV or tab-separated text: the separator is whichever of , ; and tab the first line uses most.
export function parseCsv(text) {
  text = String(text).replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0] || "";
  const count = (ch) => first.split(ch).length - 1;
  const sep = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

/* ---------- reading XFDF (on the page: needs DOMParser) ---------- */

const numList = (s) => (s ? String(s).split(/[\s,;]+/).filter(Boolean).map(Number).filter(Number.isFinite) : null);
const colorOf = (s) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(s || "").trim());
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};
const flagsOf = (s) => (s == null ? null : String(s).split(/[\s,]+/).reduce((f, n) => f | (FLAGS.find(([, x]) => x === n.toLowerCase())?.[0] || 0), 0));

// { annots: [records], fields: [{ name, value }], href }
export function parseXfdf(text) {
  const doc = new DOMParser().parseFromString(String(text), "application/xml");
  const root = doc.documentElement;
  if (!root || root.localName !== "xfdf" || doc.getElementsByTagName("parsererror").length) throw new Error("not-xfdf");
  const child = (el, name) => [...el.children].find((c) => c.localName === name);
  const annots = [];
  const box = child(root, "annots");
  for (const el of box ? [...box.children] : []) {
    const type = TYPE_OF[el.localName];
    if (!type) continue;
    const a = (n) => el.getAttribute(n);
    const r = { type, page: Math.max(0, parseInt(a("page") || "0", 10) || 0) };
    r.rect = numList(a("rect"));
    if (!r.rect || r.rect.length !== 4) continue;
    r.color = colorOf(a("color"));
    r.interior = colorOf(a("interior-color"));
    if (a("opacity") != null) r.opacity = Number(a("opacity"));
    r.flags = flagsOf(a("flags"));
    for (const [k, f] of [["name", "name"], ["title", "title"], ["subject", "subject"], ["date", "date"], ["creationdate", "creation"], ["inreplyto", "irt"], ["state", "state"], ["statemodel", "stateModel"], ["icon", "icon"], ["intent", "intent"]]) if (a(k)) r[f] = a(k);
    if (r.irt) r.rt = (a("replyType") || "").toLowerCase() === "group" ? "Group" : "R";
    const coords = numList(a("coords"));
    if (coords && coords.length >= 8) r.quads = coords;
    if (a("width") != null) r.width = Number(a("width"));
    if (a("style") && BSTYLE_OF[a("style")]) r.bstyle = BSTYLE_OF[a("style")];
    const dashes = numList(a("dashes"));
    if (dashes && dashes.length) r.dash = dashes;
    if (type === "Line") {
      const s = numList(a("start")), e = numList(a("end"));
      if (s && e) r.line = [...s.slice(0, 2), ...e.slice(0, 2)];
    }
    if (type === "Line" || type === "PolyLine") r.le = [a("head") || "None", a("tail") || "None"];
    if (type === "FreeText") {
      if (a("justification") != null) r.q = parseInt(a("justification"), 10) || 0;
      const cl = numList(a("callout"));
      if (cl && cl.length >= 4) r.callout = cl;
      if (a("head")) r.le = [a("head")];
    }
    const rd = numList(a("fringe"));
    if (rd && rd.length === 4) r.rd = rd;
    if (type === "Caret" && a("symbol")) r.sy = a("symbol") === "paragraph" ? "P" : "None";
    if (a("rotation")) r.rotation = parseInt(a("rotation"), 10) || 0;
    if (type === "Text" && a("open")) r.open = a("open") === "yes";
    const verts = numList(a("vertices"));
    if (verts && verts.length >= 4) r.vertices = verts;
    const contents = child(el, "contents");
    if (contents) r.contents = contents.textContent;
    else {
      const rich = child(el, "contents-richtext");
      if (rich) r.contents = rich.textContent.trim();
    }
    const ink = child(el, "inklist");
    if (ink) r.ink = [...ink.children].filter((g) => g.localName === "gesture").map((g) => numList(g.textContent)).filter((g) => g && g.length >= 2);
    const da = child(el, "defaultappearance");
    if (da) r.da = da.textContent;
    const ds = child(el, "defaultstyle");
    if (ds) r.ds = ds.textContent;
    annots.push(r);
  }
  const fields = [];
  const walk = (el, prefix) => {
    for (const f of el.children) {
      if (f.localName !== "field") continue;
      const name = (prefix ? prefix + "." : "") + (f.getAttribute("name") || "");
      const vals = [...f.children].filter((c) => c.localName === "value" || c.localName === "value-richtext").map((v) => v.textContent);
      if (vals.length) fields.push({ name, value: vals.length > 1 ? vals : vals[0] });
      walk(f, name);
    }
  };
  const fbox = child(root, "fields");
  if (fbox) walk(fbox, "");
  const f = child(root, "f");
  return { annots, fields, href: f ? f.getAttribute("href") || "" : "" };
}
