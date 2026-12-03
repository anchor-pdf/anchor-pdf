// SPDX-License-Identifier: AGPL-3.0-or-later
// Working with others without a server: comments in and out (XFDF and FDF files that Acrobat, Foxit and most
// PDF apps read and write), the comments of reviewers' copies merged into this one, form answers in and out
// and collected from many filled forms into one spreadsheet, and the fields of a flat or scanned form found
// for you. Everything happens on this device; files only go where you save or send them.
import { t, tn } from "./i18n.js";
import { state, emit, history, setObjects } from "./state.js";
import { call } from "./rpc.js";
import { h, toast, openDialog, saveFile, baseName, clone, uid } from "./util.js";
import { busy } from "./dialogs.js";
import { thumbs } from "./organize.js";
import { buildSpec, commentAuthor } from "./export.js";
import { commentsToXfdf, commentsToFdf, fieldsToXfdf, fieldsToFdf, rowsToCsv, parseCsv, parseXfdf } from "./xfdf.js";
import { buildXlsx } from "./xlsx.js";
import { cleanLabel } from "./formscan.js";

const base = () => baseName(state.fileName || "document") || "document";
const targets = () => state.pages.map((p) => [p.src, p.index]);
const sources = () => [...new Set(state.pages.map((p) => p.src))];

// The pages showing a source change: draw them again, and let the Comments panel read the file again.
function refreshSources(srcs) {
  for (const p of state.pages) if (srcs.includes(p.src)) { thumbs.invalidate(p.key); emit("invalidate", p.key); }
}

// A file picker for files that are not opened as documents (comments files, form data, …).
function pickFiles(accept, multiple, then) {
  const input = h("input", { type: "file", accept, multiple: multiple || null, style: { display: "none" } });
  input.addEventListener("change", () => { const files = [...input.files]; input.remove(); if (files.length) then(files); });
  document.body.append(input);
  input.click();
}

const kindOfFile = (f) => {
  const n = f.name.toLowerCase();
  if (n.endsWith(".pdf") || f.type === "application/pdf") return "pdf";
  if (n.endsWith(".fdf")) return "fdf";
  if (n.endsWith(".csv") || n.endsWith(".txt") || n.endsWith(".tsv")) return "csv";
  return "xfdf";
};

