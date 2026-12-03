// SPDX-License-Identifier: AGPL-3.0-or-later
// Tools for the document as a whole: a background behind the pages, files attached to the PDF, limits on what
// others may do with it, a password on many files at once, the pictures as files of their own, and replacing pages.
import { t, tn } from "./i18n.js";
import { state, emit, images, setPages, newKey } from "./state.js";
import { call } from "./rpc.js";
import { $, h, icon, toast, openDialog, saveFile, formatBytes, baseName, uid, readFile, kindOf, normalizeImage, clamp } from "./util.js";
import { addPainter, viewOf } from "./viewer.js";
import { busy } from "./dialogs.js";

const pickFiles = ({ accept = "", multiple = false } = {}) => new Promise((resolve) => {
  const input = h("input", { type: "file", accept, multiple: multiple || null, style: { display: "none" } });
  input.addEventListener("change", () => { resolve([...input.files]); input.remove(); });
  input.addEventListener("cancel", () => { resolve([]); input.remove(); });
  document.body.append(input);
  input.click();
});

/* ---------- page background ---------- */

// On screen the background sits under the page picture, which is blended onto it with "multiply": white paper
// takes the background's colour while text and pictures stay as they are, as a background behind them looks.
addPainter(({ key }) => {
  const el = viewOf(key);
  if (!el) return;
  const bg = state.settings.background;
  const show = bg && (bg.color || bg.image) && (bg.pages !== "this" || bg.key === key);
  let under = el.querySelector(":scope > .bg-under");
  if (!show) { under?.remove(); el.classList.remove("has-bg"); return; }
  if (!under) { under = h("div", { class: "bg-under", "aria-hidden": "true" }); el.prepend(under); }
  el.classList.add("has-bg");
  const img = bg.image ? images.get(bg.image) : null;
  Object.assign(under.style, {
    opacity: String(bg.opacity ?? 1),
    backgroundColor: img ? "transparent" : bg.color,
    backgroundImage: img ? `url("${img.url}")` : "none",
    backgroundSize: bg.fit === "cover" ? "cover" : "contain",
  });
});

export function backgroundPanel() {
  const cur = state.settings.background;
  const original = cur ? { ...cur } : null;
  const here = state.pages[state.currentPage]?.key;
  const s = { color: "#fdf6e3", image: null, opacity: 1, fit: "contain", pages: "all", key: here, ...(cur || {}) };
  if (!cur) s.key = here;
  const preview = () => { state.settings.background = { ...s }; emit("settings"); };
  const kindColour = h("input", { type: "radio", name: "bgKind", value: "color", checked: !s.image || null });
  const kindPicture = h("input", { type: "radio", name: "bgKind", value: "image", checked: s.image ? true : null });
  const color = h("input", { type: "color", value: s.color || "#fdf6e3", "aria-label": t("Colour") });
  const pictureName = h("span", { class: "muted" }, s.image ? t("Picture chosen") : t("No picture yet"));
  const choose = h("button", { type: "button", class: "secondary" }, icon("image", 18), t("Choose a picture…"));
  const fit = h("select", { "aria-label": t("Size") },
    h("option", { value: "contain", selected: s.fit !== "cover" || null }, t("Whole picture on the page")),
    h("option", { value: "cover", selected: s.fit === "cover" || null }, t("Picture covers the page")));
  const outOp = h("span", {}, `${Math.round((s.opacity ?? 1) * 100)}%`);
  const opacity = h("input", { type: "range", min: "0.05", max: "1", step: "0.05", value: String(s.opacity ?? 1), style: { width: "160px" } });
  const pages = h("select", { "aria-label": t("Pages") },
    h("option", { value: "all", selected: s.pages !== "this" || null }, t("Every page")),
    h("option", { value: "this", selected: s.pages === "this" || null }, t("This page only")));
  const sync = () => {
    const pic = kindPicture.checked;
    color.disabled = pic;
    choose.disabled = !pic;
    fit.disabled = !pic;
  };
  kindColour.addEventListener("change", () => { s.image = null; sync(); preview(); });
  kindPicture.addEventListener("change", () => { sync(); if (!s.image) choose.click(); else preview(); });
  color.addEventListener("input", () => { s.color = color.value; preview(); });
  fit.addEventListener("change", () => { s.fit = fit.value; preview(); });
  opacity.addEventListener("input", () => { s.opacity = Number(opacity.value); outOp.textContent = `${Math.round(s.opacity * 100)}%`; preview(); });
  pages.addEventListener("change", () => { s.pages = pages.value; s.key = state.pages[state.currentPage]?.key; preview(); });
  choose.addEventListener("click", async () => {
    const [f] = await pickFiles({ accept: "image/*" });
    if (!f) { if (!s.image) { kindColour.checked = true; sync(); } return; }
    try {
      let bytes = await readFile(f);
      const kind = kindOf(f, bytes);
      if (kind !== "jpeg" && kind !== "png") bytes = await normalizeImage(bytes, f.type || `image/${kind}`);
      const id = uid();
      const info = await call("registerImage", [id, bytes.slice()]);
      images.set(id, { url: URL.createObjectURL(new Blob([bytes], { type: bytes[0] === 0x89 ? "image/png" : "image/jpeg" })), w: info.w, h: info.h });
      s.image = id;
      pictureName.textContent = f.name;
      preview();
    } catch (err) {
      toast(t("This picture could not be read: ") + err.message, "error");
    }
  });
  sync();
  preview();
  let done = false;
  const { close } = openDialog({
    panel: "background",
    title: t("Page background"),
    body: h("div", { class: "options" },
      h("p", { class: "muted" }, t("A colour or a picture behind the text and pictures of the page.")),
      h("label", { class: "check" }, kindColour, t("A colour")),
      h("div", { class: "row bg-sub" }, h("label", {}, t("Colour"), color)),
      h("label", { class: "check" }, kindPicture, t("A picture")),
      h("div", { class: "row bg-sub" }, choose, pictureName),
      h("div", { class: "row bg-sub" }, h("label", {}, t("Size"), fit)),
      h("div", { class: "row" },
        h("label", {}, h("span", {}, t("Opacity"), " ", outOp), opacity),
        h("label", {}, t("Pages"), pages))),
    actions: [
      cur ? h("button", { type: "button", class: "ghost danger", onclick: () => { state.settings.background = null; state.dirty = true; emit("settings"); done = true; close(); toast(t("The background is removed.")); } }, t("Remove")) : null,
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: () => {
        if (kindPicture.checked && !s.image) return toast(t("Choose a picture first."));
        done = true; state.dirty = true; close(); emit("settings-changed");
        toast(t("The background is added to the file when you download."), "ok");
      } }, cur ? t("Change background") : t("Add background")),
    ].filter(Boolean),
    onClose: () => { if (!done) { state.settings.background = original; emit("settings"); } },
  });
}

