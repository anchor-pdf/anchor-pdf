// SPDX-License-Identifier: AGPL-3.0-or-later
// Write a document: a simple editor whose text becomes an accessible PDF, made on the device by Typst
// (typst.js). Headings, paragraphs, bold, italic, underline, lists, quotes, links, tables (the first row
// is the header), pictures with a description, page breaks. The title and the language go into the PDF,
// as screen readers need them; the PDF declares PDF/UA-1, and PDF/A-2a too when asked for.
// The draft is kept on this device as you type (localStorage), pictures included when they fit.

import { t, lang, LANGS, LOCALES } from "./i18n.js";
import { h, icon, toast } from "./util.js";
import { typstPdf, typstEngine } from "./typst.js";

const KEY = "anchor-pdf:writer";
const FONTS = [["Carlito", "Sans serif (Carlito)"], ["Caladea", "Serif (Caladea)"]];
const SIZES = [10, 11, 12, 14];
const PAPERS = [["a4", "A4"], ["us-letter", "Letter (US)"]];
const STYLES = [["p", "Normal text"], ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3"], ["blockquote", "Quote"]];

/* ---------- what the PDF is made from ---------- */

// The layout. The text arrives as data (/doc.json), so nothing typed can act as Typst markup.
const TEMPLATE = String.raw`#let d = json("/doc.json")
#set document(title: d.title, author: if d.author == "" { () } else { d.author })
#set text(font: d.font, size: d.size * 1pt, lang: d.lang)
#set page(paper: d.paper, margin: (x: 25mm, y: 25mm), numbering: if d.numbers { "1/1" } else { none })
#set par(leading: 0.62em, spacing: 1em)
#show heading: set block(above: 1.3em, below: 0.65em)
#show heading.where(level: 1): set text(size: 1.75em)
#show heading.where(level: 2): set text(size: 1.35em)
#show heading.where(level: 3): set text(size: 1.12em)
#set table(inset: 6pt, stroke: 0.5pt + luma(150))
#show table.cell.where(y: 0): set text(weight: "bold")
#set quote(block: true)

#let inl(xs) = {
  for x in xs {
    if x.at("br", default: false) { linebreak() } else {
      let c = [#x.x]
      if x.at("b", default: false) { c = strong(c) }
      if x.at("i", default: false) { c = emph(c) }
      if x.at("u", default: false) { c = underline(c) }
      if x.at("a", default: "") != "" { c = link(x.a, c) }
      c
    }
  }
}

#let blocks(bs) = {
  for b in bs {
    if b.t == "h" { heading(level: b.l, inl(b.c)) }
    else if b.t == "p" {
      let p = par(inl(b.c))
      let al = b.at("al", default: "")
      if al == "center" { align(center, p) } else if al == "right" { align(right, p) } else { p }
    }
    else if b.t == "gap" { v(0.6em) }
    else if b.t == "ul" or b.t == "ol" {
      let items = b.items.map(it => {
        for (k, x) in it.enumerate() { if k == 0 and x.t == "p" { inl(x.c) } else { blocks((x,)) } }
      })
      if b.t == "ul" { list(..items) } else { enum(..items) }
    }
    else if b.t == "q" { quote(blocks(b.c)) }
    else if b.t == "table" {
      table(columns: (1fr,) * b.cols, table.header(..b.head.map(c => inl(c))), ..b.rows.map(r => r.map(c => inl(c))).flatten())
    }
    else if b.t == "img" {
      let pic = if b.alt == none { pdf.artifact(image(b.src, width: b.w * 100%)) } else { image(b.src, alt: b.alt, width: b.w * 100%) }
      align(center, pic)
    }
    else if b.t == "pb" { pagebreak(weak: true) }
  }
}

#blocks(d.blocks)
`;

const hasText = (runs) => runs.some((r) => r.x && r.x.trim());
const BLOCK = new Set(["P", "DIV", "UL", "OL", "TABLE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "HR"]);
const alignOf = (el) => {
  const a = (el.style.textAlign || el.getAttribute("align") || "").toLowerCase();
  return a === "center" || a === "right" ? a : "";
};

// The editor's content as blocks and inline runs, and the pictures as files. Heading levels never skip
// (Heading 1, then Heading 3 becomes Heading 2), because screen readers and PDF/UA expect that.
export function documentData(root) {
  const files = {};
  let pictures = 0;
  let last = 0;
  function inlines(el) {
    const out = [];
    const walk = (n, f) => {
      if (n.nodeType === 3) {
        const x = n.nodeValue.replace(/[\s ]+/g, " ");
        if (x) out.push({ x, ...f });
        return;
      }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (tag === "BR") return void out.push({ br: true });
      if (tag === "IMG" || tag === "UL" || tag === "OL" || tag === "TABLE") return;
      const g = { ...f };
      if (tag === "B" || tag === "STRONG") g.b = true;
      if (tag === "I" || tag === "EM") g.i = true;
      if (tag === "U") g.u = true;
      if (tag === "A" && /^(https?:|mailto:)/i.test(n.getAttribute("href") || "")) g.a = n.getAttribute("href");
      for (const c of n.childNodes) walk(c, g);
    };
    for (const c of el.childNodes) walk(c, {});
    while (out.length && out[out.length - 1].br) out.pop();
    if (out.length && out[0].x) out[0].x = out[0].x.replace(/^ +/, "");
    if (out.length && out[out.length - 1].x) out[out.length - 1].x = out[out.length - 1].x.replace(/ +$/, "");
    return out.filter((r) => r.br || r.x);
  }
  function picture(img) {
    const m = /^data:(image\/(png|jpeg|gif|svg\+xml|webp));base64,(.*)$/.exec(img.getAttribute("src") || "");
    if (!m) return null;
    const ext = { png: "png", jpeg: "jpg", gif: "gif", "svg+xml": "svg", webp: "webp" }[m[2]];
    const path = `/picture-${++pictures}.${ext}`;
    const bin = atob(m[3]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    files[path] = bytes;
    const deco = img.dataset.decorative === "1";
    const w = Math.min(1, Math.max(0.1, Number(img.dataset.width) || 1));
    return { t: "img", src: path, alt: deco ? null : img.getAttribute("alt") || "", w };
  }
  function item(li) {
    const out = [];
    const c = inlines(li);
    if (hasText(c)) out.push({ t: "p", c });
    for (const n of li.children) if (n.tagName === "UL" || n.tagName === "OL") push(n, out, true);
    return out.length ? out : [{ t: "p", c: [{ x: " " }] }];
  }
  function push(n, out, nested = false) {
    if (n.nodeType === 3) {
      if (n.nodeValue.trim()) out.push({ t: "p", c: [{ x: n.nodeValue.trim() }] });
      return;
    }
    if (n.nodeType !== 1) return;
    const tag = n.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const c = inlines(n);
      if (!hasText(c)) return;
      const l = Math.min(Math.min(3, Number(tag[1])), last + 1);
      last = l;
      out.push({ t: "h", l, c });
    } else if (tag === "UL" || tag === "OL") {
      const items = [...n.children].filter((li) => li.tagName === "LI").map(item);
      if (items.length) out.push({ t: tag.toLowerCase(), items });
    } else if (tag === "BLOCKQUOTE") {
      const inner = [];
      for (const c of n.childNodes) push(c, inner);
      if (!inner.some((b) => b.t === "p" || b.t === "h")) {
        const c = inlines(n);
        if (hasText(c)) inner.splice(0, inner.length, { t: "p", c });
      }
      if (inner.length) out.push({ t: "q", c: inner });
    } else if (tag === "TABLE") {
      let rows = [...n.querySelectorAll("tr")].map((tr) => [...tr.children].filter((c) => /^T[HD]$/.test(c.tagName)).map((c) => inlines(c)));
      rows = rows.filter((r) => r.length);
      if (!rows.length) return;
      const cols = Math.max(...rows.map((r) => r.length));
      rows = rows.map((r) => r.concat(Array.from({ length: cols - r.length }, () => [])));
      out.push({ t: "table", cols, head: rows[0], rows: rows.slice(1) });
    } else if (tag === "HR") {
      out.push({ t: "pb" });
    } else if (tag === "IMG") {
      const p = picture(n);
      if (p) out.push(p);
    } else if ([...n.children].some((c) => BLOCK.has(c.tagName))) {
      // a paragraph that holds blocks (a list typed inside a paragraph): its text in pieces, the blocks in between
      let run = document.createElement("p");
      run.style.textAlign = n.style.textAlign;
      const flush = () => { if (run.childNodes.length) push(run, out, true); run = document.createElement("p"); run.style.textAlign = n.style.textAlign; };
      for (const c of [...n.childNodes]) {
        if (c.nodeType === 1 && BLOCK.has(c.tagName)) { flush(); push(c, out, nested); } else run.append(c.cloneNode(true));
      }
      flush();
    } else {
      // a paragraph (or anything else that holds text); pictures inside it come after the text
      const c = inlines(n);
      if (hasText(c)) out.push({ t: "p", c, al: alignOf(n) });
      else if (!nested && !n.querySelector("img")) out.push({ t: "gap" });
      for (const img of n.querySelectorAll("img")) {
        const p = picture(img);
        if (p) out.push(p);
      }
    }
  }
  const blocks = [];
  for (const n of root.childNodes) push(n, blocks);
  while (blocks.length && blocks[blocks.length - 1].t === "gap") blocks.pop();
  while (blocks.length && blocks[0].t === "gap") blocks.shift();
  return { blocks, files };
}

export async function writerPdf(root, s) {
  const { blocks, files } = documentData(root);
  const data = { title: s.title.trim(), author: s.author.trim(), lang: s.lang, font: s.font, size: s.size, paper: s.paper, numbers: s.numbers, blocks };
  const all = { "/doc.json": new TextEncoder().encode(JSON.stringify(data)), ...files };
  await typstEngine();
  try {
    return { pdf: await typstPdf(TEMPLATE, all, s.archive ? "a-2a,ua-1" : "ua-1"), note: "" };
  } catch (e) {
    // text the font cannot show, or anything else the standards forbid: still a tagged PDF
    return { pdf: await typstPdf(TEMPLATE, all, ""), note: String(e.message || e).split("\n")[0] };
  }
}

/* ---------- pasting: only what the PDF can carry ---------- */

const KEEP = new Set(["P", "H1", "H2", "H3", "UL", "OL", "LI", "BLOCKQUOTE", "STRONG", "EM", "U", "A", "BR", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD"]);
const DROP = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "TITLE", "META", "LINK", "HEAD", "CANVAS", "VIDEO", "AUDIO", "SELECT", "TEXTAREA", "INPUT", "BUTTON"]);
const RENAME = { B: "STRONG", I: "EM", H4: "H3", H5: "H3", H6: "H3", DIV: "P", SECTION: "P", ARTICLE: "P", HEADER: "P", FOOTER: "P" };

// Word copies a list as paragraphs with mso-list in their style, the bullet or number as text in a span marked
// mso-list:Ignore: they become a real list again (numbered when the marker is 1. a) iv. and so on)
function wordLists(root) {
  for (const p of [...root.querySelectorAll("p")].filter((x) => /mso-list:\s*l\d+/i.test(x.getAttribute("style") || ""))) {
    let marker = "";
    for (const sp of [...p.querySelectorAll("span")]) {
      if (!p.contains(sp) || !/mso-list:\s*ignore/i.test(sp.getAttribute("style") || "")) continue;
      marker ||= sp.textContent.replace(/[\s\u00a0]+/g, "");
      sp.remove();
    }
    const kind = /^(\d+|[a-z]|[ivxlc]+)[.)]$/i.test(marker) ? "OL" : "UL";
    const prev = p.previousElementSibling;
    let list = prev && prev.tagName === kind && prev.dataset.word === "1" ? prev : null;
    if (!list) { list = document.createElement(kind); list.dataset.word = "1"; p.before(list); }
    const li = document.createElement("li");
    li.append(...p.childNodes);
    list.append(li);
    p.remove();
  }
}

export function cleanHtml(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  wordLists(tpl.content);
  const out = document.createDocumentFragment();
  const copy = (n, into) => {
    if (n.nodeType === 3) return void into.append(n.nodeValue);
    if (n.nodeType !== 1 || DROP.has(n.tagName.toUpperCase())) return;
    let tag = RENAME[n.tagName] || n.tagName;
    const st = n.getAttribute("style") || "";
    // Word and Google Docs mark bold and italic with styles, and wrap everything in <b style="font-weight:normal">
    if (tag === "STRONG" && /font-weight:\s*(normal|[1-4]00)\b/i.test(st)) tag = "SPAN";
    if (tag === "SPAN") {
      let target = into;
      if (/font-weight:\s*(bold|[6-9]00)\b/i.test(st)) { const b = document.createElement("strong"); target.append(b); target = b; }
      if (/font-style:\s*italic/i.test(st)) { const i = document.createElement("em"); target.append(i); target = i; }
      for (const c of n.childNodes) copy(c, target);
      return;
    }
    if (!KEEP.has(tag)) {
      for (const c of n.childNodes) copy(c, into);
      return;
    }
    const el = document.createElement(tag);
    if (tag === "A") {
      const href = n.getAttribute("href") || "";
      if (/^(https?:|mailto:)/i.test(href)) el.setAttribute("href", href);
    }
    if (tag === "P" || /^H[123]$/.test(tag)) {
      const a = (n.style?.textAlign || "").toLowerCase();
      if (a === "center" || a === "right") el.style.textAlign = a;
    }
    for (const c of n.childNodes) copy(c, el);
    into.append(el);
  };
  for (const c of tpl.content.childNodes) copy(c, out);
  const box = document.createElement("div");
  box.append(out);
  if ([...box.children].some((c) => BLOCK.has(c.tagName))) {
    let p = null;
    for (const n of [...box.childNodes]) {
      if (n.nodeType === 1 && (BLOCK.has(n.tagName) || n.tagName === "LI")) { p = null; continue; }
      if (n.nodeType === 3 && !n.nodeValue.trim() && !p) { n.remove(); continue; }
      if (!p) { p = document.createElement("p"); n.before(p); }
      p.append(n);
    }
  }
  return box.innerHTML;
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------- templates ---------- */

function letterHtml(language) {
  const date = new Intl.DateTimeFormat(LOCALES[language] || language, { day: "numeric", month: "long", year: "numeric" }).format(new Date());
  const p = (...lines) => `<p>${lines.map(esc).join("<br>")}</p>`;
  return p(t("Your name"), t("Street and number"), t("Postcode and town"))
    + `<p style="text-align: right">${esc(t("Town"))}, ${esc(date)}</p>`
    + p(t("Name of the recipient"), t("Street and number"), t("Postcode and town"))
    + `<p><strong>${esc(t("Subject"))}</strong></p>`
    + p(t("Dear Sir or Madam,")) + p(t("Write your letter here.")) + p(t("Kind regards,")) + p(t("Your name"));
}

/* ---------- the writer ---------- */

let dlg = null;

function loadDraft() {
  try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; }
}

// hooks.open(file, note): opens the PDF in a new tab; note says why it is not PDF/UA when it could not be.
export function openWriter(hooks) {
  if (dlg) {
    if (!dlg.open) dlg.showModal();
    return dlg;
  }
  const draft = loadDraft() || {};
  const s = { title: "", lang: lang || "en", author: "", font: "Carlito", size: 11, paper: "a4", numbers: true, archive: false, ...(draft.settings || {}) };
  const editor = h("div", { class: "wr-page", contenteditable: "true", tabindex: "0", role: "textbox", "aria-multiline": "true", "aria-label": t("Document text"), spellcheck: "true" });
  editor.innerHTML = draft.html ? cleanHtmlKeepPictures(draft.html) : "<p><br></p>";
  let saveTimer = 0;
  let warnedFull = false;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify({ html: editor.innerHTML, settings: s, at: Date.now() }));
      } catch {
        try { localStorage.setItem(KEY, JSON.stringify({ html: withoutPictures(editor.innerHTML), settings: s, at: Date.now() })); } catch { /* nothing kept */ }
        if (!warnedFull) { warnedFull = true; toast(t("The pictures are too big to keep in the draft. The text is kept."), "info", 7000); }
      }
    }, 500);
  };
  const look = () => {
    editor.style.fontFamily = `${s.font}, ${s.font === "Caladea" ? "Cambria, Georgia, serif" : "Calibri, Arial, sans-serif"}`;
    editor.style.fontSize = `${s.size}pt`;
    editor.lang = s.lang;
    editor.classList.toggle("letter", s.paper === "us-letter");
  };
  look();

  // ---- the place in the text is remembered, so a button acts where you were typing
  let lastRange = null;
  const remember = () => {
    const sel = document.getSelection();
    if (sel.rangeCount && editor.contains(sel.anchorNode)) lastRange = sel.getRangeAt(0).cloneRange();
  };
  // the selection as it is now when it is still in the page (a menu in the ribbon leaves it there), else the remembered one
  const restore = () => {
    const sel = document.getSelection();
    const now = sel.rangeCount && editor.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    editor.focus();
    const r = now || (lastRange && editor.contains(lastRange.startContainer) ? lastRange : null);
    if (!r) return;
    sel.removeAllRanges();
    sel.addRange(r);
  };
  const pressed = [];
  const run = (name, value = null) => {
    restore();
    document.execCommand(name, false, value);
    remember();
    sync();
    save();
  };
  // mousedown would take the focus (and the place in the text) away from the page
  const keepFocus = (e) => e.preventDefault();
  const tbtn = (ic, label, onclick, state = null) => {
    const b = h("button", { type: "button", class: "ghost icon", title: label, "aria-label": label, onclick, onmousedown: keepFocus }, icon(ic, 18));
    if (state) { b.setAttribute("aria-pressed", "false"); pressed.push([b, state]); }
    return b;
  };
  // a large ribbon button: the icon above its name
  const big = (ic, label, onclick) => h("button", { type: "button", class: "ghost wr-big", onclick, onmousedown: keepFocus }, icon(ic, 22), h("span", {}, label));
  // a ribbon group: its tools, with the group's name under them (as in Word), and named for screen readers
  const group = (id, label, cls, ...body) => h("div", { class: `wr-grp ${cls}`, role: "group", "aria-labelledby": `wrg-${id}` },
    h("div", { class: "wr-grp-body" }, ...body), h("div", { class: "wr-grp-label", id: `wrg-${id}` }, label));
  const row = (...kids) => h("div", { class: "wr-row" }, ...kids);

  // ---- the document's settings, kept in the draft
  const set = (k) => (e) => { s[k] = e.target.type === "checkbox" ? e.target.checked : e.target.type === "number" || k === "size" ? Number(e.target.value) : e.target.value; look(); save(); };
  const titleIn = h("input", { type: "text", id: "wrTitle", class: "wr-title", value: s.title, required: true, autocomplete: "off", spellcheck: "true",
    placeholder: t("Title of the document"), "aria-label": t("Title of the document"), title: t("Screen readers announce it, and it becomes the file name."), oninput: set("title") });

  // ---- the ribbon
  const tiles = STYLES.map(([v, label]) => h("button", { type: "button", class: `wr-tile wr-tile-${v}`, "data-style": v, "aria-pressed": "false",
    onclick: () => run("formatBlock", v), onmousedown: keepFocus }, h("span", {}, t(label))));
  const picInput = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/svg+xml", hidden: true, onchange: () => { const f = picInput.files[0]; picInput.value = ""; if (f) addPicture(f); } });
  const wholeDoc = t("The whole document uses this font and size");
  const ribbon = h("div", { class: "wr-ribbon" },
    group("new", t("New"), "wr-flat",
      big("blank", t("Blank page"), () => start("<p><br></p>")),
      big("mail", t("Letter"), () => start(letterHtml(s.lang)))),
    group("font", t("Font"), "",
      row(h("select", { class: "wr-font", "aria-label": t("Font"), title: wholeDoc, style: { fontFamily: `${s.font}, sans-serif` },
          onchange: (e) => { set("font")(e); e.target.style.fontFamily = `${s.font}, sans-serif`; } },
          FONTS.map(([v, l]) => h("option", { value: v, title: t(l), style: { fontFamily: `${v}, sans-serif` }, selected: v === s.font || null }, v))),
        h("select", { class: "wr-size", "aria-label": t("Text size"), title: wholeDoc, onchange: set("size") }, SIZES.map((v) => h("option", { value: v, selected: v === s.size || null }, `${v} pt`)))),
      row(tbtn("bold", t("Bold (Ctrl+B)"), () => run("bold"), "bold"),
        tbtn("italic", t("Italic (Ctrl+I)"), () => run("italic"), "italic"),
        tbtn("underline", t("Underline (Ctrl+U)"), () => run("underline"), "underline"))),
    group("par", t("Paragraph"), "",
      row(tbtn("listul", t("Bulleted list"), () => run("insertUnorderedList"), "insertUnorderedList"),
        tbtn("listol", t("Numbered list"), () => run("insertOrderedList"), "insertOrderedList")),
      row(tbtn("alignl", t("Align left"), () => run("justifyLeft"), "justifyLeft"),
        tbtn("alignc", t("Center"), () => run("justifyCenter"), "justifyCenter"),
        tbtn("alignr", t("Align right"), () => run("justifyRight"), "justifyRight"))),
    group("styles", t("Styles"), "wr-flat", h("div", { class: "wr-tiles" }, ...tiles)),
    group("insert", t("Insert"), "wr-flat",
      big("table", t("Table"), addTable),
      big("image", t("Picture"), () => picInput.click()),
      big("link", t("Link"), addLink),
      big("pagebreak", t("Page break"), () => { restore(); outOfTable(); remember(); run("insertHTML", '<hr class="wr-break"><p><br></p>'); }),
      picInput),
    group("page", t("Page"), "",
      row(h("select", { class: "wr-paper", "aria-label": t("Paper"), title: t("Paper"), onchange: set("paper") }, PAPERS.map(([v, l]) => h("option", { value: v, selected: v === s.paper || null }, t(l))))),
      row(h("label", { class: "check", title: t("Page numbers (1/10)") }, h("input", { type: "checkbox", class: "wr-numbers", checked: s.numbers || null, onchange: set("numbers") }), t("Page numbers")))),
    group("doc", t("Document"), "",
      row(h("select", { class: "wr-lang", "aria-label": t("Language of the text"), title: t("Language of the text"), onchange: set("lang") }, LANGS.map(([code, name]) => h("option", { value: code, selected: code === s.lang || null }, name))),
        h("input", { type: "text", class: "wr-author", value: s.author, autocomplete: "name", placeholder: t("Author (optional)"), "aria-label": t("Author (optional)"), oninput: set("author") })),
      row(h("label", { class: "check", title: t("Also fit for archiving (PDF/A)") }, h("input", { type: "checkbox", class: "wr-archive", checked: s.archive || null, onchange: set("archive") }), t("Archive (PDF/A)")))));

  function sync() {
    for (const [b, st] of pressed) {
      let on = false;
      try { on = document.queryCommandState(st); } catch { /* not supported */ }
      b.setAttribute("aria-pressed", String(on));
    }
    let block = "";
    try { block = String(document.queryCommandValue("formatBlock") || "").toLowerCase().replace(/[<>]/g, ""); } catch { /* not supported */ }
    const cur = STYLES.some(([v]) => v === block) ? block : "p";
    for (const b of tiles) b.setAttribute("aria-pressed", String(b.dataset.style === cur));
  }
  const onSel = () => { if (dlg?.open && editor.contains(document.getSelection()?.anchorNode)) { remember(); sync(); } };
  document.addEventListener("selectionchange", onSel);

  // ---- things that ask a question first: a small form under the ribbon
  const ask = h("div", { class: "wr-ask", hidden: true });
  let savedRange = null;
  const keepSelection = () => { remember(); savedRange = lastRange ? lastRange.cloneRange() : null; };
  const restoreSelection = () => {
    editor.focus();
    const sel = document.getSelection();
    sel.removeAllRanges();
    if (savedRange) sel.addRange(savedRange);
    else { const r = document.createRange(); r.selectNodeContents(editor); r.collapse(false); sel.addRange(r); }
  };
  // pictures, tables and page breaks go after a table, not into one of its cells
  const outOfTable = () => {
    const sel = document.getSelection();
    const table = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest("table");
    if (!table || !editor.contains(table)) return;
    let next = table.nextElementSibling;
    if (!next || next.tagName !== "P") { next = document.createElement("p"); next.append(document.createElement("br")); table.after(next); }
    const r = document.createRange();
    r.setStart(next, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  };
  function question(fields, okLabel, onOk) {
    keepSelection();
    const form = h("form", { class: "wr-form", onsubmit: (e) => { e.preventDefault(); const ok = onOk(form); if (ok !== false) { ask.hidden = true; ask.replaceChildren(); } } },
      ...fields, h("button", { type: "submit", class: "primary" }, okLabel),
      h("button", { type: "button", class: "ghost", onclick: () => { ask.hidden = true; ask.replaceChildren(); restoreSelection(); } }, t("Cancel")));
    ask.replaceChildren(form);
    ask.hidden = false;
    form.querySelector("input")?.focus();
  }
  const field = (label, input) => h("label", { class: "wr-field" }, h("span", {}, label), input);

  function addLink() {
    const url = h("input", { type: "text", inputmode: "url", name: "url", required: true, placeholder: "https://", autocomplete: "off", spellcheck: "false" });
    question([field(t("Link address"), url)], t("Add the link"), () => {
      let href = url.value.trim();
      if (!/^(https?:|mailto:)/i.test(href)) href = /@/.test(href) && !/\//.test(href) ? "mailto:" + href : "https://" + href;
      restoreSelection();
      if (document.getSelection().isCollapsed) document.execCommand("insertHTML", false, `<a href="${esc(href)}">${esc(href.replace(/^mailto:/, ""))}</a>`);
      else document.execCommand("createLink", false, href);
      save();
    });
  }
  function addTable() {
    const rows = h("input", { type: "number", name: "rows", min: 2, max: 40, value: 3, required: true });
    const cols = h("input", { type: "number", name: "cols", min: 1, max: 8, value: 3, required: true });
    question([field(t("Rows (the first one is the header)"), rows), field(t("Columns"), cols)], t("Add the table"), () => {
      const r = Math.max(2, Math.min(40, Number(rows.value) || 3));
      const c = Math.max(1, Math.min(8, Number(cols.value) || 3));
      const head = `<tr>${Array.from({ length: c }, (_, i) => `<th>${esc(t("Column {n}", { n: i + 1 }))}</th>`).join("")}</tr>`;
      const body = Array.from({ length: r - 1 }, () => `<tr>${"<td><br></td>".repeat(c)}</tr>`).join("");
      restoreSelection();
      outOfTable();
      document.execCommand("insertHTML", false, `<table class="wr-table"><thead>${head}</thead><tbody>${body}</tbody></table><p><br></p>`);
      // the place in the text moves into the new table's first heading, its text selected, ready to be typed over
      const sel = document.getSelection();
      let table = null;
      for (const x of editor.querySelectorAll("table")) if (sel.anchorNode && x.compareDocumentPosition(sel.anchorNode) & Node.DOCUMENT_POSITION_FOLLOWING) table = x;
      const th = table?.querySelector("th");
      if (th) { const r = document.createRange(); r.selectNodeContents(th); sel.removeAllRanges(); sel.addRange(r); }
      remember();
      save();
    });
  }
  async function addPicture(file) {
    let url;
    try { url = await pictureUrl(file); } catch { return toast(t("This picture could not be read."), "error"); }
    const alt = h("input", { type: "text", name: "alt", autocomplete: "off" });
    const deco = h("input", { type: "checkbox", name: "deco", onchange: () => { alt.disabled = deco.checked; alt.required = !deco.checked; } });
    alt.required = true;
    const width = h("select", { name: "w" }, [["1", "100%"], ["0.75", "75%"], ["0.5", "50%"], ["0.3", "30%"]].map(([v, l]) => h("option", { value: v }, l)));
    question([
      field(t("Describe the picture for people who cannot see it"), alt),
      h("label", { class: "check" }, deco, t("Only decoration: screen readers skip it")),
      field(t("Width"), width),
    ], t("Add the picture"), () => {
      if (!deco.checked && !alt.value.trim()) { alt.focus(); return false; }
      restoreSelection();
      outOfTable();
      const img = `<img src="${url}" alt="${esc(deco.checked ? "" : alt.value.trim())}" data-width="${width.value}"${deco.checked ? ' data-decorative="1"' : ""}>`;
      document.execCommand("insertHTML", false, `<p>${img}</p><p><br></p>`);
      save();
    });
  }

  // ---- pasting and typing
  editor.addEventListener("paste", (e) => {
    const html = e.clipboardData?.getData("text/html");
    const text = e.clipboardData?.getData("text/plain");
    if (!html && !text) return;
    e.preventDefault();
    if (html) document.execCommand("insertHTML", false, cleanHtml(html));
    else document.execCommand("insertHTML", false, text.split(/\r?\n\r?\n/).map((p) => `<p>${esc(p).replace(/\r?\n/g, "<br>")}</p>`).join(""));
    save();
  });
  editor.addEventListener("input", () => { remember(); save(); });
  editor.addEventListener("keyup", sync);
  editor.addEventListener("mouseup", sync);

  function start(html) {
    const go = () => { editor.innerHTML = html; editor.focus(); save(); };
    const empty = !editor.textContent.trim() && !editor.querySelector("img, table");
    if (empty) return go();
    question([h("span", { class: "wr-q" }, t("Replace the text you wrote?"))], t("Replace"), () => { go(); });
  }

  // ---- making the PDF
  const makeBtn = h("button", { type: "button", class: "primary wr-make", onclick: make }, icon("pdf", 18), h("span", {}, t("Make the PDF")));
  async function make() {
    if (!s.title.trim()) {
      titleIn.focus();
      return toast(t("Give the document a title first: screen readers announce it, and it becomes the file name."), "error", 7000);
    }
    if (!editor.textContent.trim() && !editor.querySelector("img, table")) return toast(t("Write something first."), "info");
    makeBtn.disabled = true;
    const label = makeBtn.lastChild;
    label.textContent = t("Making the PDF…");
    try {
      const { pdf, note } = await writerPdf(editor, s);
      save();
      dlg.close();
      await hooks.open(new File([pdf], fileName(s.title), { type: "application/pdf" }), note);
    } catch (e) {
      console.error(e);
      toast(t("The PDF could not be made: {error}", { error: String(e.message || e).split("\n")[0] }), "error", 9000);
    } finally {
      makeBtn.disabled = false;
      label.textContent = t("Make the PDF");
    }
  }

  // ---- the title bar: back, the document's title, where it is kept, undo and redo, make the PDF
  dlg = h("dialog", { class: "writer", "aria-label": t("Write a document") },
    h("header", { class: "wr-head" },
      h("button", { type: "button", class: "ghost wr-back", title: t("Back"), "aria-label": t("Back"), onclick: () => dlg.close() }, icon("prev", 18), h("span", {}, t("Back"))),
      titleIn,
      h("span", { class: "wr-kept" }, icon("check", 14), t("Kept on this device")),
      h("span", { class: "grow" }),
      tbtn("undo", t("Undo"), () => run("undo")),
      tbtn("redo", t("Redo"), () => run("redo")),
      makeBtn),
    ribbon, ask,
    h("div", { class: "wr-body" }, h("div", { class: "wr-scroll" }, editor)));
  dlg.addEventListener("close", () => { save(); });
  document.body.append(dlg);
  dlg.showModal();
  editor.focus();
  sync();
  return dlg;
}

