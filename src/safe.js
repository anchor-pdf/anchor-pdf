// SPDX-License-Identifier: AGPL-3.0-or-later
// Safe to send: what a PDF gives away besides what you see, a quick way to black out personal
// details, and a clean copy without the rest. Everything runs on this device.
import { t, tn } from "./i18n.js";
import { state, emit, history, setObjects } from "./state.js";
import { call } from "./rpc.js";
import { h, icon, toast, openDialog, saveFile, formatBytes, baseName, clone } from "./util.js";
import { buildPdf } from "./export.js";
import { busy, canSaveAs } from "./dialogs.js";

// The kinds of personal details, and whether they start ticked. E-mail, phone and company numbers are
// often meant to be there (your own contact details on a letter), so those start unticked.
const KINDS = {
  iban: [t("Bank account numbers (IBAN)"), true],
  national: [t("Belgian national register numbers"), true],
  card: [t("Payment card numbers"), true],
  company: [t("Company and VAT numbers"), false],
  email: [t("E-mail addresses"), false],
  phone: [t("Phone numbers"), false],
};
const LIMITS = [[0, t("No size limit")], [2, t("Smaller than 2 MB")], [5, t("Smaller than 5 MB")], [10, t("Smaller than 10 MB")], [20, t("Smaller than 20 MB")]];
const MB = 1000 * 1000;

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const mask = (kind, t) => (kind === "email" || t.length <= 8 ? t : t.slice(0, 4) + "•".repeat(Math.min(8, t.length - 8)) + t.slice(-4));
function when(d) {
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?/.exec(d || "");
  if (!m) return d;
  try { return new Date(Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); } catch { return d; }
}
const quadBox = (q) => { const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]]; return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
function alreadyBlack(key, quad) {
  const b = quadBox(quad);
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  return (state.objects[key] || []).some((o) => {
    if (o.type !== "redact") return false;
    if (o.quads) return o.quads.some((q) => { const r = quadBox(q); return cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3]; });
    return cx >= o.x && cx <= o.x + o.w && cy >= o.y && cy <= o.y + o.h;
  });
}

// What still gives something away in a report: the number of findings, for the check after cleaning.
function leftovers(r, opts) {
  const out = [];
  if (r.covered.length || r.pictures || r.marks) out.push(tn(r.covered.length + r.pictures + r.marks, "{n} place hidden under boxes", "{n} places hidden under boxes"));
  if (Object.keys(r.meta).length || r.xmp) out.push(t("document details"));
  if (opts.comments !== "keep" && r.authors.length) out.push(t("names on comments"));
  if (r.attachments.length) out.push("attachments");
  if (r.scripts) out.push("scripts");
  if (r.photos) out.push(t("photo details"));
  if (r.privateData || r.thumbs) out.push(t("program data"));
  return out;
}

// What each entry point shows first, and its title.
const TITLES = { covered: t("Text hidden under boxes"), hidden: t("Hidden information"), personal: t("Personal data"), null: t("Check before you send") };
const INTROS = {
  covered: t("Black or white boxes drawn over text often only cover it: the words stay in the file and can be copied out. This finds them and removes them for real, while the page keeps its look."),
  hidden: t("A PDF can carry more than you see: who made it, earlier versions, GPS locations in photos, scripts, attachments. This shows what is there and removes it in a clean copy."),
  personal: t("Bank account, national register, card and company numbers, e-mail addresses and phone numbers on the pages. Tick what should go, black it out, then save."),
};