/* ---------- restrict editing: what others may do with the file ---------- */

// PDF permission bits (ISO 32000-1, table 22): 3 print, 4 change, 5 copy, 6 comment and fill in, 9 fill in forms,
// 10 copy for accessibility, 11 assemble (insert, rotate, delete pages), 12 print in full quality.
// The reserved bits 7, 8 and 13 to 32 are 1: -3904 is every reserved bit and no permission.
export function permissionValue({ print, copy, changes }) {
  let p = -3904 + 512; // copying for screen readers always stays allowed
  if (print === "high") p += 4 + 2048;
  else if (print === "low") p += 4;
  if (copy) p += 16;
  if (changes === "forms") p += 256;
  else if (changes === "comments") p += 32 + 256;
  else if (changes === "most") p += 8 + 32 + 256 + 1024;
  return p;
}

export function restrictPanel() {
  const cur = state.settings.security;
  const r = { print: "high", copy: false, changes: "forms", ...(cur?.restrict || {}) };
  const print = h("select", {},
    h("option", { value: "high", selected: r.print === "high" || null }, t("Allowed")),
    h("option", { value: "low", selected: r.print === "low" || null }, t("Low quality only")),
    h("option", { value: "none", selected: r.print === "none" || null }, t("Not allowed")));
  const copy = h("input", { type: "checkbox", checked: r.copy || null });
  const changes = h("select", {},
    h("option", { value: "none", selected: r.changes === "none" || null }, t("None")),
    h("option", { value: "forms", selected: r.changes === "forms" || null }, t("Filling in forms and signing")),
    h("option", { value: "comments", selected: r.changes === "comments" || null }, t("Comments, filling in forms and signing")),
    h("option", { value: "most", selected: r.changes === "most" || null }, t("Anything except taking pages out")));
  const p1 = h("input", { type: "password", autocomplete: "new-password", "aria-label": t("Permissions password"), style: { width: "100%" } });
  const p2 = h("input", { type: "password", autocomplete: "new-password", "aria-label": t("Repeat the password"), style: { width: "100%" } });
  const show = h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => { p1.type = p2.type = e.target.checked ? "text" : "password"; } }), t("Show password"));
  const { close } = openDialog({
    panel: "restrict",
    title: t("Restrict editing"),
    body: h("div", { class: "options" },
      cur?.restrict ? h("div", { class: "note-box" }, icon("lock", 16), t(" The downloaded file will carry these limits.")) : null,
      h("p", {}, t("Choose what others may do with the downloaded PDF. It still opens without a password.")),
      h("label", { class: "row" }, h("span", { class: "muted" }, t("Printing")), print),
      h("label", { class: "check" }, copy, t("Copying text and pictures")),
      h("label", { class: "row" }, h("span", { class: "muted" }, t("Changes allowed")), changes),
      h("div", { class: "warn-box" }, t("These limits are a request that most PDF apps follow. Some tools ignore them, so they are no lock on the content. To keep people out, protect the file with a password to open it.")),
      h("label", { class: "row" }, h("span", { class: "muted" }, t("Password to change the limits")), p1),
      h("label", { class: "row" }, h("span", { class: "muted" }, t("Repeat")), p2),
      show),
    actions: [
      cur?.restrict ? h("button", { type: "button", class: "ghost danger", onclick: () => {
        state.settings.security = cur.userPassword ? { userPassword: cur.userPassword, ownerPassword: cur.userPassword } : null;
        state.dirty = true; emit("settings-changed"); close();
        toast(t("The downloaded file will have no limits."));
      } }, icon("unlock", 18), t("Remove the limits")) : null,
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: () => {
        if (p1.value.length < 4) return toast(t("Use at least 4 characters (12 or more is much safer)."));
        if (p1.value !== p2.value) return toast(t("The two passwords are not the same."));
        if (cur?.userPassword && p1.value === cur.userPassword) return toast(t("Use another password than the one to open the file, or the limits do not hold."));
        const restrict = { print: print.value, copy: copy.checked, changes: changes.value };
        state.settings.security = { ...(cur?.userPassword ? { userPassword: cur.userPassword } : {}), ownerPassword: p1.value, permissions: permissionValue(restrict), restrict };
        state.dirty = true;
        emit("settings-changed");
        close();
        toast(t("Limits set. They are applied when you download."), "ok");
      } }, icon("lock", 18), cur?.restrict ? t("Change the limits") : t("Set the limits")),
    ].filter(Boolean),
  });
  setTimeout(() => print.focus(), 30);
}