export function fileName(title) {
  return (title.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").slice(0, 120) || "Document") + ".pdf";
}

// a picture from a file: large photos are scaled to at most 2000 pixels, everything ends as PNG or JPEG
async function pictureUrl(file) {
  if (file.type === "image/svg+xml") return readAsDataUrl(file);
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  const jpeg = file.type === "image/jpeg";
  return c.toDataURL(jpeg ? "image/jpeg" : "image/png", 0.9);
}
function readAsDataUrl(file) {
  return new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = fail; r.readAsDataURL(file); });
}
function withoutPictures(html) {
  return html.replace(/<img\b[^>]*>/gi, "");
}
// a draft from this device: clean it the same way as pasted text, but keep its pictures
function cleanHtmlKeepPictures(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const pics = [];
  for (const img of tpl.content.querySelectorAll("img")) {
    const ok = /^data:image\/(png|jpeg|gif|svg\+xml|webp);base64,/.test(img.getAttribute("src") || "");
    const mark = document.createElement("span");
    mark.textContent = `\ue000pic${pics.length}\ue000`;
    if (ok) pics.push(`<img src="${img.getAttribute("src")}" alt="${esc(img.getAttribute("alt") || "")}" data-width="${esc(img.dataset.width || "1")}"${img.dataset.decorative === "1" ? ' data-decorative="1"' : ""}>`);
    img.replaceWith(ok ? mark : "");
  }
  for (const hr of tpl.content.querySelectorAll("hr")) { const p = document.createElement("span"); p.textContent = "\ue000hr\ue000"; hr.replaceWith(p); }
  return cleanHtml(tpl.innerHTML)
    .replace(/\ue000pic(\d+)\ue000/g, (_, i) => pics[Number(i)] || "")
    .replace(/\ue000hr\ue000/g, '<hr class="wr-break">');
}