export function safeDialog({ show = null, open = null, focus = null } = {}) {
  if (!state.pages.length) return;
  const body = h("div", { class: "options safe" });
  const again = h("button", { type: "button", class: "ghost", onclick: () => check() }, t("Check again"));
  const save = h("button", { type: "button", class: "primary", disabled: true, onclick: () => saveClean() }, icon("shield", 18), t("Save a clean copy"));
  openDialog({ panel: focus ? "safe-" + focus : "safe", title: TITLES[focus], body, actions: [again, save] });
  const opts = { covered: true, metadata: true, comments: "names", attachments: true, scripts: true, privateData: true, photoInfo: true, flattenForms: false, limit: 0 };
  let report = null, hits = [], result = null;

  async function check() {
    save.disabled = true;
    result = null;
    body.replaceChildren(h("p", { class: "muted" }, t("Checking what this PDF carries…")));
    try {
      const { bytes } = await buildPdf({ noSecurity: true });
      const srcs = [...new Set(state.pages.map((p) => p.src))];
      report = await call("inspect", [bytes, srcs]);
      hits = await findHits(srcs);
      opts.comments = report.authors.length ? "names" : "keep";
      render();
      save.disabled = false;
    } catch (err) {
      console.error(err);
      body.replaceChildren(h("p", { class: "error" }, t("Could not check this PDF: ") + err.message));
    }
  }

  async function findHits(srcs) {
    const order = new Map(state.pages.map((p, i) => [`${p.src}:${p.index}`, i]));
    const out = [];
    for (const src of srcs) {
      for (const x of await call("findPersonal", [src])) {
        const i = order.get(`${src}:${x.page}`);
        if (i == null) continue;
        const key = state.pages[i].key;
        out.push({ ...x, key, order: i, done: alreadyBlack(key, x.quad), on: KINDS[x.kind][1] });
      }
    }
    return out.sort((a, b) => a.order - b.order || a.quad[1] - b.quad[1]);
  }

  const toggle = (key, label) => h("label", { class: "check" },
    h("input", { type: "checkbox", checked: opts[key] || null, onchange: (e) => { opts[key] = e.target.checked; } }), label);
  const item = (kind, title, detail, ...extra) => h("div", { class: `safe-item ${kind}` },
    icon(kind === "found" ? "alert" : kind === "warn" ? "alert" : "info", 18),
    h("div", {}, h("strong", {}, title), detail ? h("div", { class: "muted" }, detail) : null, ...extra));

  function render() {
    const r = report;
    // Text hidden under boxes
    const covered = [];
    const nCovered = r.covered.length + r.pictures + r.marks;
    if (nCovered) {
      const lines = r.covered.slice(0, 8).map((c) => h("li", {}, t("Page {0}: “{text}”", { "0": c.page + 1, text: c.text }), c.manual ? h("em", {}, t(" needs you: select that line with Redact")) : null));
      if (r.pictures) lines.push(h("li", {}, tn(r.pictures, "{n} part of a picture under a box", "{n} parts of pictures under boxes")));
      if (r.marks) lines.push(h("li", {}, tn(r.marks, "{n} redaction mark never applied", "{n} redaction marks never applied")));
      covered.push(item("found", t("Hidden under boxes, but still in the file"), t("A black or white box only covers this. Anyone can copy it out, or move the box."), h("ul", { class: "safe-list" }, lines), toggle("covered", t("Remove it for real (the page looks the same)"))));
    } else covered.push(h("p", { class: "clear" }, icon("check", 14), t(" No text or pictures hidden under boxes.")));

    // Hidden information
    const hidden = [], clear = [];
    const labels = { Title: t("Title"), Author: t("Author"), Subject: t("Subject"), Keywords: t("Keywords"), Creator: t("Made with"), Producer: t("Saved with"), CreationDate: t("Created"), ModDate: t("Changed") };
    const meta = Object.entries(r.meta).map(([k, v]) => `${labels[k] || k}: ${/Date$/.test(k) ? when(v) : v}`);
    if (r.xmp) meta.push(t("a hidden metadata block"));
    if (meta.length) hidden.push(item("found", t("Document details"), meta.join(" · "), toggle("metadata", t("Remove them"))));
    else clear.push(t("document details"));
    if (r.versions > 0) hidden.push(item("info", tn(r.versions, "{n} earlier version inside the file you opened", "{n} earlier versions inside the file you opened"), t("The original file still holds how it looked before its last changes, and PDF tools can show that. A copy saved by Anchor PDF never contains them.")));
    else clear.push(t("earlier versions"));
    if (r.comments) {
      hidden.push(item("found", tn(r.comments, "{n} comment", "{n} comments"), r.authors.length ? t("With names: {0}", { "0": r.authors.join(", ") }) : t("Without names"),
        h("div", { class: "options", role: "radiogroup" }, ...[["keep", t("Keep them")], ["names", t("Keep them, remove the names")], ["all", t("Remove all comments")]].map(([v, label]) =>
          h("label", { class: "check" }, h("input", { type: "radio", name: "safe-comments", value: v, checked: opts.comments === v || null, onchange: () => { opts.comments = v; } }), label)))));
    } else clear.push(t("comments"));
    if (r.attachments.length) hidden.push(item("found", tn(r.attachments.length, "{n} attached file", "{n} attached files"), r.attachments.map((a) => (a.size ? `${a.name} (${formatBytes(a.size)})` : a.name)).join(", "), toggle("attachments", t("Remove them"))));
    else clear.push(t("attachments"));
    if (r.scripts) hidden.push(item("found", tn(r.scripts, "{n} script", "{n} scripts"), t("Code that runs when the file opens or when someone clicks. Ordinary documents don't need it."), toggle("scripts", t("Remove"))));
    else clear.push(t("scripts"));
    if (r.photos) {
      const d = [r.gps ? tn(r.gps, "{n} with the GPS location where it was taken", "{n} with the GPS location where they were taken") : "", r.cameras.length ? t("Camera: {cameras}", { cameras: r.cameras.join(", ") }) : ""].filter(Boolean).join(" · ");
      // per photo, what exactly it carries, so it is clear what would be sent along
      const facts = (x) => [
        x.camera ? t("Camera: {cameras}", { cameras: x.camera }) : "",
        x.taken ? t("Taken: {date}", { date: x.taken }) : "",
        x.lat != null ? t("GPS position: {lat}, {lon}", { lat: x.lat, lon: x.lon }) : "",
        x.software ? t("Software: {name}", { name: x.software }) : "",
        x.artist ? t("Author: {name}", { name: x.artist }) : "",
        x.copyright ? t("Copyright: {name}", { name: x.copyright }) : "",
        x.xmp ? t("editing history (XMP)") : "",
        x.iptc ? t("captions and credits (IPTC)") : "",
        x.comment ? t("Comment: {text}", { text: x.comment }) : "",
      ].filter(Boolean).join(" · ");
      const list = (r.photoList || []).map((x) => h("li", {}, (x.page ? t("Page {n}", { n: x.page }) + ": " : "") + (facts(x) || t("Details such as the camera and editing history"))));
      const more = list.length ? h("details", { class: "safe-more" }, h("summary", {}, t("Show the details")), h("ul", { class: "safe-list" }, list)) : null;
      hidden.push(item("found", tn(r.photos, "{n} photo with camera details", "{n} photos with camera details"), d || t("Details such as the camera and editing history"), more, toggle("photoInfo", t("Remove the details (the photos stay)"))));
    } else clear.push(t("photo locations"));
    if (r.privateData || r.thumbs) hidden.push(item("found", t("Program data"), [r.privateData ? t("Editing data from the program that made the PDF, which can hold earlier content") : "", r.thumbs ? t("Page thumbnails that can show an older look of the pages") : ""].filter(Boolean).join(". "), toggle("privateData", t("Remove"))));
    else clear.push(t("program data"));
    if (r.filled) hidden.push(item("info", tn(r.filled, "{n} filled form field", "{n} filled form fields"), t("Whoever receives the file can still change the answers."), toggle("flattenForms", t("Make the answers final"))));
    if (r.signed) hidden.unshift(item("warn", t("This PDF is digitally signed"), t("A clean copy is a new file, so it no longer carries that signature. Send the signed original instead, or clean it before signing.")));
    if (r.invisiblePages) hidden.push(h("p", { class: "muted" }, tn(r.invisiblePages, "{n} page has an invisible text layer from OCR, so the words can be searched and copied. It holds the same words you see.", "{n} pages have an invisible text layer from OCR, so the words can be searched and copied. They hold the same words you see.")));
    if (clear.length) hidden.push(h("p", { class: "clear" }, icon("check", 14), " " + (hidden.length ? t("Also checked, nothing found: {list}.", { list: clear.join(", ") }) : t("Nothing found: {list}.", { list: clear.join(", ") }))));

    // Personal data on the pages
    const groups = Object.keys(KINDS).map((k) => [k, hits.filter((x) => x.kind === k)]).filter(([, l]) => l.length);
    const personal = groups.length
      ? [
          ...groups.map(([k, list]) => {
            const open = list.some((x) => !x.done);
            const todo = list.filter((x) => !x.done);
            // the tick box for the whole group sits under the heading, not inside it: a control inside the
            // clickable heading is hard to reach with a keyboard or a screen reader
            const all = todo.length > 1 ? h("label", { class: "safe-all" },
              h("input", { type: "checkbox", checked: todo.every((x) => x.on) || null, onchange: (e) => { list.forEach((x) => (x.on = e.target.checked)); render(); } }),
              h("span", {}, t("Select all"))) : null;
            return h("details", { open: open || null },
              h("summary", {}, h("span", {}, list.every((x) => x.done) ? t("{kind} ({count}, blacked out)", { kind: KINDS[k][0], count: list.length }) : `${KINDS[k][0]} (${list.length})`)),
              all,
              h("ul", { class: "safe-list hits" }, list.slice(0, 50).map((x) => {
                const where = `p. ${x.order + 1}: ${mask(k, x.text)}`;
                return h("li", {},
                  x.done ? icon("check", 14) : h("input", { type: "checkbox", "aria-label": where, checked: x.on || null, onchange: (e) => { x.on = e.target.checked; } }),
                  h("button", { type: "button", class: "link-btn", title: t("Show it on the page"), onclick: () => show?.(x.key, quadBox(x.quad)) }, where),
                  x.done ? h("span", { class: "muted" }, t(" blacked out")) : null);
              })));
          }),
          h("button", { type: "button", class: "secondary", onclick: markHits }, icon("redact", 18), t("Black out the ticked ones")),
        ]
      : [h("p", { class: "clear" }, icon("check", 14), t(" No bank account, national register, card or company numbers, e-mail addresses or phone numbers found on the pages."))];

    // Size
    const limit = h("select", { "aria-label": t("Size limit"), onchange: (e) => { opts.limit = Number(e.target.value); } },
      LIMITS.map(([v, t]) => h("option", { value: v, selected: opts.limit === v || null }, t)));
    const size = [h("label", { class: "field" }, h("span", {}, t("For e-mail or an upload form with a limit")), limit)];

    const parts = {
      covered: [h("h3", {}, t("Text hidden under boxes")), ...covered],
      hidden: [h("h3", {}, t("Hidden information")), ...hidden],
      personal: [h("h3", {}, t("Personal data on the pages")), ...personal],
      size: [h("h3", {}, t("Size of the clean copy")), ...size],
    };
    const order = ["covered", "hidden", "personal", "size"];
    const shown = focus ? [focus, ...order.filter((k) => k !== focus)] : order;
    const intro = focus ? INTROS[focus] : t("What this PDF gives away besides what you see. Nothing leaves this device.");
    body.replaceChildren(...[
      result,
      h("p", { class: "muted" }, intro),
      ...shown.flatMap((k, i) => (focus && i === 1 ? [h("p", { class: "also" }, t("Also checked before you send it:")), ...parts[k]] : parts[k])),
    ].filter(Boolean));
  }

  function markHits() {
    const todo = hits.filter((x) => x.on && !x.done);
    if (!todo.length) { toast(t("Tick the details to black out first.")); return; }
    const keys = [...new Set(todo.map((x) => x.key))];
    const before = Object.fromEntries(keys.map((k) => [k, clone(state.objects[k] || [])]));
    for (const x of todo) (state.objects[x.key] ||= []).push({ id: Math.random().toString(36).slice(2), type: "redact", quads: [x.quad] });
    const after = Object.fromEntries(keys.map((k) => [k, clone(state.objects[k])]));
    history.push({
      label: t("Black out personal details"),
      undo: () => keys.forEach((k) => setObjects(k, clone(before[k]))),
      redo: () => keys.forEach((k) => setObjects(k, clone(after[k]))),
    });
    keys.forEach((k) => emit("objects", k));
    todo.forEach((x) => (x.done = true));
    toast(tn(todo.length, "{n} detail blacked out. It is removed for good in the clean copy, and whenever you save.", "{n} details blacked out. They are removed for good in the clean copy, and whenever you save."), "ok", 6000);
    render();
  }

  async function saveBytes(name, bytes) {
    try {
      if (canSaveAs()) {
        let handle;
        try {
          handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: t("PDF document"), accept: { "application/pdf": [".pdf"] } }] });
        } catch (err) {
          if (err?.name === "AbortError") return null;
          throw err;
        }
        const w = await handle.createWritable();
        await w.write(bytes);
        await w.close();
        return handle.name;
      }
      await saveFile(name, bytes);
      return name;
    } catch (err) {
      if (err.cancelled) { toast(err.message); return null; }
      toast(t("Could not save: ") + err.message, "error", 8000);
      return null;
    }
  }

  async function saveClean() {
    const clean = { covered: opts.covered, metadata: opts.metadata, comments: opts.comments, attachments: opts.attachments, scripts: opts.scripts, privateData: opts.privateData, photoInfo: opts.photoInfo };
    const limit = opts.limit * MB;
    const levels = limit ? ["normal", "medium", "strong", "smaller", "smallest"] : ["normal"];
    let best = null, after = null;
    try {
      for (const level of levels) {
        busy(limit ? t("Making a clean copy that fits…") : t("Making a clean copy…"));
        const { bytes } = await buildPdf({ clean, flattenForms: opts.flattenForms, compress: level });
        if (!best || bytes.length < best.length) best = bytes;
        if (!limit || bytes.length <= limit) break;
      }
      busy(t("Checking the clean copy…"));
      // A copy with a password cannot be read back without it: check the same copy without the password.
      const probe = state.settings.security ? (await buildPdf({ clean, flattenForms: opts.flattenForms, noSecurity: true })).bytes : best.slice();
      after = await call("inspect", [probe, []]);
      busy(false);
    } catch (err) {
      busy(false);
      console.error(err);
      toast(t("Could not make the clean copy: ") + err.message, "error", 8000);
      return;
    }
    const name = await saveBytes(`${baseName(state.fileName || "document")} (clean).pdf`, best);
    if (!name) return;
    const left = leftovers(after, opts);
    const fits = !limit || best.length <= limit;
    result = h("div", { class: `safe-result ${left.length || !fits ? "warn" : "ok"}` },
      icon(left.length || !fits ? "alert" : "check", 20),
      h("div", {},
        h("strong", {}, t("Saved {name} ({1})", { name, "1": formatBytes(best.length) })),
        h("div", {}, left.length ? t("Checked again. Still in it: {0}. Untick nothing above, or use Redact on what is left.", { "0": left.join(", ") }) : t("Checked again: nothing hidden left.")),
        fits ? null : h("div", {}, t("It could not get under {limit} MB: this is the smallest it gets without making the text hard to read.", { limit: opts.limit })),
        open ? h("button", { type: "button", class: "link-btn", onclick: () => open(new File([best], name, { type: "application/pdf" })) }, t("Open the clean copy to look at it")) : null));
    render();
    body.scrollTop = 0;
  }

  check();
}