/* ---------- a password on many files at once ---------- */

export function protectManyDialog() {
  let files = [];
  const list = h("ul", { class: "pm-list" });
  const count = h("p", { class: "muted" }, t("No files chosen yet."));
  const showList = () => {
    list.replaceChildren(...files.map((f) => h("li", {}, icon("pdf", 16), h("span", {}, f.name), h("span", { class: "muted" }, formatBytes(f.size)))));
    count.textContent = files.length ? tn(files.length, "{n} file chosen.", "{n} files chosen.") : t("No files chosen yet.");
  };
  const choose = h("button", { type: "button", class: "secondary", onclick: async () => {
    const picked = await pickFiles({ accept: ".pdf,application/pdf", multiple: true });
    if (picked.length) { files = picked; showList(); }
  } }, icon("open", 18), t("Choose PDFs…"));
  const p1 = h("input", { type: "password", autocomplete: "new-password", "aria-label": t("Password"), style: { width: "100%" } });
  const p2 = h("input", { type: "password", autocomplete: "new-password", "aria-label": t("Repeat the password"), style: { width: "100%" } });
  const show = h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => { p1.type = p2.type = e.target.checked ? "text" : "password"; } }), t("Show password"));
  const { close } = openDialog({
    panel: "protectmany",
    title: t("Password on many files"),
    body: h("div", { class: "options" },
      h("p", {}, t("Locks each PDF with the same password (AES-256). Your files are not changed: you get protected copies, in one zip when there are several.")),
      h("div", {}, choose), count, list,
      h("div", { class: "warn-box" }, t("There is no way to recover a forgotten password, not even for us. Store it somewhere safe.")),
      h("label", { class: "row" }, h("span", { class: "muted" }, t("Password")), p1),
      h("label", { class: "row" }, h("span", { class: "muted" }, t("Repeat")), p2),
      show),
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: async () => {
        if (!files.length) return toast(t("Choose the PDFs first."));
        if (p1.value.length < 4) return toast(t("Use at least 4 characters (12 or more is much safer)."));
        if (p1.value !== p2.value) return toast(t("The two passwords are not the same."));
        const pw = p1.value;
        close();
        await protectMany(files, pw);
      } }, icon("lock", 18), t("Protect and download")),
    ],
  });
}

