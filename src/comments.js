// SPDX-License-Identifier: AGPL-3.0-or-later
// The Comments panel: every comment in the document, the ones added here and the ones the file already had,
// page by page. Jump to one, change its words, delete it, hide them all while reading, or make a summary
// of them as a new PDF.
import { t, tn, LOCALES, lang } from "./i18n.js";
import { state, on, editObjects } from "./state.js";
import { call } from "./rpc.js";
import { h, icon, toast, openPanel, panelId, hexToRgb, baseName, debounce } from "./util.js";
import { scrollToRect, select, COMMENT_TYPES, setHideComments, MARK_NAMES, openComment, flashRect } from "./viewer.js";

import { commentAuthor, setCommentAuthor as setAuthor } from "./export.js";
import { STATUSES, statusLabel, statusRecord, importComments, exportComments } from "./review.js";

const fileComments = new Map(); // source id -> the file's own comments, as the engine lists them

async function loadFileComments() {
  for (const src of new Set(state.pages.map((p) => p.src))) {
    if (fileComments.has(src)) continue;
    try { fileComments.set(src, await call("annots", [src])); } catch { fileComments.set(src, []); }
  }
}

const hex = (c) => (Array.isArray(c) && c.length === 3 ? "#" + c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0")).join("") : "");

function kindOfFile(a) {
  const m = MARK_NAMES();
  switch (a.type) {
    case "Text": return t("Comment");
    case "FreeText": return a.intent === "FreeTextCallout" ? t("Callout") : t("Text box");
    case "Highlight": return m.highlight;
    case "Underline": return m.underline;
    case "StrikeOut": return m.strike;
    case "Squiggly": return m.squiggly;
    case "Caret": return m.insert;
    case "Ink": return t("Drawing");
    case "Square": case "Circle": case "Line": case "Polygon": case "PolyLine": return t("Shape");
    case "Stamp": return t("Stamp");
    case "FileAttachment": return t("Attached file");
    default: return a.type;
  }
}

function kindOfOurs(o) {
  if (o.type === "highlight") return MARK_NAMES()[o.style || "highlight"] || t("Highlight");
  if (o.type === "caret") return MARK_NAMES().insert;
  if (o.type === "textbox") return o.callout ? t("Callout") : t("Text box");
  return t("Comment");
}

function oursBox(o) {
  if (o.type === "highlight") {
    const xs = o.quads.flatMap((q) => [q[0], q[2], q[4], q[6]]), ys = o.quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  if (o.type === "caret") return [o.x - 4, o.top, o.x + 4, o.bottom];
  if (o.type === "note") return [o.x, o.y, o.x + 20, o.y + 20];
  return [o.x, o.y, o.x + o.w, o.y + o.h];
}

const when = (ms) => {
  if (!Number.isFinite(ms)) return "";
  const loc = LOCALES[lang] || "en-GB";
  return new Intl.DateTimeFormat(loc, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
};

// Every comment, page by page, top to bottom: { n, key, items: [{ ours?, file?, kind, who, date, color, quote, text, box, replies }] }
export async function gatherComments() {
  await loadFileComments();
  const groups = [];
  for (const [n, p] of state.pages.entries()) {
    const objs = state.objects[p.key] || [];
    const gone = new Set(objs.filter((o) => o.type === "delannot").map((o) => o.i));
    const items = [];
    const all = (fileComments.get(p.src) || []).filter((a) => a.page === p.index);
    // review statuses: hidden replies with /State (the latest counts), then the ones set here
    const status = new Map();
    for (const a of all) {
      if (!a.state || a.irt == null || (a.stateModel && a.stateModel !== "Review")) continue;
      const cur = status.get(a.irt);
      if (!cur || (a.date || 0) >= (cur.date || 0)) status.set(a.irt, { state: a.state, date: a.date });
    }
    for (const o of objs) if (o.type === "annotstate") status.set(o.i, { state: o.state, date: o.created });
    const file = all.filter((a) => !a.hidden && !a.state && !gone.has(a.i));
    const byIndex = new Map();
    for (const a of file) {
      const it = { file: a, kind: kindOfFile(a), who: a.author || "", date: a.date, color: hex(a.color), quote: a.marked || "", text: a.contents || "", box: a.rect, replies: [], status: status.get(a.i)?.state };
      byIndex.set(a.i, it);
    }
    for (const a of file) {
      const it = byIndex.get(a.i);
      const parent = a.irt != null ? byIndex.get(a.irt) : null;
      if (parent && a.type === "Text") parent.replies.push(it); // a reply
      else if (a.irt != null && gone.has(a.irt)) continue; // its comment was deleted
      else if (!(a.type === "StrikeOut" && parent && parent.file.type === "Caret")) items.push(it); // the strike-out of Replace text goes with its caret
      else { parent.kind = MARK_NAMES().replace; parent.quote = a.marked || parent.quote; }
    }
    const author = commentAuthor();
    for (const o of objs) {
      if (!COMMENT_TYPES.has(o.type)) continue;
      items.push({ ours: o, kind: kindOfOurs(o), who: author, date: o.modified || o.created, color: o.color || (o.type === "note" ? "#ffd400" : ""), quote: "", text: o.text || "", box: oursBox(o), replies: [], status: o.status?.state });
    }
    const marks = items.filter((it) => it.ours?.type === "highlight");
    if (marks.length) {
      try {
        const words = await call("markedText", [p.src, p.index, marks.map((it) => it.ours.quads)]);
        marks.forEach((it, k) => { it.quote = words[k] || ""; });
      } catch { /* the words are a nicety */ }
    }
    items.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    if (items.length) groups.push({ n: n + 1, key: p.key, page: p, items });
  }
  return groups;
}

const count = (groups) => groups.reduce((n, g) => n + g.items.length, 0);

/* ---------- the panel ---------- */

let refresh = null;
on((what, detail) => {
  // a page was turned, cropped or recognised (OCR): read that file's comments again
  if (what === "invalidate") { const p = state.pages.find((x) => x.key === detail); if (p) fileComments.delete(p.src); else if (!detail) fileComments.clear(); }
  if ((what === "objects" || what === "pages" || what === "invalidate" || what === "hidecomments") && panelId() === "comments") refresh?.();
});

export function commentsPanel(hooks) {
  const list = h("div", { class: "cm-list", "aria-live": "polite" });
  const hide = h("input", { type: "checkbox", checked: state.hideComments, onchange: (e) => setHideComments(e.target.checked) });
  const name = h("input", { type: "text", value: commentAuthor(), placeholder: t("Your name"), autocomplete: "name", maxlength: "80" });
  name.addEventListener("change", () => { setAuthor(name.value.trim()); render(); });
  const summary = h("button", { type: "button", class: "secondary", onclick: () => makeSummary(hooks) }, icon("summary", 18), t("Summary as PDF"));
  const exp = h("button", { type: "button", class: "secondary", onclick: () => exportComments() }, icon("export", 18), t("Export"));
  const imp = h("button", { type: "button", class: "secondary", onclick: () => importComments() }, icon("import", 18), t("Import"));

  async function render() {
    const groups = await gatherComments();
    if (panelId() !== "comments") return;
    hide.checked = state.hideComments;
    summary.disabled = !count(groups);
    exp.disabled = !count(groups);
    if (!groups.length) {
      list.replaceChildren(h("p", { class: "muted" }, t("No comments yet. Highlight words, or use Comment to stick a note, a text box or a callout on the page.")));
      return;
    }
    list.replaceChildren(...groups.flatMap((g) => [
      h("h3", { class: "cm-page" }, t("Page {n}", { n: g.n }), h("span", { class: "muted" }, " · " + tn(g.items.length, "{n} comment", "{n} comments"))),
      ...g.items.map((it) => item(g, it)),
    ]));
  }

  function item(g, it) {
    const go = () => {
      scrollToRect(g.key, it.box);
      if (it.ours && !state.hideComments) select(g.key, it.ours.id);
      else flashRect(g.key, it.box);
    };
    const del = () => {
      if (it.ours) editObjects(g.key, t("Delete comment"), (l) => { const k = l.findIndex((x) => x.id === it.ours.id); if (k >= 0) l.splice(k, 1); });
      else {
        // the replies go with it, off the screen now and out of the file when it is saved
        const all = [it.file.i, ...it.replies.map((r) => r.file.i)];
        editObjects(g.key, t("Delete comment"), (l) => all.forEach((i) => l.push({ id: `del-${i}-${Date.now()}`, type: "delannot", i, kind: it.kind })));
      }
      toast(t("Comment deleted. Ctrl+Z brings it back."));
    };
    const meta = [it.who, when(it.date)].filter(Boolean).join(" · ");
    const setStatus = (value) => {
      const rec = statusRecord(value);
      if (it.ours) editObjects(g.key, t("Set status"), (l) => { const o = l.find((x) => x.id === it.ours.id); if (!o) return; if (value === "None") delete o.status; else o.status = rec; });
      else editObjects(g.key, t("Set status"), (l) => l.push({ ...rec, id: "st-" + rec.id, type: "annotstate", i: it.file.i }));
    };
    const shownStatus = it.status && it.status !== "None" ? it.status : null;
    const statusSel = h("select", { class: "cm-state", "aria-label": t("Status"), title: t("Status"), onchange: (e) => setStatus(e.target.value) },
      STATUSES().map(([k, label]) => h("option", { value: k, selected: (it.status || "None") === k }, label)));
    return h("div", { class: "cm-item" + (it.file ? " from-file" : "") },
      h("button", { type: "button", class: "cm-go", onclick: go, title: t("Show it on the page") },
        h("span", { class: "cm-head" }, h("span", { class: "cm-dot", style: { background: it.color || "var(--muted)" } }), h("strong", {}, it.kind),
          shownStatus ? h("span", { class: "cm-status s-" + shownStatus.toLowerCase() }, statusLabel(shownStatus)) : null, meta ? h("span", { class: "muted" }, meta) : null),
        it.quote ? h("span", { class: "cm-quote" }, `“${it.quote}”`) : null,
        it.text ? h("span", { class: "cm-text" }, it.text) : null,
        ...it.replies.map((r) => h("span", { class: "cm-reply" }, h("strong", {}, (r.who || t("Reply")) + ": "), r.text))),
      h("span", { class: "cm-acts" },
        statusSel,
        it.ours ? h("button", { type: "button", class: "icon ghost", title: t("Change the words"), "aria-label": t("Change the words"), onclick: () => { go(); openComment(g.key, it.ours.id); } }, icon("edittext", 16)) : null,
        h("button", { type: "button", class: "icon ghost danger", title: t("Delete comment"), "aria-label": t("Delete comment"), onclick: del }, icon("trash", 16))));
  }

  refresh = debounce(render, 120);
  openPanel({
    id: "comments",
    title: t("Comments"),
    body: [
      h("div", { class: "cm-tools" }, h("label", { class: "check" }, hide, t("Hide comments on the page")), h("div", { class: "cm-buttons" }, summary, exp, imp)),
      h("label", { class: "cm-name" }, t("Your name on new comments"), name),
      list,
    ],
    onClose: () => { refresh = null; },
  });
  render();
}

/* ---------- the summary ---------- */

export async function makeSummary(hooks) {
  const groups = await gatherComments();
  const n = count(groups);
  if (!n) return toast(t("There are no comments to sum up."));
  const name = state.fileName || "document.pdf";
  const spec = {
    title: t("Comments on {name}", { name }),
    sub: [name, new Intl.DateTimeFormat(LOCALES[lang] || "en-GB", { day: "numeric", month: "long", year: "numeric" }).format(new Date()), tn(n, "{n} comment", "{n} comments")].join(" · "),
    footer: "{n}/{total}",
    groups: groups.map((g) => ({
      heading: t("Page {n}", { n: g.n }),
      items: g.items.map((it) => ({
        kind: it.status && it.status !== "None" ? `${it.kind} (${statusLabel(it.status)})` : it.kind,
        who: [it.who, when(it.date)].filter(Boolean).join(" · "),
        color: it.color ? hexToRgb(it.color) : null,
        quote: it.quote,
        text: [it.text, ...it.replies.map((r) => `${r.who || t("Reply")}: ${r.text}`)].filter(Boolean).join("\n"),
      })),
    })),
  };
  try {
    const bytes = await call("commentSummary", [spec]);
    hooks.openPdf(bytes, `${baseName(name)} - ${t("comments")}.pdf`);
  } catch (err) {
    toast(t("Could not make the summary: ") + err.message, "error");
  }
}

// Forget what the engine said about a file's comments (the file changed).
export function forgetFileComments(src) { if (src) fileComments.delete(src); else fileComments.clear(); }