// Chooses between formats: [{ id, label, hint }] -> resolves the chosen id, or null.
function chooseFormat(title, intro, formats, button) {
  return new Promise((resolve) => {
    let chosen = formats[0].id, done = false;
    const list = h("div", { class: "rv-formats", role: "radiogroup", "aria-label": t("Format") }, formats.map((f, i) => h("label", { class: "option" },
      h("input", { type: "radio", name: "rvformat", value: f.id, checked: i === 0, onchange: () => { chosen = f.id; } }),
      h("div", {}, h("strong", {}, f.label), f.hint ? h("span", {}, f.hint) : null))));
    const dlg = openDialog({
      title,
      body: [h("p", {}, intro), list],
      actions: [
        h("button", { type: "button", class: "secondary", onclick: () => dlg.close() }, t("Cancel")),
        h("button", { type: "button", class: "primary", onclick: () => { done = true; dlg.close(); resolve(chosen); } }, button),
      ],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

/* ---------- comments out ---------- */

// The document's comments as they will be saved: the file's own, the ones added here, statuses and deletions.
async function collectComments() {
  const spec = await buildSpec({ includeSettings: false });
  spec.collect = "comments";
  return call("build", [spec]);
}

export async function exportComments() {
  if (!state.pages.length) return;
  const fmt = await chooseFormat(t("Export comments"), t("Save the comments in a small file. Others can import it into their copy of this PDF, in Anchor PDF, Acrobat, Foxit and most other PDF apps."), [
    { id: "xfdf", label: "XFDF (.xfdf)", hint: t("The usual choice: most PDF apps read it") },
    { id: "fdf", label: "FDF (.fdf)", hint: t("For older PDF apps") },
  ], t("Export"));
  if (!fmt) return;
  let res;
  try {
    busy(t("Reading the comments…"));
    res = await collectComments();
  } catch (err) {
    return toast(t("Could not read the comments: {message}", { message: err.message }), "error");
  } finally {
    busy(false);
  }
  if (!res.comments.length) return toast(t("There are no comments to export."));
  const href = base() + ".pdf";
  const name = `${base()} - ${t("comments")}.${fmt}`;
  const data = fmt === "fdf" ? commentsToFdf(res.comments, { href, ids: res.ids }) : new TextEncoder().encode(commentsToXfdf(res.comments, { href, ids: res.ids }));
  try {
    await saveFile(name, data, fmt === "fdf" ? "application/vnd.fdf" : "application/vnd.adobe.xfdf");
    toast(tn(res.comments.length, "{n} comment exported to {name}.", "{n} comments exported to {name}.", { name }), "ok");
  } catch (err) { if (!err.cancelled) toast(err.message, "error"); }
}

// The comments as an XFDF file, attached to a new e-mail (the share window, or a download and a new e-mail).
export async function mailComments(hooks) {
  if (!state.pages.length) return;
  let res;
  try {
    busy(t("Reading the comments…"));
    res = await collectComments();
  } catch (err) {
    return toast(t("Could not read the comments: {message}", { message: err.message }), "error");
  } finally {
    busy(false);
  }
  if (!res.comments.length) return toast(t("There are no comments to send."));
  const name = `${base()} - ${t("comments")}.xfdf`;
  const text = commentsToXfdf(res.comments, { href: base() + ".pdf", ids: res.ids });
  hooks.sendFile(new File([text], name, { type: "application/vnd.adobe.xfdf" }));
}

/* ---------- comments in ---------- */

export function importComments() {
  if (!state.pages.length) return;
  pickFiles(".xfdf,.fdf,.xml,.pdf,application/pdf", true, (files) => importCommentFiles(files));
}

export async function importCommentFiles(files) {
  const touched = new Set();
  let added = [], found = 0, skippedPages = 0, fieldsOnly = 0;
  const failed = [];
  // one undo step for all the files
  const steps = [];
  try {
    for (const [k, f] of files.entries()) {
      busy(files.length > 1 ? t("Importing comments from {name} ({n} of {total})…", { name: f.name, n: k + 1, total: files.length }) : t("Importing comments from {name}…", { name: f.name }));
      const kind = kindOfFile(f);
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const run = await importer(kind, bytes);
        const res = await run();
        found += res.comments;
        skippedPages += res.lost || 0;
        if (!res.comments && res.fields) fieldsOnly++;
        added.push(...res.added);
        steps.push({ run, added: res.added });
      } catch (err) {
        failed.push(f.name + (err.message === "not-xfdf" || err.message === "not-fdf" ? "" : ": " + err.message));
      }
    }
  } finally {
    busy(false);
  }
  for (const a of added) touched.add(a.src);
  const n = added.reduce((s, a) => s + a.nums.length, 0);
  if (n) {
    const srcs = [...touched];
    refreshSources(srcs);
    history.push({
      label: t("Import comments"),
      undo: async () => { for (const s of steps) for (const a of s.added) await call("removeAnnots", [a.src, a.index, a.nums]); refreshSources(srcs); },
      redo: async () => { for (const s of steps) s.added = (await s.run()).added; refreshSources(srcs); },
    });
    toast(tn(n, "{n} comment imported. Ctrl+Z takes it away again.", "{n} comments imported. Ctrl+Z takes them away again."), "ok", 6000);
  } else if (found) toast(t("These comments are already in this document."));
  else if (fieldsOnly) toast(t("That file holds form answers, not comments: use Import form data."));
  if (skippedPages) toast(tn(skippedPages, "{n} comment was for a page this document does not have.", "{n} comments were for pages this document does not have."), "info", 6000);
  if (failed.length) toast(t("Could not read: {names}", { names: failed.join(", ") }), "error", 8000);
}

// Returns a function that imports the file (again, for redo): -> { added: [{ src, index, nums }], comments, lost }
async function importer(kind, bytes) {
  if (kind === "pdf") {
    return async () => {
      const info = await call("open", [bytes, "reviewer.pdf"]);
      if (info.needsPassword) { call("close", [info.id]); throw new Error(t("it is locked with a password")); }
      try { return await call("mergeComments", [info.id, targets()]); } finally { call("close", [info.id]); }
    };
  }
  if (kind === "fdf") return () => call("importFdf", [bytes, targets(), true]).then((r) => ({ ...r, fields: r.fields?.length }));
  const parsed = parseXfdf(new TextDecoder().decode(bytes));
  return async () => {
    const byPage = new Map();
    let lost = 0;
    for (const r of parsed.annots) {
      if (r.page >= state.pages.length) { lost++; continue; }
      if (!byPage.has(r.page)) byPage.set(r.page, []);
      byPage.get(r.page).push(r);
    }
    const added = [];
    for (const [n, recs] of byPage) {
      const p = state.pages[n];
      const nums = await call("addAnnots", [p.src, p.index, recs]);
      if (nums.length) added.push({ src: p.src, index: p.index, nums });
    }
    return { added, comments: parsed.annots.length, lost, fields: parsed.fields.length };
  };
}

/* ---------- review status ---------- */

export const STATUSES = () => [
  ["None", t("No status")],
  ["Accepted", t("Accepted")],
  ["Rejected", t("Rejected")],
  ["Cancelled", t("Cancelled")],
  ["Completed", t("Completed")],
];
export const statusLabel = (s) => (STATUSES().find(([k]) => k === s) || [s, s])[1];

// What other apps show in their comment list for the status reply: "Accepted set by Alex".
export function statusRecord(state0) {
  const name = commentAuthor() || "Anchor PDF";
  return { state: state0, author: name, text: t("{status} set by {name}", { status: state0 === "None" ? t("None") : statusLabel(state0), name }), created: Date.now(), id: uid() };
}

/* ---------- form data ---------- */

async function collectFields() {
  const spec = await buildSpec({ includeSettings: false });
  spec.collect = "fields";
  return call("build", [spec]);
}

const shown = (f) => (f.kind === "checkbox" || f.kind === "radiobutton" ? (f.value === "Off" ? "" : f.value) : Array.isArray(f.value) ? f.value.join("; ") : f.value);

export async function exportFormData() {
  if (!state.pages.length) return;
  let res;
  try {
    busy(t("Reading the form…"));
    res = await collectFields();
  } catch (err) {
    return toast(t("Could not read the form: {message}", { message: err.message }), "error");
  } finally {
    busy(false);
  }
  if (!res.fields.length) return toast(t("This document has no form fields."));
  const fmt = await chooseFormat(t("Export form data"), tn(res.fields.length, "Save what is filled in ({n} field) in a small file, to fill in the same form again later or elsewhere.", "Save what is filled in ({n} fields) in a small file, to fill in the same form again later or elsewhere."), [
    { id: "xfdf", label: "XFDF (.xfdf)", hint: t("The usual choice: most PDF apps read it") },
    { id: "fdf", label: "FDF (.fdf)", hint: t("For older PDF apps") },
    { id: "csv", label: "CSV (.csv)", hint: t("For a spreadsheet: one column per field") },
  ], t("Export"));
  if (!fmt) return;
  const href = base() + ".pdf";
  const name = `${base()} - ${t("form data")}.${fmt}`;
  let data, mime;
  if (fmt === "fdf") { data = fieldsToFdf(res.fields, { href, ids: res.ids }); mime = "application/vnd.fdf"; }
  else if (fmt === "csv") { data = new TextEncoder().encode(rowsToCsv(res.fields.map((f) => f.name), [res.fields.map(shown)])); mime = "text/csv"; }
  else { data = new TextEncoder().encode(fieldsToXfdf(res.fields, { href, ids: res.ids })); mime = "application/vnd.adobe.xfdf"; }
  try {
    await saveFile(name, data, mime);
    toast(t("Form data saved as {name}.", { name }), "ok");
  } catch (err) { if (!err.cancelled) toast(err.message, "error"); }
}

export function importFormData() {
  if (!state.pages.length) return;
  if (!state.pages.some((p) => state.sources.get(p.src)?.hasForm)) return toast(t("This document has no form fields to fill in. Make them first with Form fields."));
  pickFiles(".xfdf,.fdf,.xml,.csv,.txt,.tsv", false, ([f]) => importFormFile(f));
}

// A CSV file with several rows of answers: which one?
function chooseRow(rows) {
  return new Promise((resolve) => {
    let chosen = 1, done = false;
    const label = (r) => r.filter(Boolean).slice(0, 3).join(" · ") || t("(empty row)");
    const sel = h("select", { onchange: (e) => { chosen = Number(e.target.value); } }, rows.slice(1).map((r, i) => h("option", { value: i + 1 }, `${i + 1}. ${label(r)}`)));
    const dlg = openDialog({
      title: t("Which answers?"),
      body: [h("p", {}, tn(rows.length - 1, "The file has {n} row of answers.", "The file has {n} rows of answers, one per filled-in form.")), h("label", {}, t("Fill in this row"), sel)],
      actions: [
        h("button", { type: "button", class: "secondary", onclick: () => dlg.close() }, t("Cancel")),
        h("button", { type: "button", class: "primary", onclick: () => { done = true; dlg.close(); resolve(chosen); } }, t("Fill in")),
      ],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

export async function importFormFile(f) {
  let values = {};
  try {
    const kind = kindOfFile(f);
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (kind === "fdf") (await call("importFdf", [bytes, targets(), false])).fields.forEach((x) => { values[x.name] = x.value; });
    else if (kind === "csv") {
      const rows = parseCsv(new TextDecoder().decode(bytes));
      if (rows.length < 2) throw new Error(t("it has no row of answers under the field names"));
      const row = rows.length > 2 ? await chooseRow(rows) : 1;
      if (row == null) return;
      rows[0].forEach((name, i) => { if (name.trim()) values[name.trim()] = rows[row][i] ?? ""; });
    } else parseXfdf(new TextDecoder().decode(bytes)).fields.forEach((x) => { values[x.name] = x.value; });
  } catch (err) {
    return toast(t("Could not read {name}: {message}", { name: f.name, message: err.message === "not-xfdf" || err.message === "not-fdf" ? t("it is not a form data file") : err.message }), "error", 8000);
  }
  const names = Object.keys(values);
  if (!names.length) return toast(t("{name} holds no form answers.", { name: f.name }));
  const srcs = sources().filter((id) => state.sources.get(id)?.hasForm);
  const before = [];
  const found = new Set();
  for (const id of srcs) {
    const r = await call("fillFields", [id, values]);
    before.push({ id, list: r.before });
    r.found.forEach((n) => found.add(n));
  }
  const changed = before.reduce((n, b) => n + b.list.length, 0);
  refreshSources(srcs);
  if (changed) {
    history.push({
      label: t("Import form data"),
      undo: async () => { for (const b of before) await call("setWidgets", [b.id, b.list]); refreshSources(srcs); },
      redo: async () => { for (const id of srcs) await call("fillFields", [id, values]); refreshSources(srcs); },
    });
  }
  const missing = names.filter((n) => !found.has(n)).length;
  if (!found.size) return toast(t("None of the names in {name} match a field of this form.", { name: f.name }), "error", 8000);
  toast(tn(found.size, "{n} field filled in from {name}.", "{n} fields filled in from {name}.", { name: f.name }) + (missing ? " " + tn(missing, "{n} name was not found in this form.", "{n} names were not found in this form.") : ""), "ok", 7000);
}

// Many filled-in copies of a form become one spreadsheet: a row per file, a column per field.
export function collectAnswers() {
  pickFiles(".pdf,application/pdf", true, (files) => collectFrom(files));
}

export async function collectFrom(files) {
  const columns = [], rows = [], failed = [], empty = [];
  try {
    for (const [k, f] of files.entries()) {
      busy(t("Reading the answers in {name} ({n} of {total})…", { name: f.name, n: k + 1, total: files.length }), k / files.length);
      let info = null;
      try {
        info = await call("open", [new Uint8Array(await f.arrayBuffer()), f.name]);
        if (info.needsPassword) throw new Error(t("it is locked with a password"));
        const { fields } = await call("fieldValues", [info.id]);
        if (!fields.length) { empty.push(f.name); continue; }
        const row = { file: f.name, values: new Map() };
        for (const x of fields) {
          if (!columns.includes(x.name)) columns.push(x.name);
          row.values.set(x.name, shown(x));
        }
        rows.push(row);
      } catch (err) {
        failed.push(f.name);
      } finally {
        if (info?.id) call("close", [info.id]);
      }
    }
  } finally {
    busy(false);
  }
  if (!columns.length) return toast(t("None of these files has form fields."), "error");
  const num = (s) => (/^-?\d+([.,]\d+)?$/.test(String(s).trim()) ? Number(String(s).replace(",", ".")) : null);
  const sheet = [
    [{ t: t("File"), bold: true }, ...columns.map((c) => ({ t: c, bold: true }))],
    ...rows.map((r) => [{ t: r.file }, ...columns.map((c) => { const v = r.values.get(c) ?? ""; const n = num(v); return n != null ? { t: v, v: n } : { t: String(v) }; })]),
  ];
  const name = `${t("Form answers")} (${rows.length}).xlsx`;
  try {
    await saveFile(name, buildXlsx([{ name: t("Answers"), rows: sheet }]), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    toast(tn(rows.length, "The answers of {n} form are in {name}.", "The answers of {n} forms are in {name}.", { name }), "ok", 7000);
  } catch (err) { if (!err.cancelled) toast(err.message, "error"); }
  if (empty.length) toast(t("Left out, no form fields: {names}", { names: empty.join(", ") }), "info", 8000);
  if (failed.length) toast(t("Could not read: {names}", { names: failed.join(", ") }), "error", 8000);
}

/* ---------- finding the fields of a flat form ---------- */

export async function findFormFields(hooks) {
  if (!state.pages.length) return;
  const used = new Set(Object.values(state.objects).flat().filter((o) => o.type === "field").map((o) => o.name));
  const unique = (name) => {
    let n = name, k = 2;
    while (used.has(n)) n = `${name} ${k++}`;
    used.add(n);
    return n;
  };
  const prefix = { text: "Text", check: "Check", date: "Date", sign: "Signature" };
  const fresh = (kind) => { let k = 1; while (used.has(prefix[kind] + k)) k++; const n = prefix[kind] + k; used.add(n); return n; };
  const perPage = new Map();
  let total = 0, scanNoText = false;
  try {
    for (const [i, p] of state.pages.entries()) {
      busy(t("Looking for fields… page {n} of {total}", { n: i + 1, total: state.pages.length }), i / state.pages.length);
      const r = await call("detectFields", [p.src, p.index]);
      if (r.scan && !r.text && r.fields.length) scanNoText = true;
      // keep clear of the fields already placed here
      const mine = (state.objects[p.key] || []).filter((o) => o.type === "field").map((o) => [o.x, o.y, o.x + o.w, o.y + o.h]);
      const list = r.fields.filter((f) => !mine.some((m) => f.x < m[2] && f.x + f.w > m[0] && f.y < m[3] && f.y + f.h > m[1]));
      if (!list.length) continue;
      perPage.set(p.key, list.map((f) => {
        const label = cleanLabel(f.label);
        const o = { id: uid(), type: "field", kind: f.kind, x: f.x, y: f.y, w: f.w, h: f.h, name: label ? unique(label) : fresh(f.kind), required: false };
        if (f.multiline) o.multiline = true;
        if (f.kind === "date") o.dateFmt = state.style.field.dateFmt || "dd/mm/yyyy";
        if (label) o.tip = label; // what screen readers say
        return o;
      }));
      total += list.length;
    }
  } catch (err) {
    return toast(t("Could not look for fields: {message}", { message: err.message }), "error");
  } finally {
    busy(false);
  }
  if (!total) return toast(t("No empty lines, boxes or check boxes found. Draw the fields yourself with Form fields."), "info", 7000);
  const keys = [...perPage.keys()];
  const prev = new Map(keys.map((k) => [k, clone(state.objects[k] || [])]));
  const next = new Map(keys.map((k) => [k, [...clone(state.objects[k] || []), ...perPage.get(k)]]));
  for (const [k, l] of next) setObjects(k, clone(l));
  history.push({
    label: t("Find fields"),
    undo: () => { for (const [k, l] of prev) setObjects(k, clone(l)); },
    redo: () => { for (const [k, l] of next) setObjects(k, clone(l)); },
  });
  hooks.setTool("fields");
  toast(tn(total, "Found {n} field. Check it, change what is not right, then try the form.", "Found {n} fields on {pages}. Check them, change what is not right, then try the form.", { pages: tn(keys.length, "{n} page", "{n} pages") }) + (scanNoText ? " " + t("Tip: make the scan searchable (OCR) first, and the fields get the names of their labels.") : ""), "ok", 12000, { label: t("Try the form"), run: hooks.tryForm });
}