async function protectMany(files, password) {
  const opened = [], skipped = [];
  try {
    for (const [n, f] of files.entries()) {
      busy(t("Opening {name} ({1} of {length})…", { name: f.name, "1": n + 1, length: files.length }), n / files.length);
      try {
        const bytes = await readFile(f);
        const info = await call("open", [bytes, f.name], { transfer: [bytes.buffer] });
        if (info.needsPassword) { skipped.push(f.name); await call("close", [info.id]); continue; }
        opened.push({ info, name: `${baseName(f.name)} (protected).pdf` });
      } catch { skipped.push(f.name); }
    }
    if (!opened.length) { busy(false); toast(t("None of the files could be protected. Files that already have a password are left alone."), "error", 8000); return; }
    busy(t("Locking {n} files…", { n: opened.length }));
    const security = { userPassword: password, ownerPassword: password };
    const spec = (info) => ({ pages: info.pages.map((p, i) => ({ src: info.id, index: i, key: "k" + i })), objects: {}, compress: "normal", flatten: { forms: false, annots: false }, security });
    if (opened.length === 1) {
      const { bytes } = await call("build", [spec(opened[0].info)]);
      busy(false);
      await saveFile(opened[0].name, bytes);
    } else {
      const zip = await call("buildMany", [opened.map((o) => ({ name: o.name, spec: spec(o.info) }))]);
      busy(false);
      await saveFile(t("Protected PDFs") + ".zip", zip, "application/zip");
    }
    toast(tn(opened.length, "{n} file protected with the password.", "{n} files protected with the password.") + (skipped.length ? " " + t("Left alone (already protected or not readable): {names}", { names: skipped.join(", ") }) : ""), "ok", 8000);
  } catch (err) {
    busy(false);
    toast(t("Could not protect the files: ") + err.message, "error", 8000);
  } finally {
    for (const o of opened) call("close", [o.info.id]).catch(() => {});
  }
}

/* ---------- attachments: files inside the PDF ---------- */

const att = () => (state.settings.attachments ||= { removed: [], added: [] });
const sourcesInUse = () => [...new Set(state.pages.map((p) => p.src))];

export async function currentAttachments() {
  const out = [];
  for (const src of sourcesInUse()) {
    if (!state.sources.get(src)?.attachments) continue;
    let list = [];
    try { list = await call("attachments", [src]); } catch { list = []; }
    for (const a of list) if (!att().removed.includes(`${src}|${a.name}`)) out.push({ ...a, src });
  }
  for (const a of att().added) out.push({ name: a.name, size: a.bytes.length, mime: a.mime, added: a.id });
  return out;
}

export async function attachmentsPanel() {
  const listEl = h("ul", { class: "att-list", "aria-live": "polite" });
  const render = async () => {
    const list = await currentAttachments();
    if (!list.length) {
      listEl.replaceChildren(h("li", { class: "muted att-empty" }, t("No files are attached to this PDF.")));
      return;
    }
    listEl.replaceChildren(...list.map((a) => h("li", { class: "att-item" },
      icon("attach", 18),
      h("span", { class: "att-name" }, a.name, h("small", { class: "muted" }, formatBytes(a.size) + (a.added ? " · " + t("added, not saved yet") : ""))),
      h("button", { type: "button", class: "ghost icon", title: t("Save {name}", { name: a.name }), "aria-label": t("Save {name}", { name: a.name }), onclick: () => saveAttachment(a) }, icon("download", 18)),
      h("button", { type: "button", class: "ghost icon danger", title: t("Remove {name}", { name: a.name }), "aria-label": t("Remove {name}", { name: a.name }), onclick: () => { removeAttachment(a); render(); } }, icon("trash", 18)))));
  };
  const add = h("button", { type: "button", class: "secondary", onclick: async () => {
    const files = await pickFiles({ multiple: true });
    if (!files.length) return;
    for (const f of files) {
      const bytes = await readFile(f);
      att().added.push({ id: uid(), name: f.name, mime: f.type || "application/octet-stream", bytes });
    }
    state.dirty = true;
    emit("settings-changed");
    toast(tn(files.length, "{n} file attached. It is saved in the PDF when you download.", "{n} files attached. They are saved in the PDF when you download."), "ok");
    render();
  } }, icon("plus", 18), t("Attach files…"));
  openDialog({
    panel: "attachments",
    title: t("Attachments"),
    body: h("div", { class: "options" },
      h("p", { class: "muted" }, t("Files carried inside the PDF, such as a spreadsheet with the figures or the original Word file. They travel with the PDF.")),
      h("div", {}, add),
      listEl,
      h("p", { class: "muted" }, t("Attachments are saved as they are. Open them only when you trust where the PDF comes from."))),
    actions: [],
  });
  render();
}

async function saveAttachment(a) {
  try {
    const bytes = a.added ? att().added.find((x) => x.id === a.added).bytes : await call("attachmentData", [a.src, a.name]);
    await saveFile(a.name, bytes, a.mime || "application/octet-stream");
  } catch (err) {
    toast(t("Could not save the attachment: ") + err.message, "error");
  }
}

function removeAttachment(a) {
  if (a.added) att().added = att().added.filter((x) => x.id !== a.added);
  else att().removed.push(`${a.src}|${a.name}`);
  state.dirty = true;
  emit("settings-changed");
  toast(t("{name} is taken out of the PDF when you download.", { name: a.name }));
}

/* ---------- every picture as a file ---------- */

export async function exportImages() {
  const used = sourcesInUse();
  if (!used.length) return;
  try {
    busy(t("Collecting the pictures…"));
    const base = baseName(state.fileName || "document");
    let found = 0;
    for (const src of used) {
      const indexes = [...new Set(state.pages.filter((p) => p.src === src).map((p) => p.index))];
      const res = await call("imagesZip", [src, indexes, used.length > 1 ? `${base}-${src}` : base]);
      if (!res) continue;
      found += res.count;
      busy(false);
      await saveFile(res.name, res.bytes, res.name.endsWith(".zip") ? "application/zip" : res.name.endsWith(".png") ? "image/png" : "image/jpeg");
    }
    busy(false);
    toast(found ? tn(found, "Saved {n} picture.", "Saved {n} pictures.") : t("This PDF has no pictures to save."), found ? "ok" : "info", 7000);
  } catch (err) {
    busy(false);
    toast(t("Could not save the pictures: ") + err.message, "error", 8000);
  }
}

/* ---------- replace pages with pages of another file ---------- */

export async function replacePages() {
  const [f] = await pickFiles({ accept: ".pdf,application/pdf" });
  if (!f) return;
  let info;
  try {
    busy(t("Opening {name}…", { name: f.name }));
    const bytes = await readFile(f);
    info = await call("open", [bytes, f.name], { transfer: [bytes.buffer] });
    busy(false);
  } catch (err) {
    busy(false);
    return toast(t("Could not open ") + f.name, "error");
  }
  if (info.needsPassword) { call("close", [info.id]); return toast(t("This file has a password. Open it in its own tab first, then copy the pages you need."), "error", 8000); }
  info.size = f.size;
  const n = state.pages.length, m = info.pageCount;
  const cur = (state.currentPage || 0) + 1;
  const num = (v, max) => h("input", { type: "number", min: "1", max: String(max), value: String(v), style: { width: "5em" } });
  const from = num(cur, n), to = num(cur, n), a = num(1, m), b = num(1, m);
  let done = false;
  const { close } = openDialog({
    panel: "replacepages",
    title: t("Replace pages"),
    body: h("div", { class: "options" },
      h("p", {}, t("Puts pages of {name} in the place of pages of this document. The pages that go out take what you added on them along; Ctrl+Z brings everything back.", { name: f.name })),
      h("div", { class: "row" }, h("label", {}, t("Replace pages"), from), h("label", {}, t("to"), to), h("span", { class: "muted" }, t("of {n}", { n }))),
      h("div", { class: "row" }, h("label", {}, t("With pages"), a), h("label", {}, t("to"), b), h("span", { class: "muted" }, t("of {n} in {name}", { n: m, name: f.name })))),
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Cancel")),
      h("button", { type: "button", class: "primary", onclick: () => {
        const x = clamp(Number(from.value) || 1, 1, n), y = clamp(Number(to.value) || x, x, n);
        const p = clamp(Number(a.value) || 1, 1, m), q = clamp(Number(b.value) || p, p, m);
        state.sources.set(info.id, info);
        const added = [];
        for (let i = p - 1; i < q; i++) added.push({ key: newKey(), src: info.id, index: i, w: info.pages[i].w, h: info.pages[i].h });
        const pages = [...state.pages];
        pages.splice(x - 1, y - x + 1, ...added);
        setPages(pages, t("Replace pages"));
        done = true;
        close();
        toast(t("Pages {from} to {to} replaced by {count} pages of {name}.", { from: x, to: y, count: added.length, name: f.name }), "ok", 6000);
      } }, t("Replace")),
    ],
    onClose: () => { if (!done) call("close", [info.id]).catch(() => {}); },
  });
}
