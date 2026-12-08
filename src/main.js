// SPDX-License-Identifier: AGPL-3.0-or-later
// Anchor PDF: the app shell. Opens files, switches tools and views, and wires everything up.
import { t, tn, tp, ts, translatePage, LANGS, chosenLang, setLang } from "./i18n.js";
import { state, on, emit, history, newKey, setPages, pageByKey, search, setObjects, editObjects } from "./state.js";
import { call, startWorker } from "./rpc.js";
import { usCustomary } from "./util.js";
import { $, $$, h, icon, toast, readFile, kindOf, jpegOrientation, normalizeImage, clamp, clone, uid, mod, baseName, debounce, openDialog, popupMenu, panelId, closePanel, saveFile, isMac } from "./util.js";
import { initViewer, setZoom, fitZoom, setSpread, setSinglePage, setCoverPage, setReverseView, pairStart, pageStep, scrollToPage, scrollToRect, select, deleteSelected, updateSelected, startEdit, finishEdit, isEditing, cancelPlacing, closePopover, redrawAll, rerenderAll, nightPages, setHideComments, MARK_NAMES, editTextbox, openComment, FIELD_NAMES, finishPolygon, ownFontName } from "./viewer.js";
import { commentsPanel, makeSummary } from "./comments.js";
import { labelFor } from "./numbering.js";
import { FIELD_KINDS, FIELD_ICONS, DATE_FORMATS, fieldQuick, fieldPanel, fieldCount } from "./formfields.js";
import { openCommands, commandsOpen } from "./commands.js";
import { initOrganizer, render as renderOrganizer, thumbs, compactRanges } from "./organize.js";
import { FAMILIES, ensureFont, fontKey } from "./fonts.js";
import {
  busy, downloadDialog, askPassword, signatureDialog, pickImage, pageNumbersDialog, pageLabelsDialog, watermarkDialog, protectDialog,
  compressDialog, convertDialog, splitDialog, aboutDialog, redactSearchConfirm, propertiesPanel, viewerHelpPanel, defaultAppGuide, SOURCE_URL, feedbackUrl, BUILD, SOURCE_OF_BUILD, APP_VERSION,
  quickSave, canPickFiles,
} from "./dialogs.js";
import { ocrDialog } from "./ocr.js";
import { recentEnabled, recentSupported, setRecentEnabled, listRecent, addRecent, removeRecent, clearRecent, reopen, whenText } from "./recent.js";
import { initSidebar, insertBlankAt } from "./sidebar.js";
import { duplicatePages, reversePages, interleaveDialog, cropDialog } from "./pagetools.js";
import { fillControls, fillObjects, stampDialog, copyToAllPages, clearForm, hasForm } from "./fill.js";
import { printDocument } from "./print.js";
import { initCompare, compareDialog, closeCompare, isComparing } from "./compare.js";
import { esignDialog } from "./esign.js";
import { safeDialog } from "./safe.js";
import { openPalette, colourName } from "./palette.js";
import { signaturesPanel, signerNames } from "./sigcheck.js";
import { buildPdf } from "./export.js";
import { parseEInvoice, invoicePdf, invoiceFileName, attachmentBytes, isXmlFile, EInvoiceError } from "./einvoice.js";
import { openWriter } from "./writer.js";
import { importComments, exportComments, mailComments, exportFormData, importFormData, collectAnswers, findFormFields } from "./review.js";
import { backgroundPanel, restrictPanel, protectManyDialog, attachmentsPanel, exportImages, replacePages } from "./doctools.js";
import { toggleTextView, closeTextView, textViewOpen, toggleRulers, rulersOn, toggleLoupe, loupeOn, toggleReadAloud, readingAloud, stopReading, transitionsPanel, playTransition, transitionFor } from "./viewtools.js";
import { addBookmark, bookmarksFromHeadings, bookmarkPerFile } from "./bookmarks.js";
import { initRating, noteUse, afterSave, openRating, canRate } from "./rating.js";
import { initClipboard, snapshot as snapshotArea, copyItem, pasteFromButton, pdfFromClipboard } from "./clipboard.js";
import { linkControls, linksFromAddresses } from "./links.js";
import { pageSizeDialog } from "./pagesize.js";

const app = $("#app");
let pendingIntent = null;
let pendingNewTab = false;
let installPrompt = null;
let desktop = null; // the Claude desktop app's API, when this runs there as an installed app
let desktopInstallState = "unavailable";

/* ======================================================================
   Tools
   ====================================================================== */

// The tools, grouped under plain verbs, each one click away and labelled.
const TOOLS = [
  { id: "select", label: t("Select"), short: ts("Select"), icon: "select", hint: t("Click an item to select it. Drag across text to copy, highlight or redact it. Click a form field to fill it in.") },
  // side: false: in the ribbon and the search box (Ctrl+K), not in the tool bar on the left, which has to fit a 1366 x 768 screen
  { id: "hand", label: t("Hand"), short: ts("Hand"), icon: "hand", side: false, hint: t("Drag to move the page around. Links and form fields still work.") },
  { group: t("Create") },
  // a new document of your own: works with or without a PDF open
  { id: "write", label: t("Write a document"), short: t("Write"), icon: "write", always: true, hint: t("A letter or report, saved as an accessible PDF"), action: () => startWriter() },
  { group: t("Edit") },
  { id: "text", label: t("Add text"), short: ts("Add text"), icon: "text", hint: t("Click on the page where you want to type.") },
  { id: "edittext", label: t("Edit text"), short: ts("Edit text"), icon: "edittext", hint: t("Click a line of the document's own text to change it. Scans and photos need Searchable (OCR) first. The line keeps the document's font when it has every letter you type; otherwise the closest open font is used.") },
  { id: "image", label: t("Picture"), short: ts("Picture"), icon: "image", action: () => pickImage() },
  { id: "whiteout", label: t("White-out"), short: ts("White-out"), icon: "whiteout", hint: t("Drag to cover something with white. It only hides it: for private data use Redact.") },
  { id: "link", label: t("Link"), short: ts("Link"), icon: "link", side: false, hint: t("Drag a box over the words or picture that should be the link, then type a web address or choose a page.") },
  { id: "snapshot", label: t("SnapShot"), short: ts("SnapShot"), icon: "snapshot", side: false, hint: t("Drag over part of the page: it is copied as a picture, ready to paste anywhere.") },
  { group: t("Comment") },
  { id: "highlight", label: t("Highlight"), short: ts("Highlight"), icon: "highlight", hint: t("Drag across text to highlight it. On pictures, drag a box.") },
  { id: "note", label: t("Comment"), short: ts("Comment"), icon: "note", hint: t("Click to stick a comment on the page.") },
  { id: "draw", label: t("Draw"), short: ts("Draw"), icon: "draw", hint: t("Draw with your mouse, pen or finger.") },
  { id: "shapes", label: t("Shapes"), short: ts("Shapes"), icon: "shapes", hint: t("Drag on the page to draw. Hold Shift for straight angles.") },
  { group: t("Sign") },
  { id: "sign", label: t("Sign"), short: ts("Sign"), icon: "sign", action: () => togglePanel("sign", signatureDialog), on: () => panelId() === "sign" },
  { id: "fill", label: t("Fill in"), short: ts("Fill in"), icon: "fillin", hint: t("Click on the page to place a check mark, cross, dot, line, box, today's date, your name or initials.") },
  { id: "fields", label: t("Form fields"), short: ts("Form fields"), icon: "formfield", side: false, hint: t("Drag a box for a field, or click. Then give it a name in the bar above the page.") },
  { id: "stamp", label: t("Stamp"), short: ts("Stamp"), icon: "stamp", side: false, hint: t("Approved, Paid, Received… or your own stamp"), action: () => togglePanel("stamp", stampDialog), on: () => panelId() === "stamp" },
  { id: "esign", label: "eID", hint: t("Sign with your eID card: a legally valid digital signature (Web eID)"), icon: "idcard", action: () => togglePanel("esign", () => esignDialog({ openSigned: (file, handle) => openFiles([file], { handle, newTab: true }) })), on: () => panelId() === "esign" },
  { group: t("Protect") },
  { id: "redact", label: t("Redact"), short: ts("Redact"), icon: "redact", hint: t("Drag over anything private, or select text with the Select tool. It is removed from the file for good when you download.") },
  { id: "protect", label: t("Password"), short: ts("Password"), icon: "lock", action: () => togglePanel("protect", protectDialog), on: () => panelId() === "protect" || Boolean(state.settings.security) },
  { id: "hiddentext", label: t("Hidden text"), short: ts("Hidden text"), icon: "eyeoff", hint: t("Text hidden under black or white boxes is still in the file: find it and remove it for real"), action: () => togglePanel("safe-covered", () => safeDialog({ ...safeHooks(), focus: "covered" })), on: () => panelId() === "safe-covered" },
  { id: "hiddeninfo", label: t("Hidden info"), short: ts("Hidden info"), icon: "fileinfo", hint: t("Author, earlier versions, GPS in photos, scripts and attachments: see them and remove them"), action: () => togglePanel("safe-hidden", () => safeDialog({ ...safeHooks(), focus: "hidden" })), on: () => panelId() === "safe-hidden" },
  { id: "personal", label: t("Personal data"), short: ts("Personal data"), icon: "user", hint: t("Find bank account (IBAN), national ID, card and company numbers, e-mail addresses and phone numbers, and black them out"), action: () => togglePanel("safe-personal", () => safeDialog({ ...safeHooks(), focus: "personal" })), on: () => panelId() === "safe-personal" },
  { group: t("Pages") },
  { id: "pages", label: t("Organize"), short: ts("Organize"), icon: "pages", action: () => setView(state.view === "organize" ? "edit" : "organize"), on: () => state.view === "organize" },
  { id: "numbers", label: t("Numbers"), short: ts("Numbers"), hint: t("Add page numbers"), icon: "numbers", action: () => togglePanel("numbers", pageNumbersDialog), on: () => panelId() === "numbers" || Boolean(state.settings.pageNumbers) },
  { id: "watermark", label: t("Watermark"), short: ts("Watermark"), icon: "watermark", action: () => togglePanel("watermark", watermarkDialog), on: () => panelId() === "watermark" || Boolean(state.settings.watermark?.text) },
  { group: t("Convert") },
  { id: "compress", label: t("Compress"), short: ts("Compress"), icon: "compress", action: () => togglePanel("compress", compressDialog), on: () => panelId() === "compress" },
  { id: "ocr", label: t("OCR"), short: ts("OCR"), hint: t("Make scanned pages searchable (OCR)"), icon: "ocr", action: () => togglePanel("ocr", ocrDialog), on: () => panelId() === "ocr" },
  { id: "convert", label: t("Convert"), short: ts("Convert"), icon: "convert", action: () => togglePanel("convert", () => convertDialog({ onImagesToPdf: () => chooseFiles({ images: true }) })), on: () => panelId() === "convert" },
  { id: "compare", label: t("Compare"), short: ts("Compare"), icon: "compare", action: () => togglePanel("compare", () => compareDialog(compareDocs())), on: () => panelId() === "compare" || state.view === "compare" },
];

// Clicking the button of an open panel closes it again.
function togglePanel(id, open) {
  if (panelId() === id) return closePanel();
  return open();
}

// What a tool should do once a file is open, when it was clicked before there was one.
function intentFor(t) {
  if (t.id === "pages") return { view: "organize" };
  if (t.action) return { after: () => t.action() };
  return { tool: t.id };
}

// Longer names for the wide rail, where the name sits next to the icon.
const WIDE_LABELS = { hiddentext: t("Text hidden under boxes"), hiddeninfo: t("Hidden information"), personal: t("Personal data"),  pages: t("Organize pages"), numbers: t("Page numbers"), esign: t("Sign with eID"), ocr: t("Make searchable"), compare: t("Compare PDFs"), convert: t("Convert to…"), protect: t("Password") };
const RAIL_KEY = "anchor-pdf:rail-wide";
// Wide (names next to the icons) unless the user chose narrow. A window narrower than WIDE_MIN always
// gets the narrow bar, so the page keeps its room; the choice comes back when the window grows.
let railWide = (() => { try { return localStorage.getItem(RAIL_KEY) !== "0"; } catch { return true; } })();
const WIDE_MIN = 1100;
const roomForWide = () => window.innerWidth >= WIDE_MIN;
const railIsWide = () => railWide && roomForWide();
let railRoom = roomForWide();
window.addEventListener("resize", () => { if (roomForWide() !== railRoom) { railRoom = roomForWide(); renderRail(); } });

function setRailWide(on) {
  railWide = on;
  try { localStorage.setItem(RAIL_KEY, on ? "1" : "0"); } catch { /* private mode */ }
  renderRail();
  // the page area changes width: fit the pages again
  requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
}

// Light or dark: "auto" follows the device; a choice is remembered and shared with other windows.
const THEME_KEY = "anchor-pdf:theme";
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function themeChoice() { try { const v = localStorage.getItem(THEME_KEY); return v === "light" || v === "dark" ? v : "auto"; } catch { return "auto"; } }
function effectiveTheme() { const c = themeChoice(); return c === "auto" ? (darkQuery.matches ? "dark" : "light") : c; }
function applyTheme() {
  const c = themeChoice();
  if (c === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = c;
  const dark = effectiveTheme() === "dark";
  const b = $("#btnTheme");
  if (b) { b.replaceChildren(icon(dark ? "sun" : "moon", 20)); b.title = dark ? t("Light theme") : t("Dark theme"); b.setAttribute("aria-label", b.title); }
}
function setTheme(choice) {
  try { choice === "auto" ? localStorage.removeItem(THEME_KEY) : localStorage.setItem(THEME_KEY, choice); } catch {}
  applyTheme();
}
darkQuery.addEventListener("change", applyTheme);
window.addEventListener("storage", (e) => {
  if (e.key === THEME_KEY) applyTheme();
  if (e.key === ACCENT_KEY) applyAccent();
  if (e.key === NIGHT_KEY) applyNight();
  if (e.key === CONTRAST_KEY) applyContrast();
});

// Accent colour: the colour of buttons, headings and the app's title bar. Each one is checked for contrast
// (at least 4.5 to 1 for text, light and dark) in app.css.
const ACCENT_KEY = "anchor-pdf:accent";
// The nine hues of the GNOME desktop, red first (the standard); each entry: id, name, colour in light mode, colour in dark mode.
const ACCENTS = [["red", t("Red"), "#c8072d", "#ff8d8b"], ["green", t("Green"), "#1d6b47", "#5cc28f"], ["teal", t("Teal"), "#066e7e", "#41bcd2"], ["blue", t("Blue"), "#1d4ed8", "#7aa7ff"], ["purple", t("Purple"), "#6d28d9", "#b49cff"], ["rose", t("Rose"), "#bb1f74", "#f78bb9"], ["orange", t("Orange"), "#b53b09", "#ffa266"], ["yellow", t("Yellow"), "#7e5f03", "#fac332"], ["graphite", t("Graphite"), "#374151", "#c3cad5"]];
// red is the standard colour (1.18; green before): only a colour chosen in Appearance is stored
function accentChoice() { try { const v = localStorage.getItem(ACCENT_KEY); return ACCENTS.some((a) => a[0] === v) ? v : "red"; } catch { return "red"; } }
function applyAccent() {
  const a = accentChoice();
  if (a === "red") delete document.documentElement.dataset.accent; else document.documentElement.dataset.accent = a;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = ACCENTS.find((x) => x[0] === a)[2];
}
function setAccent(a) {
  try { a === "red" ? localStorage.removeItem(ACCENT_KEY) : localStorage.setItem(ACCENT_KEY, a); } catch {}
  applyAccent();
}

// Contrast: Automatic follows the device ("Increase contrast" on a Mac or iPhone); High gives text at 7 to 1 or
// more, solid borders and a thicker focus ring (app.css, [data-contrast="more"]). Windows contrast themes are
// always followed by the browser itself; app.css keeps colour samples and pressed tools visible there.
const CONTRAST_KEY = "anchor-pdf:contrast";
const contrastQuery = matchMedia("(prefers-contrast: more)");
function contrastChoice() { try { const v = localStorage.getItem(CONTRAST_KEY); return v === "more" || v === "normal" ? v : "auto"; } catch { return "auto"; } }
function applyContrast() {
  const c = contrastChoice();
  if (c === "more" || (c === "auto" && contrastQuery.matches)) document.documentElement.dataset.contrast = "more";
  else delete document.documentElement.dataset.contrast;
}
function setContrast(c) {
  try { c === "auto" ? localStorage.removeItem(CONTRAST_KEY) : localStorage.setItem(CONTRAST_KEY, c); } catch {}
  applyContrast();
}
function toggleContrast() {
  const on = document.documentElement.dataset.contrast === "more";
  setContrast(on ? "normal" : "more");
  toast(t("Contrast: {level}", { level: on ? t("Standard") : t("High") }));
}
contrastQuery.addEventListener("change", applyContrast);

// Dark pages for night reading: the pages themselves turn dark, photos keep their colours.
const NIGHT_KEY = "anchor-pdf:night";
function applyNight() {
  let on = false;
  try { on = localStorage.getItem(NIGHT_KEY) === "1"; } catch {}
  nightButton(on);
  if (on === nightPages()) return;
  if (on) document.documentElement.dataset.night = "1"; else delete document.documentElement.dataset.night;
  rerenderAll();
}
// the button next to the theme button: pressed while the pages are dark
function nightButton(on) {
  const b = $("#btnNight");
  if (!b) return;
  b.setAttribute("aria-pressed", String(on));
  b.title = on ? t("Normal pages (end night reading)") : t("Dark pages for night reading");
  b.setAttribute("aria-label", b.title);
}
function setNight(on) {
  try { on ? localStorage.setItem(NIGHT_KEY, "1") : localStorage.removeItem(NIGHT_KEY); } catch {}
  applyNight();
}

/* ---------- text size of the interface ----------
   Menus, tool bar, panels and dialogs get bigger or smaller; the PDF page keeps its own zoom, so the page and
   everything placed on it stay exact. Inside the app Ctrl+Plus zooms the page, as in every PDF viewer. */
const TEXT_SIZES = [[0.9, "Small"], [1, "Standard"], [1.15, "Large"], [1.3, "Larger"], [1.5, "Largest"]];
function textSize() {
  try { const z = Number(localStorage.getItem("anchor-pdf:text-size")); return TEXT_SIZES.some(([v]) => v === z) ? z : 1; } catch { return 1; }
}
function setTextSize(z) {
  if (!TEXT_SIZES.some(([v]) => v === z)) return;
  try { z === 1 ? localStorage.removeItem("anchor-pdf:text-size") : localStorage.setItem("anchor-pdf:text-size", String(z)); } catch { /* private mode: for this visit only */ }
  if (z === 1) document.documentElement.style.removeProperty("--text-scale");
  else document.documentElement.style.setProperty("--text-scale", String(z));
  // the space left for the page changes with the tool bar and panel widths
  window.dispatchEvent(new Event("resize"));
}
function stepTextSize(dir) {
  const i = TEXT_SIZES.findIndex(([v]) => v === textSize());
  const next = TEXT_SIZES[Math.max(0, Math.min(TEXT_SIZES.length - 1, i + dir))];
  setTextSize(next[0]);
  toast(t("Text size: {size}", { size: `${t(next[1])} (${Math.round(next[0] * 100)}%)` }));
}

function appearancePanel() {
  const radio = (name, value, label, checked, onchange) => h("label", { class: "check" }, h("input", { type: "radio", name, value, checked: checked || null, onchange }), label);
  const body = h("div", { class: "options appearance" },
    h("h3", {}, t("Theme")),
    h("div", { class: "options", role: "radiogroup" },
      radio("ap-theme", "auto", t("Automatic (same as your device)"), themeChoice() === "auto", () => setTheme("auto")),
      radio("ap-theme", "light", t("Light"), themeChoice() === "light", () => setTheme("light")),
      radio("ap-theme", "dark", t("Dark"), themeChoice() === "dark", () => setTheme("dark"))),
    h("h3", {}, t("Colour")),
    h("div", { class: "swatches", role: "radiogroup", "aria-label": t("Colour") }, ACCENTS.map(([id, label, color, dark]) =>
      h("button", { type: "button", class: "swatch", role: "radio", "aria-checked": String(accentChoice() === id), "data-accent": id, title: label, "aria-label": label, style: { "--sw": `light-dark(${color}, ${dark})` }, onclick: (e) => {
        setAccent(id);
        e.currentTarget.parentElement.querySelectorAll(".swatch").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.accent === id)));
      } }))),
    h("h3", {}, t("Contrast")),
    h("div", { class: "options", role: "radiogroup", "aria-label": t("Contrast") },
      radio("ap-contrast", "auto", t("Automatic (same as your device)"), contrastChoice() === "auto", () => setContrast("auto")),
      radio("ap-contrast", "normal", t("Standard"), contrastChoice() === "normal", () => setContrast("normal")),
      radio("ap-contrast", "more", t("High"), contrastChoice() === "more", () => setContrast("more"))),
    h("p", { class: "muted" }, t("High: the strongest text contrast, solid borders and a thicker focus ring. Windows contrast themes are always followed.")),
    h("h3", {}, t("Text size")),
    h("div", { class: "options", role: "radiogroup", "aria-label": t("Text size") },
      TEXT_SIZES.map(([v, name]) => radio("ap-text", String(v), `${t(name)} (${Math.round(v * 100)}%)`, textSize() === v, () => setTextSize(v)))),
    h("p", { class: "muted" }, t("Menus, tool bar and panels. The page keeps its own zoom ({keys}).", { keys: isMac ? "⌘+" : "Ctrl+Plus" })),
    h("h3", {}, t("Pages")),
    h("label", { class: "check" }, h("input", { type: "checkbox", id: "apNight", checked: nightPages() || null, onchange: (e) => setNight(e.target.checked) }), t("Dark pages for night reading (photos keep their colours; saving and printing are not affected)")),
    LANGS.length > 1 ? [h("h3", {}, t("Language")),
      h("select", { "aria-label": t("Language"), onchange: (e) => setLang(e.target.value) },
        h("option", { value: "auto", selected: chosenLang() === "auto" || null }, t("Automatic (language of your device)")),
        LANGS.map(([code, name]) => h("option", { value: code, selected: chosenLang() === code || null }, name)))] : null,
    h("h3", {}, t("Where the tools are")),
    h("div", { class: "options", role: "radiogroup", "aria-label": t("Where the tools are") },
      radio("ap-layout", "ribbon", t("In a ribbon on top, like Word and Excel"), layout === "ribbon", () => setLayout("ribbon")),
      radio("ap-layout", "side", t("In a tool bar on the left"), layout === "side", () => setLayout("side"))),
    h("p", { class: "muted" }, t("Narrow windows and phones always get the tool bar.")),
    h("h3", {}, t("Tool bar on the left")),
    h("div", { class: "options", role: "radiogroup" },
      radio("ap-rail", "narrow", t("Narrow: names under the icons"), !railWide, () => setRailWide(false)),
      radio("ap-rail", "wide", t("Wide: names next to the icons"), railWide, () => setRailWide(true))));
  openDialog({ panel: "appearance", title: t("Appearance"), body });
}

// The command bar: every tool and action by name, plus words people use in other apps.
function commandList() {
  const doc = () => state.pages.length > 0;
  const tool = (id, label, keys, ic = id) => ({ label, keys, icon: ic, run: () => { const x = toolById(id); if (x) activateTool(x); } });
  const open = (url) => window.open(url, "_blank", "noopener");
  return [
    tool("select", t("Select, copy text, fill in a form"), ["copy", "form", "fill in", "click"]),
    tool("hand", t("Hand: drag to move the page"), ["pan", "move page", "grab", "scroll", "hand tool"]),
    tool("fill", t("Fill in: check mark, cross, date, name, initials"), ["check mark", "checkmark", "tick", "cross", "date", "today", "name", "initials", "fill and sign", "symbol", "x"], "fillin"),
    tool("stamp", t("Stamp: Approved, Paid, Received…"), ["stamp", "approved", "paid", "received", "draft", "company stamp", "seal", "rubber stamp"]),
    { label: t("Put the selected item on every page"), keys: ["every page", "all pages", "initials on every page", "apply to all pages", "repeat"], icon: "allpages", when: () => Boolean(state.selection), run: () => copyToAllPages(state.selection.key, state.selection.id) },
    { label: t("Clear the form"), keys: ["reset form", "clear fields", "empty form", "reset"], icon: "clearform", when: () => state.pages.length > 0 && hasForm(), run: clearForm },
    { label: t("Duplicate this page"), keys: ["copy page", "duplicate", "clone page", "page twice"], icon: "copy", when: () => state.pages.length > 0, run: () => duplicatePages([curKey()]) },
    { label: t("Reverse page order"), keys: ["reverse", "backwards", "last page first", "flip order"], icon: "reverse", when: () => state.pages.length > 1, run: () => reversePages([]) },
    { label: t("Interleave fronts and backs"), keys: ["interleave", "duplex", "two-sided scan", "double-sided", "odd even", "collate"], icon: "interleave", when: () => state.pages.length > 2, run: interleaveDialog },
    { label: t("Crop pages"), keys: ["crop", "trim", "cut margins", "margins", "cut edges"], icon: "crop", when: () => state.pages.length > 0, run: () => togglePanel("crop", () => cropDialog()) },
    { label: layout === "ribbon" ? t("Tools in a bar on the left") : t("Tools in a ribbon on top, like Word"), keys: ["ribbon", "menus on top", "toolbar", "layout", "word", "office", "tabs"], icon: "ribbon", run: () => setLayout(layout === "ribbon" ? "side" : "ribbon") },
    { label: ribbonCollapsed ? t("Keep the ribbon open") : t("Collapse the ribbon"), keys: ["collapse", "hide ribbon", "more room", "minimize ribbon"], icon: ribbonCollapsed ? "chevdown" : "chevup", hint: "Ctrl+F1", when: () => useRibbon(), run: () => setRibbonCollapsed(!ribbonCollapsed) },
    tool("text", t("Add text"), ["type", "write", "text box", "typewriter", "insert text"]),
    tool("edittext", t("Edit text"), ["change text", "correct", "replace", "modify", "edit pdf"]),
    tool("image", t("Add a picture"), ["image", "photo", "logo", "insert picture", "stamp"]),
    tool("whiteout", t("White-out"), ["erase", "cover", "remove text", "correction", "blank out"]),
    tool("highlight", t("Highlight"), ["marker", "mark", "underline", "strike out", "strikethrough"]),
    ...["underline", "strike", "squiggly", "replace", "insert"].map((k) => ({ label: MARK_NAMES()[k], keys: { underline: ["underline", "mark text"], strike: ["strike out", "strikethrough", "cross out", "delete text"], squiggly: ["squiggly", "wavy line", "squiggle"], replace: ["replace text", "correction", "change words", "proofread"], insert: ["insert text", "caret", "add words", "proofread"] }[k], icon: k, when: doc, run: () => RB_EXTRA[k].run() })),
    tool("note", t("Comment"), ["note", "sticky note", "annotation", "remark", "annotate"]),
    { label: t("Text box"), keys: ["text box", "free text", "typewriter", "comment box", "frame"], icon: "textbox", when: doc, run: () => RB_EXTRA.textbox.run() },
    tool("fields", t("Make a fillable form: form fields"), ["form", "fillable", "form field", "create form", "prepare form", "acroform", "interactive form"], "formfield"),
    ...FIELD_KINDS.map((k) => ({ label: FIELD_NAMES()[k], keys: { text: ["text field", "input field"], check: ["check box", "checkbox", "tick box"], radio: ["radio button", "option button"], choice: ["dropdown", "drop-down", "combo box", "list"], date: ["date field", "calendar"], sign: ["signature field", "sign here"] }[k], icon: FIELD_ICONS[k], when: doc, run: () => RB_EXTRA["f" + k].run() })),
    { label: t("Callout"), keys: ["callout", "call-out", "arrow with text", "label", "pointer"], icon: "callout", when: doc, run: () => RB_EXTRA.callout.run() },
    { label: t("Cloud"), keys: ["cloud", "revision cloud", "cloudy border"], icon: "cloud", when: doc, run: () => RB_EXTRA.cloud.run() },
    { label: t("Comments: list, jump to, delete"), keys: ["comments", "annotations", "review", "comment list", "notes list", "markup list"], icon: "comments", when: doc, run: openComments },
    { label: t("Summary of the comments as a PDF"), keys: ["summary", "comment summary", "summarize comments", "summarise comments", "list comments", "print comments"], icon: "summary", when: doc, run: () => makeSummary(commentHooks) },
    { label: t("Import comments: from an XFDF or FDF file, or a reviewer's copy of the PDF"), keys: ["import comments", "merge comments", "xfdf", "fdf", "reviewer", "review", "combine comments"], icon: "import", when: doc, run: () => importComments() },
    { label: t("Export comments as an XFDF or FDF file"), keys: ["export comments", "save comments", "xfdf", "fdf", "comments file"], icon: "export", when: doc, run: () => exportComments() },
    { label: t("Send the comments by e-mail"), keys: ["email comments", "mail comments", "send comments", "fdf via email", "e-mail review"], icon: "mailcomments", when: doc, run: () => mailComments(reviewHooks) },
    { label: t("Find the fields of a form automatically"), keys: ["form field recognition", "detect fields", "auto fields", "recognize form", "fillable", "make fillable", "flat form", "scanned form"], icon: "findfields", when: doc, run: () => findFormFields(reviewHooks) },
    { label: t("Import form data"), keys: ["import data", "fill from file", "xfdf", "fdf", "csv", "form data"], icon: "import", when: () => state.pages.length > 0 && hasForm(), run: () => importFormData() },
    { label: t("Export form data"), keys: ["export data", "save answers", "xfdf", "fdf", "csv", "form data"], icon: "export", when: () => state.pages.length > 0 && (hasForm() || fieldCount() > 0), run: () => exportFormData() },
    { label: t("Collect the answers of many filled-in forms in a spreadsheet"), keys: ["form to sheet", "collect", "combine answers", "excel", "spreadsheet", "responses", "survey"], icon: "table", run: () => collectAnswers() },
    { label: textViewOpen() ? t("Back to the pages") : t("Text view: the words rewrapped to the window"), keys: ["reflow", "text view", "reading view", "plain text", "small screen", "text only", "text viewer"], icon: "textview", when: doc, run: () => toggleTextView() },
    { label: readingAloud() ? t("Stop reading") : t("Read aloud"), keys: ["read out loud", "speech", "text to speech", "tts", "voice", "listen"], icon: "speaker", when: doc, run: () => toggleReadAloud() },
    { label: t("Loupe: magnify the page under the pointer"), keys: ["loupe", "magnifier", "magnifying glass", "zoom lens"], icon: "loupe", when: doc, run: () => toggleLoupe() },
    { label: rulersOn() ? t("Hide the rulers") : t("Rulers and guides"), keys: ["ruler", "rulers", "guides", "measure", "grid", "align"], icon: "ruler", when: doc, run: () => toggleRulers() },
    { label: t("Word count"), keys: ["words", "count words", "characters", "statistics", "length"], icon: "wordcount", when: doc, run: () => togglePanel("props", propertiesPanel) },
    { label: state.singlePage ? t("Pages one below the other") : t("One page at a time"), keys: ["single page", "one page", "page by page", "no scrolling"], icon: "singlepage", when: doc, run: () => setSinglePage(!state.singlePage) },
    { label: t("Cover page: the first page alone, then pairs"), keys: ["cover", "book", "two pages", "facing pages", "spread"], icon: "coverpage", when: doc, run: () => { if (!state.spread) setSpread(true); setCoverPage(!state.coverPage); } },
    { label: state.reverseView ? t("Pages in their own order") : t("Reverse view: last page first"), keys: ["reverse view", "backwards", "last page first", "reverse order"], icon: "reverseview", when: doc, run: () => setReverseView(!state.reverseView) },
    { label: t("Add a bookmark for this page"), keys: ["bookmark", "add bookmark", "outline", "chapter", "table of contents", "ctrl+b"], icon: "bookmarkadd", hint: "Ctrl+B", when: doc, run: () => addBookmark() },
    { label: t("Bookmarks from the headings"), keys: ["auto bookmarks", "bookmarks from headings", "table of contents", "outline", "chapters"], icon: "headings", when: doc, run: () => bookmarksFromHeadings() },
    { label: t("A bookmark for each file"), keys: ["binder", "bookmark per file", "combined files", "merge bookmarks"], icon: "files", when: () => new Set(state.pages.map((p) => p.src)).size > 1, run: () => bookmarkPerFile() },
    tool("link", t("Link: to a web address, an e-mail address or a page"), ["link", "hyperlink", "url", "web address", "go to page", "anchor"]),
    { label: t("Links from web addresses in the text"), keys: ["web links", "make links", "clickable addresses", "hyperlinks", "urls", "e-mail links"], icon: "weblinks", when: doc, run: () => linksFromAddresses() },
    tool("snapshot", t("SnapShot: copy part of a page as a picture"), ["snapshot", "screenshot", "copy picture", "copy area", "capture", "clip"]),
    { label: t("Paste a picture or text onto the page"), keys: ["paste", "clipboard", "ctrl+v", "insert from clipboard"], icon: "paste", hint: "Ctrl+V", when: doc, run: () => pasteFromButton() },
    { label: t("PDF from the clipboard: a copied picture or text"), keys: ["from clipboard", "clipboard to pdf", "paste as pdf", "screenshot to pdf", "text to pdf"], icon: "clipboard", run: () => pdfFromClipboard() },
    { label: t("Polygon"), keys: ["polygon", "shape", "triangle", "outline area"], icon: "polygon", when: doc, run: () => RB_EXTRA.polygon.run() },
    { label: t("Page size: A4, Letter or your own"), keys: ["page size", "resize pages", "scale pages", "a4", "letter", "paper size", "fit to a4"], icon: "pagesize", when: doc, run: () => RB_EXTRA.pagesize.run() },
    { label: t("Read mode: only the pages, no bars"), keys: ["read mode", "reading mode", "focus", "bigger", "more room", "hide toolbars", "hide ribbon", "hide bars", "distraction free", "clean view", "ctrl+h"], icon: "readmode", when: doc, run: () => setReadMode(!readModeOn()) },
    { label: t("Page background: a colour or picture behind the pages"), keys: ["background", "page colour", "page color", "paper colour", "backdrop", "letterhead"], icon: "background", when: doc, run: () => RB_EXTRA.background.run() },
    { label: t("Restrict editing: printing, copying, changes"), keys: ["permissions", "restrict", "no printing", "no copying", "prevent editing", "owner password", "security"], icon: "restrict", when: doc, run: () => RB_EXTRA.restrict.run() },
    { label: t("Password on many files"), keys: ["batch encrypt", "encrypt many", "password several files", "protect many", "bulk password"], icon: "lockmany", run: () => RB_EXTRA.protectmany.run() },
    { label: t("Attachments: files inside the PDF"), keys: ["attachment", "attach file", "embedded file", "portfolio", "add file to pdf"], icon: "attach", when: doc, run: () => RB_EXTRA.attachments.run() },
    { label: t("Save every picture as a file"), keys: ["export images", "extract images", "save pictures", "get photos out", "images out"], icon: "pictures", when: doc, run: () => exportImages() },
    { label: t("Replace pages with pages of another file"), keys: ["replace page", "swap page", "substitute page", "new version of a page"], icon: "replacepages", when: doc, run: () => replacePages() },
    { label: t("New blank PDF"), keys: ["blank", "empty pdf", "new pdf", "new document", "create pdf"], icon: "newblank", run: () => newBlankDocument() },
    { label: t("Page transitions for full screen reading"), keys: ["transition", "presentation", "slide show", "fade", "wipe", "auto advance"], icon: "transitions", when: doc, run: () => RB_EXTRA.transitions.run() },
    { label: state.hideComments ? t("Show comments") : t("Hide comments"), keys: ["hide comments", "show comments", "hide annotations", "clean view"], icon: "eyeoff", when: doc, run: () => setHideComments(!state.hideComments) },
    tool("draw", t("Draw"), ["pen", "freehand", "ink", "pencil", "scribble"]),
    tool("shapes", t("Shapes"), ["rectangle", "circle", "arrow", "line", "box", "square"]),
    tool("sign", t("Sign"), ["signature", "initials", "autograph", "fill and sign"]),
    tool("esign", t("Sign with eID"), ["eid", "digital signature", "qualified signature", "certificate", "identity card", "id card", "itsme"], "idcard"),
    tool("redact", t("Redact"), ["black out", "censor", "hide", "anonymize", "anonymise", "gdpr", "remove private"]),
    tool("protect", t("Password"), ["lock", "encrypt", "protect", "secure", "unlock", "remove password", "decrypt"], "lock"),
    tool("hiddentext", t("Text hidden under boxes"), ["fake redaction", "black box", "white box", "covered text", "hidden text", "leak"], "eyeoff"),
    tool("hiddeninfo", t("Hidden information: author, versions, GPS, scripts"), ["metadata", "author", "gps", "location", "exif", "clean", "sanitize", "sanitise", "scripts", "attachments", "versions"], "fileinfo"),
    tool("personal", t("Personal data: IBAN, national number, e-mail, phone"), ["gdpr", "privacy", "iban", "national number", "rijksregisternummer", "card number", "email", "phone", "anonymize", "anonymise"], "user"),
    { label: t("Check before you send: everything at once, then a clean copy"), keys: ["safe to send", "privacy", "check", "clean copy", "sanitize"], icon: "shield", when: doc, run: () => togglePanel("safe", () => safeDialog(safeHooks())) },
    tool("pages", t("Organize pages"), ["reorder", "rotate", "delete page", "remove page", "move pages", "sort pages", "arrange"]),
    tool("numbers", t("Page numbers"), ["number", "pagination", "numbering"]),
    { label: t("Header & footer"), keys: ["header", "footer", "running head", "file name on every page", "date on every page", "page x of y"], icon: "headerfooter", when: doc, run: () => RB_EXTRA.headerfooter.run() },
    { label: t("Bates numbering"), keys: ["bates", "bates stamp", "legal numbering", "exhibit numbers", "document numbers", "discovery"], icon: "bates", when: doc, run: () => RB_EXTRA.bates.run() },
    { label: t("Page labels: i, ii, iii, then 1, 2, 3"), keys: ["page labels", "roman numerals", "logical page numbers", "front matter", "number pages"], icon: "labels", when: doc, run: () => RB_EXTRA.labels.run() },
    tool("watermark", t("Watermark"), ["stamp", "draft", "confidential", "copy", "background text"]),
    tool("compress", t("Compress"), ["shrink", "smaller", "reduce", "file size", "e-mail", "email", "optimize", "optimise"]),
    tool("ocr", t("Make searchable (OCR)"), ["scan", "recognize text", "recognise text", "text recognition", "searchable", "scanned"]),
    tool("convert", t("Convert to Word, Excel, PowerPoint or images"), ["word", "docx", "excel", "xlsx", "powerpoint", "pptx", "png", "jpg", "jpeg", "export", "txt", "save as word"]),
    tool("compare", t("Compare two PDFs"), ["diff", "difference", "versions", "changes", "what changed"]),
    { label: t("Open a file"), keys: ["load", "browse", "new tab"], icon: "open", hint: "Ctrl+O", run: openAnother },
    { label: t("Merge: add files to this document"), keys: ["combine", "join", "append", "insert pdf", "merge pdf"], icon: "plus", when: doc, run: () => chooseFiles({ insertAt: state.pages.length }) },
    { label: t("Images to PDF"), keys: ["jpg to pdf", "photo to pdf", "picture to pdf", "scan to pdf"], icon: "image", run: () => chooseFiles({ images: true, newTab: doc() }) },
    { label: t("E-invoice to PDF"), keys: ["e-invoice", "einvoice", "ubl", "peppol", "xml", "invoice", "e-factuur", "factuur", "facture", "rechnung"], icon: "invoice", run: () => chooseFiles({ einvoice: true, newTab: doc() }) },
    { label: t("Write a document"), keys: ["write", "new document", "letter", "word", "text editor", "accessible pdf", "create pdf", "brief", "lettre", "schrijven"], icon: "write", run: startWriter },
    { label: t("Split into several files"), keys: ["cut", "separate", "divide", "extract pages"], icon: "split", when: doc, run: () => { setView("organize"); splitDialog(); } },
    { label: t("Save"), keys: ["store", "keep"], icon: "download", hint: "Ctrl+S", when: doc, run: quickSave },
    { label: t("Save as or download a copy"), keys: ["download", "save as", "copy", "export pdf"], icon: "download", hint: "Ctrl+Shift+S", when: doc, run: () => downloadDialog() },
    { label: t("Print"), keys: ["printer", "paper"], icon: "print", hint: "Ctrl+P", when: doc, run: doPrint },
    { label: t("Send by e-mail"), keys: ["email", "e-mail", "mail", "send", "share", "attach", "outlook", "gmail"], icon: "mail", when: doc, run: sendByEmail },
    { label: t("Signatures: who signed, the certificate, is it intact"), keys: ["signature", "certificate", "signed", "verify", "validate", "eid", "digital signature"], icon: "certificate", when: () => doc() && signedNow(), run: () => togglePanel("signatures", signaturesPanel) },
    { label: t("Find text"), keys: ["search", "look for", "where is"], icon: "search", hint: "Ctrl+F", when: doc, run: () => { setView("edit"); openFind(); } },
    { label: t("Document properties"), keys: ["info", "title", "author", "metadata", "details", "page size"], icon: "props", when: doc, run: () => togglePanel("props", propertiesPanel) },
    { label: t("Full screen reading"), keys: ["present", "presentation", "fullscreen", "read"], icon: "fullscreen", when: doc, run: () => setReading(true) },
    { label: t("Fit the page width"), keys: ["zoom", "width", "fit width"], icon: "fit", when: doc, run: () => setFit("width") },
    { label: t("Show the whole page"), keys: ["zoom", "fit page", "whole page"], icon: "onepage", when: doc, run: () => setFit("page") },
    { label: t("Zoom in"), keys: ["bigger", "larger", "enlarge", "magnify"], icon: "zoomin", hint: "Ctrl++", when: doc, run: () => setZoom(state.zoom * 1.2) },
    { label: t("Zoom out"), keys: ["smaller view"], icon: "zoomout", hint: "Ctrl+-", when: doc, run: () => setZoom(state.zoom / 1.2) },
    { label: t("Close this document"), keys: ["close", "exit"], icon: "x", when: doc, run: closeDocument },
    { label: t("Light theme"), keys: ["theme", "bright", "day", "white"], icon: "sun", run: () => setTheme("light") },
    { label: t("Dark theme"), keys: ["theme", "night", "black", "dark mode"], icon: "moon", run: () => setTheme("dark") },
    { label: t("Automatic theme (same as your device)"), keys: ["theme", "system", "auto"], icon: "sun", run: () => setTheme("auto") },
    { label: nightPages() ? t("Normal pages (end night reading)") : t("Dark pages for night reading"), keys: ["night", "dark pages", "invert", "dark mode pages", "reading"], icon: "moon", run: () => setNight(!nightPages()) },
    { label: t("Appearance: theme, colours, dark pages"), keys: ["colour", "color", "accent", "theme", "settings", "look", "style"], icon: "palette", run: () => togglePanel("appearance", appearancePanel) },
    { label: t("Larger text"), keys: ["text size", "font size", "bigger text", "bigger letters", "larger font", "zoom interface", "low vision", "accessibility", "read better"], icon: "zoomin", run: () => stepTextSize(1) },
    { label: t("Smaller text"), keys: ["text size", "font size", "smaller letters", "smaller font"], icon: "zoomout", run: () => stepTextSize(-1) },
    { label: t("High contrast"), keys: ["contrast", "high contrast", "low vision", "readability", "accessibility", "black and white", "see better"], icon: "palette", run: toggleContrast },
    { label: railWide ? t("Narrow tool bar") : t("Wide tool bar"), keys: ["toolbar", "sidebar", "rail", "labels", "names"], icon: "chevron", run: () => setRailWide(!railWide) },
    { label: t("Use Anchor PDF as your PDF viewer"), keys: ["default", "viewer", "open with", "install", "default app"], icon: "open", run: () => viewerHelpPanel({ desktopInstall: desktopInstallState === "available" ? desktopInstall : null, makeDefault: canMakeDefault ? makeDefaultPdfApp : null }) },
    { label: t("Make Anchor PDF my PDF app"), keys: ["default", "standard", "default app", "pdf viewer", "open with", "double-click", "always"], icon: "open", when: () => canMakeDefault, run: makeDefaultPdfApp },
    { label: askAtStart() ? t("Stop asking at start-up about opening PDFs") : t("Ask at start-up about opening PDFs"), keys: ["default", "start-up", "startup", "ask", "question", "default app"], icon: "open", when: () => canMakeDefault && standalone(), run: () => { const on = !askAtStart(); setAskAtStart(on); toast(on ? t("Anchor PDF asks again the next time it starts.") : t("Anchor PDF won't ask at start-up any more.")); } },
    { label: t("Report a problem"), keys: ["bug", "error", "problem", "issue", "broken", "help", "contact", "feedback"], icon: "bug", run: () => open(feedbackUrl("bug")) },
    { label: t("Ask a question or suggest an idea"), keys: ["question", "idea", "feature", "suggest", "contact", "help", "feedback", "wish"], icon: "help", run: () => open(feedbackUrl("question")) },
    { label: t("Rate Anchor PDF"), keys: ["rate", "rating", "review", "stars", "store", "microsoft store", "feedback"], icon: "star", when: canRate, run: openRating },
    { label: t("About, privacy and licence"), keys: ["about", "version", "licence", "license", "privacy", "source code"], icon: "info", run: aboutDialog },
    { label: t("Check that nothing leaves your device"), keys: ["privacy", "network", "offline", "connections", "upload", "proof", "security"], icon: "shield", run: () => togglePanel("privacy", privacyPanel) },
    { label: t("Developer tools"), keys: ["devtools", "developer", "console", "network", "inspect", "debug", "f12"], icon: "code", hint: DEVTOOLS_KEYS, run: devtoolsHint },
  ];
}

function openCommandBar() {
  openCommands(commandList(), {
    extra: (q) => {
      const m = /^(?:page|pagina|p\.?|blz\.?|sayfa|pagina)?\s*(\d{1,5})$/i.exec(q);
      const n = m ? Number(m[1]) : 0;
      return n >= 1 && n <= state.pages.length ? [{ label: t("Go to page {n}", { n }), icon: "pages", run: () => { setView("edit"); scrollToPage(n - 1); } }] : [];
    },
    onFind: state.pages.length ? (q) => {
      setView("edit");
      openFind();
      const i = $("#findInput");
      i.value = q;
      i.dispatchEvent(new Event("input", { bubbles: true }));
    } : null,
  });
}

function renderRail() {
  applyLayout();
  if (useRibbon()) return renderRibbon();
  const rail = $("#rail");
  const keep = focusKey(document.activeElement);
  const empty = !state.pages.length;
  const wide = railIsWide();
  // on <html>, where theme.js already set it before the first paint
  if (wide) document.documentElement.dataset.railWide = "1"; else delete document.documentElement.dataset.railWide;
  const toggle = h("button", { type: "button", class: "rail-toggle", "aria-pressed": String(wide), hidden: !roomForWide() || null,
    title: wide ? t("Narrow tool bar: names under the icons") : t("Wide tool bar: names next to the icons"),
    "aria-label": wide ? t("Make the tool bar narrow") : t("Make the tool bar wide"),
    onclick: () => setRailWide(!wide) }, icon(wide ? "prev" : "chevron", 18), wide ? t("Narrow") : t("Wide"));
  rail.replaceChildren(...TOOLS.filter((x) => x.side !== false).map((tool) => {
    if (tool.group) return h("div", { class: "grp", role: "presentation" }, tool.group);
    const pressed = !empty && (tool.on ? tool.on() : !tool.action && state.tool === tool.id && state.view === "edit");
    return h("button", { type: "button", "aria-pressed": String(pressed), title: empty && !tool.always ? t("{label}: open a PDF first", { label: tool.label }) : tool.hint || tool.label, "data-tool": tool.id, onclick: () => activateTool(tool) },
      icon(tool.icon, 20), h("span", { class: "lbl" }, wide ? WIDE_LABELS[tool.id] || tool.label : tool.short || tool.label));
  }), toggle);
  if (keep) rail.querySelector(keep)?.focus();
}

function activateTool(tool) {
  if (tool.always) return tool.action();
  if (!state.pages.length) return chooseFiles({ images: false, intent: intentFor(tool) });
  if (tool.action) {
    if (tool.id !== "pages" && state.view === "organize" && ["sign", "image", "stamp"].includes(tool.id)) setView("edit");
    return tool.action();
  }
  setView("edit");
  setTool(tool.id);
}
const toolById = (id) => TOOLS.find((x) => x.id === id);

/* ---------- the ribbon: the tools in tabs on top, like Word and Excel ----------
   The same tools as the side bar (one list, TOOLS), plus actions that have no tool of their own (zoom, page
   tools). Collapsible to the tab names only (Ctrl+F1, or double-click a tab); then a click on a tab shows its
   buttons until one is used. Windows narrower than RIBBON_MIN (phones) keep the bar at the bottom. */
const LAYOUT_KEY = "anchor-pdf:layout";
const COLLAPSED_KEY = "anchor-pdf:ribbon-collapsed";
const RIBBON_MIN = 761;
let layout = (() => { try { return localStorage.getItem(LAYOUT_KEY) === "side" ? "side" : "ribbon"; } catch { return "ribbon"; } })();
let ribbonCollapsed = (() => { try { return localStorage.getItem(COLLAPSED_KEY) === "1"; } catch { return false; } })();
let ribbonTab = "home";
let ribbonPeek = false;
const useRibbon = () => layout === "ribbon" && window.innerWidth >= RIBBON_MIN;
let ribbonRoom = useRibbon();
window.addEventListener("resize", () => { if (useRibbon() !== ribbonRoom) { ribbonRoom = useRibbon(); renderRail(); } });

function setLayout(l) {
  layout = l === "side" ? "side" : "ribbon";
  try { layout === "ribbon" ? localStorage.removeItem(LAYOUT_KEY) : localStorage.setItem(LAYOUT_KEY, "side"); } catch { /* private mode */ }
  ribbonPeek = false;
  renderRail();
  requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
}
function setRibbonCollapsed(on) {
  ribbonCollapsed = on;
  ribbonPeek = false;
  try { on ? localStorage.setItem(COLLAPSED_KEY, "1") : localStorage.removeItem(COLLAPSED_KEY); } catch { /* private mode */ }
  renderRail();
  requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
}
function applyLayout() {
  const root = document.documentElement;
  const rb = useRibbon();
  if (rb) { root.dataset.layout = "ribbon"; delete root.dataset.railWide; } else delete root.dataset.layout;
  if (rb && ribbonCollapsed) root.dataset.ribbonCollapsed = "1"; else delete root.dataset.ribbonCollapsed;
  $("#rail").classList.toggle("ribbon", rb);
  $("#rail").setAttribute("aria-label", rb ? t("Tools: ribbon") : t("Tools"));
}

const curKey = () => state.pages[clamp(state.currentPage || 0, 0, Math.max(0, state.pages.length - 1))]?.key;
// Ribbon buttons that are not tools: { label, icon, run, on (pressed), enabled, always (works without a PDF) }
const RB_EXTRA = {
  fitwidth: { label: () => t("Fit width"), icon: "fit", run: () => setFit("width"), on: () => state.fit === "width" || state.fit === true },
  fitpage: { label: () => t("Whole page"), icon: "onepage", run: () => setFit("page"), on: () => state.fit === "page" },
  zoomin: { label: () => t("Zoom in"), icon: "zoomin", run: () => setZoom(state.zoom * 1.2) },
  zoomout: { label: () => t("Zoom out"), icon: "zoomout", run: () => setZoom(state.zoom / 1.2) },
  twopages: { label: () => t("Two pages"), icon: "twopages", run: () => setSpread(!state.spread), on: () => Boolean(state.spread) },
  fullscreen: { label: () => t("Full screen"), icon: "fullscreen", run: () => setReading(true) },
  readmode: { label: () => t("Read mode"), icon: "readmode", run: () => setReadMode(!readModeOn()) },
  night: { label: () => t("Dark pages"), icon: "nightpage", run: () => setNight(!nightPages()), on: () => nightPages(), always: true },
  find: { label: () => t("Find"), icon: "search", run: () => { setView("edit"); openFind(); } },
  props: { label: () => t("Properties"), icon: "props", run: () => togglePanel("props", propertiesPanel), on: () => panelId() === "props" },
  rotl: { label: () => t("Rotate left"), icon: "rotl", run: () => rotatePages([curKey()], -90) },
  rotr: { label: () => t("Rotate right"), icon: "rotr", run: () => rotatePages([curKey()], 90) },
  blankpage: { label: () => t("Blank page"), icon: "blank", run: () => insertBlankAt((state.currentPage || 0) + 1) },
  addfiles: { label: () => t("Add files"), icon: "plus", run: () => chooseFiles({ insertAt: state.pages.length }) },
  duplicate: { label: () => t("Duplicate"), icon: "copy", run: () => duplicatePages([curKey()]) },
  reverse: { label: () => t("Reverse"), icon: "reverse", run: () => reversePages([]) },
  interleave: { label: () => t("Interleave"), icon: "interleave", run: () => interleaveDialog() },
  crop: { label: () => t("Crop"), icon: "crop", run: () => togglePanel("crop", () => cropDialog()), on: () => panelId() === "crop" },
  extractpage: { label: () => t("Extract page"), icon: "extract", run: () => emit("download-pages", { pages: [state.pages[state.currentPage || 0]], name: `${baseName(state.fileName)} (page ${(state.currentPage || 0) + 1}).pdf` }) },
  split: { label: () => t("Split"), icon: "split", run: () => { setView("organize"); splitDialog(); } },
  clearform: { label: () => t("Clear form"), icon: "clearform", run: () => clearForm(), enabled: () => hasForm() },
  imagestopdf: { label: () => t("Images to PDF"), icon: "image", run: () => chooseFiles({ images: true, newTab: state.pages.length > 0 }), always: true },
  einvoice: { label: () => t("E-invoice to PDF"), icon: "invoice", run: () => chooseFiles({ einvoice: true, newTab: state.pages.length > 0 }), always: true },
  safe: { label: () => t("Check before you send"), icon: "shield", run: () => togglePanel("safe", () => safeDialog(safeHooks())), on: () => panelId() === "safe" },
  signatures: { label: () => t("Signatures"), icon: "certificate", run: () => togglePanel("signatures", signaturesPanel), enabled: () => signedNow(), on: () => panelId() === "signatures" },
  headerfooter: { label: () => t("Header & footer"), icon: "headerfooter", run: () => pageNumbersDialog({ mode: "slots" }), on: () => panelId() === "numbers" && state.settings.pageNumbers?.mode === "slots" },
  bates: { label: () => t("Bates numbering"), icon: "bates", run: () => pageNumbersDialog({ bates: true }) },
  labels: { label: () => t("Page labels"), icon: "labels", run: () => togglePanel("labels", pageLabelsDialog), on: () => panelId() === "labels" || Boolean(state.settings.pageLabels?.length) },
  ftext: fieldKind("text"),
  fcheck: fieldKind("check"),
  fradio: fieldKind("radio"),
  fchoice: fieldKind("choice"),
  fdate: fieldKind("date"),
  fsign: fieldKind("sign"),
  tryform: { label: () => t("Try the form"), icon: "open", run: () => tryForm(), enabled: () => fieldCount() > 0 },
  underline: markKind("underline"),
  strike: markKind("strike"),
  squiggly: markKind("squiggly"),
  replace: markKind("replace"),
  insert: markKind("insert"),
  textbox: noteKind("textbox", () => t("Text box")),
  callout: noteKind("callout", () => t("Callout")),
  cloud: { label: () => t("Cloud"), icon: "cloud", run: () => { state.style.shape.kind = "cloud"; activateTool(toolById("shapes")); renderCtx(); renderRail(); }, on: () => state.tool === "shapes" && state.view === "edit" && state.style.shape.kind === "cloud" },
  comments: { label: () => t("Comments"), icon: "comments", run: openComments, on: () => panelId() === "comments" },
  summary: { label: () => t("Summary"), icon: "summary", run: () => makeSummary(commentHooks) },
  importcomments: { label: () => t("Import comments"), icon: "import", run: () => importComments() },
  exportcomments: { label: () => t("Export comments"), icon: "export", run: () => exportComments() },
  mailcomments: { label: () => t("Send comments"), icon: "mailcomments", run: () => mailComments(reviewHooks) },
  findfields: { label: () => t("Find fields"), icon: "findfields", run: () => findFormFields(reviewHooks) },
  importdata: { label: () => t("Import data"), icon: "import", run: () => importFormData(), enabled: () => hasForm() },
  exportdata: { label: () => t("Export data"), icon: "export", run: () => exportFormData(), enabled: () => hasForm() || fieldCount() > 0 },
  collectdata: { label: () => t("Collect answers"), icon: "table", run: () => collectAnswers(), always: true },
  textview: { label: () => t("Text view"), icon: "textview", run: () => toggleTextView(), on: () => textViewOpen() },
  background: { label: () => t("Background"), icon: "background", run: () => togglePanel("background", backgroundPanel), on: () => panelId() === "background" },
  restrict: { label: () => t("Restrict editing"), icon: "restrict", run: () => togglePanel("restrict", restrictPanel), on: () => panelId() === "restrict" },
  protectmany: { label: () => t("Password on many files"), icon: "lockmany", run: () => togglePanel("protectmany", protectManyDialog), on: () => panelId() === "protectmany", always: true },
  attachments: { label: () => t("Attachments"), icon: "attach", run: () => togglePanel("attachments", attachmentsPanel), on: () => panelId() === "attachments" },
  exportimages: { label: () => t("Pictures as files"), icon: "pictures", run: () => exportImages() },
  replacepages: { label: () => t("Replace pages"), icon: "replacepages", run: () => replacePages() },
  newblank: { label: () => t("Blank PDF"), icon: "newblank", run: () => newBlankDocument(), always: true },
  fromclipboard: { label: () => t("From clipboard"), icon: "clipboard", run: () => pdfFromClipboard(), always: true },
  paste: { label: () => t("Paste"), icon: "paste", run: () => pasteFromButton() },
  addbookmark: { label: () => t("Add bookmark"), icon: "bookmarkadd", run: () => addBookmark() },
  autobookmarks: { label: () => t("From headings"), icon: "headings", run: () => bookmarksFromHeadings() },
  bookmarkperfile: { label: () => t("One per file"), icon: "files", run: () => bookmarkPerFile(), enabled: () => new Set(state.pages.map((p) => p.src)).size > 1 },
  weblinks: { label: () => t("Web links"), icon: "weblinks", run: () => linksFromAddresses() },
  polygon: { label: () => t("Polygon"), icon: "polygon", run: () => { state.style.shape.kind = "polygon"; activateTool(toolById("shapes")); renderCtx(); renderRail(); }, on: () => state.tool === "shapes" && state.view === "edit" && state.style.shape.kind === "polygon" },
  pagesize: { label: () => t("Page size"), icon: "pagesize", run: () => togglePanel("pagesize", pageSizeDialog), on: () => panelId() === "pagesize" },
  readaloud: { label: () => t("Read aloud"), icon: "speaker", run: () => toggleReadAloud(), on: () => readingAloud() },
  loupe: { label: () => t("Loupe"), icon: "loupe", run: () => toggleLoupe(), on: () => loupeOn() },
  rulers: { label: () => t("Rulers"), icon: "ruler", run: () => toggleRulers(), on: () => rulersOn() },
  wordcount: { label: () => t("Word count"), icon: "wordcount", run: () => togglePanel("props", propertiesPanel), on: () => panelId() === "props" },
  onepage: { label: () => t("One page at a time"), icon: "singlepage", run: () => setSinglePage(!state.singlePage), on: () => Boolean(state.singlePage) },
  cover: { label: () => t("Cover page"), icon: "coverpage", run: () => setCoverPage(!state.coverPage), on: () => Boolean(state.coverPage) && Boolean(state.spread), enabled: () => Boolean(state.spread) },
  reverseview: { label: () => t("Reverse view"), icon: "reverseview", run: () => setReverseView(!state.reverseView), on: () => Boolean(state.reverseView) },
  transitions: { label: () => t("Transitions"), icon: "transitions", run: () => togglePanel("transitions", () => transitionsPanel({ present: () => setReading(true) })), on: () => panelId() === "transitions" },
  hidecomments: { label: () => t("Hide comments"), icon: "eyeoff", run: () => setHideComments(!state.hideComments), on: () => state.hideComments },
};

// Ribbon buttons for the other kinds of the Highlight and Comment tools
function markKind(kind) {
  return { label: () => MARK_NAMES()[kind], icon: kind, run: () => { state.style.highlight.kind = kind; activateTool(toolById("highlight")); renderCtx(); renderRail(); }, on: () => state.tool === "highlight" && state.view === "edit" && state.style.highlight.kind === kind };
}
function fieldKind(kind) {
  return { label: () => FIELD_NAMES()[kind], icon: FIELD_ICONS[kind], run: () => { state.style.field.kind = kind; activateTool(toolById("fields")); renderCtx(); renderRail(); }, on: () => state.tool === "fields" && state.view === "edit" && state.style.field.kind === kind };
}
// The form as it will be: a new tab with the file, its fields ready to fill in.
async function tryForm() {
  let bytes;
  try {
    busy(t("Making the form…"));
    ({ bytes } = await buildPdf({}));
  } catch (err) {
    return toast(t("Could not make the form: ") + err.message, "error");
  } finally {
    busy(false);
  }
  await openFiles([new File([bytes], `${baseName(state.fileName || "form")} - ${t("form")}.pdf`, { type: "application/pdf" })], { newTab: true });
  setTool("select"); // to fill the fields in
}
function noteKind(kind, label) {
  return { label, icon: kind, run: () => { state.style.note.kind = kind; activateTool(toolById("note")); renderCtx(); renderRail(); }, on: () => state.tool === "note" && state.view === "edit" && state.style.note.kind === kind };
}
// In the ribbon, the Highlight, Comment and Shapes buttons stand for their first kind; the others have buttons of their own.
const RB_FIRST_KIND = { highlight: () => [state.style.highlight, "highlight"], note: () => [state.style.note, "note"], fields: () => [state.style.field, "text"] };
function ribbonPressed(tool) {
  if (state.tool !== tool.id || state.view !== "edit") return false;
  if (RB_FIRST_KIND[tool.id]) { const [st, first] = RB_FIRST_KIND[tool.id](); return st.kind === first; }
  if (tool.id === "shapes") return state.style.shape.kind !== "cloud";
  return true;
}
function ribbonPick(tool) {
  if (RB_FIRST_KIND[tool.id]) { const [st, first] = RB_FIRST_KIND[tool.id](); st.kind = first; }
  if (tool.id === "shapes" && state.style.shape.kind === "cloud") state.style.shape.kind = "rect";
}

const commentHooks = { openPdf: (bytes, name) => openFiles([new File([bytes], name, { type: "application/pdf" })], { newTab: true }) };
const reviewHooks = { sendFile: (file) => shareFile(file, t("Your file is ready to send.")), setTool: (id) => { setView("edit"); setTool(id); }, tryForm: () => tryForm() };
function openComments() {
  setView("edit");
  togglePanel("comments", () => commentsPanel(commentHooks));
}

// Favourites: the buttons you pick (right-click any ribbon button), on a tab of their own
const FAV_KEY = "anchor-pdf:favourites";
function favourites() {
  try { return JSON.parse(localStorage.getItem(FAV_KEY) || "[]").filter((id) => toolById(id) || RB_EXTRA[id]); } catch { return []; }
}
function setFavourite(id, add) {
  const list = favourites().filter((x) => x !== id);
  if (add) list.push(id);
  try { localStorage.setItem(FAV_KEY, JSON.stringify(list)); } catch { /* private mode */ }
  renderRail();
  toast(add ? t("Added to Favourites.") : t("Taken out of Favourites."), "ok");
}
function ribbonMenu(e) {
  const b = e.target.closest?.("button[data-tool], button[data-action]");
  if (!b) return;
  e.preventDefault();
  const id = b.dataset.tool || b.dataset.action;
  const fav = favourites().includes(id);
  const r = b.getBoundingClientRect();
  popupMenu([{ label: fav ? t("Remove from Favourites") : t("Add to Favourites"), icon: "star", run: () => setFavourite(id, !fav) }],
    { x: e.clientX || r.left, y: e.clientY || r.bottom + 4 });
}

// [id, tab name, [[group name, [tool or action ids]]]]; a "." in front: a small button, three to a column
const RIBBON = () => [
  ["home", t("Home"), [
    [t("Tools"), ["select", "hand", ".snapshot", ".paste", ".addbookmark"]],
    [t("Zoom"), ["fitwidth", "fitpage", ".zoomin", ".zoomout", ".twopages"]],
    [t("Edit"), ["text", "edittext", ".image", ".whiteout", ".shapes"]],
    [t("Comment"), ["highlight", "note", ".draw", ".stamp"]],
    [t("Fill & Sign"), ["fill", "sign"]],
    [t("Pages"), ["pages", ".rotl", ".rotr", ".duplicate"]],
    [t("Protect"), ["redact"]],
  ]],
  ["edit", t("Edit"), [
    [t("Text"), ["text", "edittext", "whiteout"]],
    [t("Insert"), ["image", "shapes", "draw", "stamp", "attachments"]],
    [t("Links"), ["link", ".weblinks"]],
    [t("Bookmarks"), ["addbookmark", ".autobookmarks", ".bookmarkperfile"]],
    [t("Pages"), ["numbers", "watermark", "background"]],
    [t("Find"), ["find"]],
  ]],
  ["comment", t("Comment"), [
    [t("Mark text"), ["highlight", ".underline", ".strike", ".squiggly", ".replace", ".insert"]],
    [t("Comment"), ["note", "textbox", "callout"]],
    [t("Draw"), ["draw", "shapes", ".cloud", ".polygon"]],
    [t("Stamp"), ["stamp"]],
    [t("Comments"), ["comments", ".summary", ".hidecomments"]],
    [t("Review"), [".importcomments", ".exportcomments", ".mailcomments"]],
  ]],
  ["sign", t("Fill & Sign"), [
    [t("Fill in"), ["fill", "text", ".clearform"]],
    [t("Sign"), ["sign", "esign"]],
    [t("Stamp"), ["stamp"]],
    [t("Make a form"), ["fields", "findfields", ".ftext", ".fcheck", ".fradio", ".fchoice", ".fdate", ".fsign"]],
    [t("Form data"), [".importdata", ".exportdata", ".collectdata"]],
    [t("Check"), ["signatures"]],
  ]],
  ["protect", t("Protect"), [
    [t("Remove"), ["redact", "whiteout"]],
    [t("Check"), ["safe", ".hiddentext", ".hiddeninfo", ".personal"]],
    [t("Lock"), ["protect", "restrict", "protectmany"]],
  ]],
  ["pages", t("Pages"), [
    [t("Organize"), ["pages", ".rotl", ".rotr", ".duplicate", ".reverse", ".interleave"]],
    [t("Insert"), [".blankpage", ".addfiles", ".replacepages"]],
    [t("Change"), ["crop", "numbers", "watermark", ".pagesize", ".headerfooter", ".bates", ".labels", ".transitions", ".background"]],
    [t("Split"), [".extractpage", ".split"]],
  ]],
  ["convert", t("Convert"), [
    [t("Create"), ["write", "imagestopdf", "einvoice", "newblank", "fromclipboard"]],
    [t("Export"), ["convert", "exportimages"]],
    [t("Improve"), ["ocr", "compress"]],
    [t("Compare"), ["compare"]],
  ]],
  ["view", t("View"), [
    [t("Zoom"), ["fitwidth", "fitpage", ".zoomin", ".zoomout"]],
    [t("Page display"), ["readmode", "twopages", "fullscreen", "night", ".onepage", ".cover", ".reverseview"]],
    [t("Read"), ["textview", "readaloud"]],
    [t("Helpers"), [".loupe", ".rulers", ".wordcount"]],
    [t("Document"), ["find", "props"]],
  ]],
  ["favs", t("Favourites"), [[t("Favourites"), favourites()]]],
];

function ribbonButton(id, empty, small) {
  const cls = "rb-btn" + (small ? " small" : "");
  const size = small ? 16 : 22;
  const tool = toolById(id);
  if (tool) {
    const pressed = !empty && (tool.on ? tool.on() : !tool.action && ribbonPressed(tool));
    return h("button", { type: "button", class: cls, "data-tool": tool.id, "aria-pressed": String(pressed),
      title: empty && !tool.always ? t("{label}: open a PDF first", { label: tool.label }) : tool.hint || tool.label,
      onclick: () => { endPeek(); ribbonPick(tool); activateTool(tool); renderCtx(); } }, icon(tool.icon, size), h("span", { class: "lbl" }, tool.short || tool.label));
  }
  const x = RB_EXTRA[id];
  if (!x) return null;
  const disabled = !empty && x.enabled ? !x.enabled() : false;
  return h("button", { type: "button", class: cls, "data-action": id, "aria-pressed": x.on ? String(!empty && x.on()) : null, disabled: disabled || null,
    title: empty && !x.always ? t("{label}: open a PDF first", { label: x.label() }) : x.label(),
    onclick: () => {
      endPeek();
      if (!x.always && !state.pages.length) return chooseFiles({ images: false, intent: { after: () => x.run() } });
      x.run();
    } }, icon(x.icon, size), h("span", { class: "lbl" }, x.label()));
}

function ribbonGroup([glabel, ids], empty) {
  const items = [];
  let col = null;
  for (const raw of ids) {
    const small = raw.startsWith(".");
    const b = ribbonButton(small ? raw.slice(1) : raw, empty, small);
    if (!b) continue;
    if (!small) { col = null; items.push(b); continue; }
    if (!col || col.childElementCount === 3) { col = h("div", { class: "rb-col" }); items.push(col); }
    col.append(b);
  }
  return h("div", { class: "rb-group", role: "group", "aria-label": glabel },
    h("div", { class: "rb-btns" }, items),
    h("div", { class: "rb-glabel", "aria-hidden": "true" }, glabel));
}

function endPeek() {
  if (!ribbonPeek) return;
  ribbonPeek = false;
  requestAnimationFrame(() => renderRail());
}

// Re-drawing the tool bar replaces its buttons: the keyboard focus goes back to the same button.
function focusKey(el) {
  if (!el || !$("#rail").contains(el)) return null;
  if (el.id) return "#" + el.id;
  if (el.dataset.tool) return `[data-tool="${el.dataset.tool}"]`;
  if (el.dataset.action) return `[data-action="${el.dataset.action}"]`;
  if (el.classList.contains("rb-collapse")) return ".rb-collapse";
  if (el.classList.contains("rail-toggle")) return ".rail-toggle";
  return null;
}

// a window too narrow for every name: the small buttons keep only their icon
function fitRibbon() {
  const bar = $("#rbpanel");
  if (!bar || bar.hidden) return;
  bar.classList.remove("tight");
  if (bar.scrollWidth > bar.clientWidth + 1) bar.classList.add("tight");
}
window.addEventListener("resize", debounce(() => { if (useRibbon()) fitRibbon(); }, 120));

function renderRibbon() {
  const rail = $("#rail");
  const keep = focusKey(document.activeElement);
  const tabs = RIBBON();
  if (!tabs.some(([id]) => id === ribbonTab)) ribbonTab = "home";
  const empty = !state.pages.length;
  const onTabKey = (e) => {
    const ids = tabs.map(([id]) => id);
    let i = ids.indexOf(ribbonTab);
    if (e.key === "ArrowRight") i = (i + 1) % ids.length;
    else if (e.key === "ArrowLeft") i = (i - 1 + ids.length) % ids.length;
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = ids.length - 1;
    else if (e.key === "ArrowDown" && (!ribbonCollapsed || ribbonPeek)) { e.preventDefault(); $("#rbpanel button:not(:disabled)")?.focus(); return; }
    else return;
    e.preventDefault();
    ribbonTab = ids[i];
    renderRibbon();
    $("#rbtab-" + ribbonTab)?.focus();
  };
  // the tab list holds only the tabs (ARIA); the collapse button sits next to it
  const tablist = h("div", { class: "rb-head" },
    h("div", { class: "rb-tabs", role: "tablist", "aria-label": t("Tool tabs") },
      tabs.map(([id, label]) => h("button", {
        type: "button", role: "tab", id: "rbtab-" + id, "aria-selected": String(id === ribbonTab), "aria-controls": "rbpanel", tabindex: id === ribbonTab ? "0" : "-1",
        onclick: () => { if (ribbonCollapsed) ribbonPeek = !(ribbonPeek && ribbonTab === id); ribbonTab = id; renderRibbon(); },
        ondblclick: () => setRibbonCollapsed(!ribbonCollapsed),
        onkeydown: onTabKey,
      }, h("span", { class: "rb-tl", "data-label": label }, label)))),
    h("button", { type: "button", class: "rb-collapse ghost icon", "aria-pressed": String(ribbonCollapsed),
      title: ribbonCollapsed ? t("Keep the ribbon open (Ctrl+F1)") : t("Collapse the ribbon to the tab names (Ctrl+F1)"),
      "aria-label": ribbonCollapsed ? t("Keep the ribbon open") : t("Collapse the ribbon"),
      onclick: () => setRibbonCollapsed(!ribbonCollapsed) }, icon(ribbonCollapsed ? "chevdown" : "chevup", 18)));
  const groups = tabs.find(([id]) => id === ribbonTab)[2];
  const show = !ribbonCollapsed || ribbonPeek;
  const noFavs = ribbonTab === "favs" && !favourites().length;
  const bar = h("div", { class: "rb-bar" + (ribbonCollapsed && ribbonPeek ? " peek" : ""), id: "rbpanel", role: "tabpanel", "aria-labelledby": "rbtab-" + ribbonTab, hidden: !show || null, oncontextmenu: ribbonMenu },
    noFavs ? h("p", { class: "rb-empty muted" }, icon("star", 18), t("Your own set of tools: right-click any button on the other tabs and choose Add to Favourites.")) : groups.map((g) => ribbonGroup(g, empty)));
  rail.replaceChildren(tablist, bar);
  fitRibbon();
  if (keep) rail.querySelector(keep)?.focus();
}
// a peeking ribbon closes when you click elsewhere, or with Esc
document.addEventListener("pointerdown", (e) => { if (ribbonPeek && !$("#rail").contains(e.target)) { ribbonPeek = false; renderRail(); } }, true);

export function setTool(id) {
  finishEdit();
  cancelPlacing();
  state.tool = id;
  app.dataset.tool = id;
  if (state.selection) select(null);
  emit("tool");
  renderRail();
  renderCtx();
}

// Attempts the browser blocked because of the page's security policy (counted for the privacy panel).
let blockedByPolicy = 0;
document.addEventListener("securitypolicyviolation", () => { blockedByPolicy++; });

// "Nothing leaves your device", shown instead of only said: every address the page and the PDF worker
// have loaded since the app opened, how many of them are somewhere else (0), and how to check it yourself.
function privacyPanel() {
  const own = location.origin;
  const outsideOf = (urls) => urls.filter((u) => { try { const x = new URL(u); return x.origin !== own && !["blob:", "data:"].includes(x.protocol); } catch { return false; } });
  const counts = h("div", { class: "result proof" });
  const status = h("p", { class: "muted" });
  const body = h("div", { class: "options privacy-proof" },
    h("p", {}, t("Anchor PDF opens, changes and saves your files on this device. Here you can see it for yourself.")),
    counts,
    status,
    h("h3", {}, t("The rule behind it")),
    h("p", {}, t("The page tells the browser to refuse every connection to another address (its security policy: connect-src 'self'). The browser enforces that rule itself, so not even a bug or a strange PDF could send your files anywhere. The background part that reads PDFs checks every address too, and only loads the app's own files.")),
    h("h3", {}, t("Check it yourself")),
    h("ul", { class: "safe-list" },
      h("li", {}, t("Turn off Wi-Fi or switch on airplane mode, and keep working: opening, editing, redacting and saving all still work.")),
      h("li", {}, t("Press F12 and open the Network tab: every line comes from this app's own address, also while you work.")),
      h("li", {}, t("Read the code of this exact version: "), h("a", { href: SOURCE_OF_BUILD, target: "_blank", rel: "noopener" }, BUILD === "dev" ? t("source code") : t("version {version}, build {build}", { version: APP_VERSION, build: BUILD })))));
  async function render() {
    const page = performance.getEntriesByType("resource").map((e) => e.name);
    let worker = { urls: [], blocked: 0 };
    try { worker = await call("network", []); } catch { /* the worker answers when it is free */ }
    const all = [location.href, ...page, ...worker.urls];
    const outside = outsideOf(all);
    counts.replaceChildren(
      h("div", {}, h("strong", {}, String(all.length - outside.length)), h("span", {}, t("files loaded from the app's own address"))),
      h("div", { class: outside.length ? "bad" : "good" }, h("strong", {}, String(outside.length)), h("span", {}, t("connections to anywhere else"))),
      h("div", {}, h("strong", {}, String(blockedByPolicy + worker.blocked)), h("span", {}, t("attempts blocked"))));
    status.textContent = navigator.onLine ? t("Counted since you opened Anchor PDF. It updates while this panel is open.") : t("You are offline right now, and everything still works.");
  }
  openDialog({ panel: "privacy", title: t("Nothing leaves your device"), body });
  render();
  const timer = setInterval(() => { if (!document.body.contains(body)) clearInterval(timer); else render(); }, 2000);
}

// What the Safe to send panel needs from the app: showing a spot on a page, and opening the clean copy.
function safeHooks() {
  return {
    show: (key, rect) => { if (state.view !== "edit") setView("edit"); scrollToRect(key, rect); },
    open: (file) => openFiles([file], { newTab: true }),
  };
}

function setView(view) {
  if (view === state.view) return;
  finishEdit();
  closePopover();
  if (state.view === "compare" && view !== "compare" && isComparing()) closeCompare(false);
  state.view = view;
  app.dataset.view = view;
  $("#organizer").hidden = view !== "organize";
  $("#viewer").hidden = view === "organize" || view === "compare";
  $("#comparer").hidden = view !== "compare";
  if (view === "organize") renderOrganizer();
  if (view === "edit") {
    requestAnimationFrame(() => { if (state.fit) fitZoom(); redrawAll(); scrollToPage(state.currentPage); });
  }
  renderRail();
  renderCtx();
  emit("view");
}

/* ---------- context bar: options for the tool or the selected item ---------- */

const COLORS = ["#111111", "#1d4ed8", "#d32f2f", "#0b7a3e", "#f57c00", "#7c3aed"];
const HL_COLORS = ["#ffd400", "#7ee081", "#7cc7ff", "#ff9ecf"];

// The quick colours, then the current colour when it came from the palette, then "More colours".
function swatches(list, current, onPick) {
  const cur = (current || "").toLowerCase();
  const wrap = h("span", { class: "swatches", role: "group", "aria-label": t("Colour") });
  const button = (c) => h("button", { type: "button", class: "swatch", "data-color": c.toLowerCase(), style: { background: c }, title: colourName(c), "aria-label": colourName(c), "aria-pressed": String(c.toLowerCase() === cur), onclick: () => onPick(c) });
  for (const c of list) wrap.append(button(c));
  if (/^#[0-9a-f]{6}$/.test(cur) && !list.some((c) => c.toLowerCase() === cur)) wrap.append(button(cur));
  const more = h("button", { type: "button", class: "swatch more", title: t("More colours"), "aria-label": t("More colours"), "aria-haspopup": "dialog", onclick: () => openPalette(more, cur, onPick) });
  wrap.append(more);
  return wrap;
}

function seg(options, current, onPick, label) {
  return h("span", { class: "seg", role: "radiogroup", "aria-label": label }, options.map(([v, text, ic]) =>
    h("button", { type: "button", "aria-pressed": String(v === current), title: text, "aria-label": ic ? text : null, onclick: () => onPick(v) }, ic ? icon(ic, 18) : text)));
}

// Text boxes and callouts: the colour of the words and the border, the size, the fill, a border or not.
const FILLS = ["", "#fff3b0", "#ffffff", "#dbeafe", "#dcfce7", "#fde2e4"];
function boxControls(get, set) {
  const s = get();
  const cur = (s.fill || "").toLowerCase();
  return [
    swatches(COLORS, s.color, (c) => set({ color: c })),
    h("label", {}, t("Size"), h("select", { onchange: (e) => set({ size: Number(e.target.value) }) }, [8, 9, 10, 11, 12, 14, 16, 18, 20, 24].map((n) => h("option", { value: n, selected: n === (s.size || 12) }, `${n} pt`)))),
    h("span", { class: "swatches fills", role: "group", "aria-label": t("Fill") }, FILLS.map((c) => h("button", { type: "button", class: "swatch" + (c ? "" : " nofill"), style: c ? { background: c } : {}, title: c ? colourName(c) : t("No fill"), "aria-label": c ? t("Fill: {colour}", { colour: colourName(c) }) : t("No fill"), "aria-pressed": String(cur === c), onclick: () => set({ fill: c }) }))),
    h("label", {}, h("input", { type: "checkbox", checked: (s.border ?? 1) > 0, onchange: (e) => set({ border: e.target.checked ? 1 : 0 }) }), t("Border")),
  ];
}

function textControls(get, set) {
  const s = get();
  const fam = FAMILIES.find((f) => f.id === s.family) || FAMILIES[0];
  const size = h("input", { type: "number", min: 4, max: 200, step: 1, value: s.size, "aria-label": t("Font size") });
  size.addEventListener("change", () => set({ size: clamp(Number(size.value) || 12, 4, 200) }));
  // an edited line can keep the document's own font (first in the list); picking another font, bold or
  // italic switches to the open fonts
  const own = Boolean(s.own) && !s.angle;
  const useOwn = own && s.useOwn !== false;
  const leave = own ? { useOwn: false } : {};
  const options = FAMILIES.map((f) => h("option", { value: f.id, selected: !useOwn && f.id === s.family }, f.label));
  if (own) options.unshift(h("option", { value: "__own", selected: useOwn }, t("Document font ({name})", { name: ownFontName(s.own.name) })));
  const pressed = (on) => (on ? { background: "var(--brand-soft)" } : {});
  return [
    h("select", { "aria-label": t("Font"), onchange: (e) => {
      const f = e.target.value;
      if (f === "__own") return set({ useOwn: true });
      const nf = FAMILIES.find((x) => x.id === f);
      ensureFont(fontKey(f, nf?.bold && s.bold, nf?.italic && s.italic));
      set({ family: f, bold: nf?.bold ? s.bold : false, italic: nf?.italic ? s.italic : false, ...leave });
    } }, options),
    h("button", { type: "button", class: "icon", title: t("Bold"), "aria-label": t("Bold"), "aria-pressed": String(Boolean(s.bold) && !useOwn), disabled: !fam.bold, onclick: () => set({ bold: useOwn ? true : !s.bold, ...leave }), style: pressed(s.bold && !useOwn) }, icon("bold", 18)),
    h("button", { type: "button", class: "icon", title: t("Italic"), "aria-label": t("Italic"), "aria-pressed": String(Boolean(s.italic) && !useOwn), disabled: !fam.italic, onclick: () => set({ italic: useOwn ? true : !s.italic, ...leave }), style: pressed(s.italic && !useOwn) }, icon("italic", 18)),
    h("label", {}, t("Size"), size),
    swatches(COLORS, s.color, (c) => set({ color: c })),
  ];
}

function renderCtx() {
  const bar = $("#ctxbar");
  const parts = [];
  let hide = false;
  const sel = state.selection;
  const o = sel ? (state.objects[sel.key] || []).find((x) => x.id === sel.id) : null;
  if (state.view === "organize") {
    parts.push(h("span", { class: "hint" }, t("Drag pages to reorder them. Select pages with click, Ctrl+click or Shift+click.")));
  } else if (o) {
    const names = { field: FIELD_NAMES()[o.kind], text: t("Text"), edittext: t("Edited text"), image: t("Picture"), rect: t("Rectangle"), ellipse: t("Ellipse"), line: t("Line"), ink: t("Drawing"), whiteout: "White-out", redact: t("Redaction"), highlight: MARK_NAMES()[o.style || "highlight"], note: t("Comment"), caret: MARK_NAMES().insert, textbox: o.callout ? t("Callout") : t("Text box"), cloud: t("Cloud"), polygon: t("Polygon"), link: t("Link") };
    parts.push(h("strong", {}, names[o.type] || t("Item")));
    if (o.type === "text" || o.type === "edittext") {
      parts.push(...textControls(() => o, (patch) => { updateSelected(t("Change text style"), (x) => Object.assign(x, patch)); renderCtx(); }));
      parts.push(h("button", { type: "button", class: "secondary", onclick: () => startEdit(sel.key, o) }, t("Edit")));
    }
    if (o.type === "textbox") {
      parts.push(...boxControls(() => o, (patch) => { updateSelected(t("Change text box"), (x) => Object.assign(x, patch)); renderCtx(); }));
      parts.push(h("button", { type: "button", class: "secondary", onclick: () => editTextbox(sel.key, o) }, t("Edit")));
    }
    if (o.type === "field") {
      parts.push(fieldQuick(sel.key, o));
      parts.push(h("button", { type: "button", class: "secondary", onclick: () => fieldPanel(sel.key, o.id) }, icon("props", 18), t("Properties…")));
    }
    if (o.type === "caret") {
      parts.push(swatches(COLORS, o.color, (c) => { updateSelected(t("Change colour"), (x) => (x.color = c)); renderCtx(); }));
      parts.push(h("button", { type: "button", class: "secondary", onclick: () => openComment(sel.key, o.id) }, t("Words…")));
    }
    if (o.type === "link") parts.push(...linkControls(o, seg));
    if (["rect", "ellipse", "line", "ink", "cloud", "polygon"].includes(o.type)) {
      parts.push(swatches(COLORS, o.stroke, (c) => { updateSelected(t("Change colour"), (x) => (x.stroke = c)); renderCtx(); }));
      parts.push(h("label", {}, t("Line"), h("select", { onchange: (e) => updateSelected(t("Change line"), (x) => (x.lineWidth = Number(e.target.value))) }, [1, 2, 3, 5, 8].map((w) => h("option", { value: w, selected: w === o.lineWidth }, `${w} pt`)))));
    }
    if (o.type === "rect" || o.type === "ellipse" || o.type === "cloud" || o.type === "polygon") {
      parts.push(h("label", {}, h("input", { type: "checkbox", checked: Boolean(o.fill), onchange: (e) => { updateSelected(t("Change fill"), (x) => (x.fill = e.target.checked ? x.stroke : null)); } }), t("Filled")));
    }
    if (o.type === "highlight") {
      parts.push(swatches(o.style ? COLORS : HL_COLORS, o.color, (c) => { updateSelected(t("Change colour"), (x) => (x.color = c)); renderCtx(); }));
      parts.push(h("button", { type: "button", class: "secondary", onclick: () => openComment(sel.key, o.id) }, o.style === "replace" ? t("New words…") : t("Comment…")));
    }
    if (o.type === "image") {
      parts.push(h("label", {}, t("Opacity"), h("input", { type: "range", min: 0.1, max: 1, step: 0.05, value: o.opacity ?? 1, style: { width: "110px" }, onchange: (e) => updateSelected(t("Change opacity"), (x) => (x.opacity = Number(e.target.value))) })));
      parts.push(h("span", { class: "hint" }, t("Drag a corner to resize. Hold Shift to stretch.")));
    }
    if (["image", "text", "ink", "rect", "ellipse", "line", "cloud", "textbox", "polygon", "link"].includes(o.type) && state.pages.length > 1) {
      parts.push(h("button", { type: "button", class: "secondary", title: t("Put a copy at the same place on every other page"), onclick: () => copyToAllPages(sel.key, sel.id) }, icon("allpages", 18), t("On every page")));
    }
    if (o.type === "redact") parts.push(h("span", { class: "hint" }, t("Removed for good when you download.")));
    if (o.type === "whiteout") parts.push(h("span", { class: "hint" }, t("Hides what is under it, but does not delete it.")));
    parts.push(h("span", { class: "grow" }));
    parts.push(h("button", { type: "button", class: "ghost danger", onclick: () => deleteSelected() }, icon("trash", 18), t("Delete")));
  } else {
    const cur = TOOLS.find((x) => x.id === state.tool);
    const st = state.style;
    if (state.tool === "text") parts.push(...textControls(() => st.text, (patch) => { Object.assign(st.text, patch); renderCtx(); }));
    else if (state.tool === "draw") {
      parts.push(swatches(COLORS, st.draw.color, (c) => { st.draw.color = c; renderCtx(); }));
      parts.push(h("label", {}, t("Pen"), h("select", { onchange: (e) => (st.draw.width = Number(e.target.value)) }, [1, 2, 3, 5, 8, 12].map((w) => h("option", { value: w, selected: w === st.draw.width }, `${w} pt`)))));
    } else if (state.tool === "shapes") {
      parts.push(seg([["rect", t("Rectangle"), "rect"], ["ellipse", t("Ellipse"), "ellipse"], ["line", t("Line"), "line"], ["arrow", t("Arrow"), "arrow"], ["cloud", t("Cloud"), "cloud"], ["polygon", t("Polygon"), "polygon"]], st.shape.kind, (k) => { finishPolygon(); st.shape.kind = k; renderCtx(); renderRail(); }, t("Shape")));
      parts.push(swatches(COLORS, st.shape.color, (c) => { st.shape.color = c; if (st.shape.fill) st.shape.fill = c; renderCtx(); }));
      parts.push(h("label", {}, t("Line"), h("select", { onchange: (e) => (st.shape.width = Number(e.target.value)) }, [1, 2, 3, 5, 8].map((w) => h("option", { value: w, selected: w === st.shape.width }, `${w} pt`)))));
      if (["rect", "ellipse", "cloud", "polygon"].includes(st.shape.kind)) parts.push(h("label", {}, h("input", { type: "checkbox", checked: Boolean(st.shape.fill), onchange: (e) => (st.shape.fill = e.target.checked ? st.shape.color : "") }), t("Filled")));
    } else if (state.tool === "highlight") {
      const hs = st.highlight;
      parts.push(seg(["highlight", "underline", "strike", "squiggly", "replace", "insert"].map((k) => [k, MARK_NAMES()[k], k]), hs.kind, (k) => { hs.kind = k; renderCtx(); renderRail(); }, t("Kind of mark")));
      if (hs.kind === "highlight") parts.push(swatches(HL_COLORS, hs.color, (c) => { hs.color = c; renderCtx(); }));
      else parts.push(swatches(COLORS, hs.colors[hs.kind], (c) => { hs.colors[hs.kind] = c; renderCtx(); }));
    } else if (state.tool === "fields") {
      const fs = st.field;
      parts.push(seg(FIELD_KINDS.map((k) => [k, FIELD_NAMES()[k], FIELD_ICONS[k]]), fs.kind, (k) => { fs.kind = k; renderCtx(); renderRail(); }, t("Kind of field")));
      if (fs.kind === "date") parts.push(h("label", {}, t("Date format"), h("select", { onchange: (e) => (fs.dateFmt = e.target.value) }, DATE_FORMATS.map((f) => h("option", { value: f, selected: f === fs.dateFmt }, f.toUpperCase())))));
      if (fieldCount()) parts.push(h("button", { type: "button", class: "secondary", onclick: tryForm }, icon("open", 18), t("Try the form")));
    } else if (state.tool === "note") {
      const ns = st.note;
      parts.push(seg([["note", t("Sticky note"), "note"], ["textbox", t("Text box"), "textbox"], ["callout", t("Callout"), "callout"]], ns.kind, (k) => { ns.kind = k; renderCtx(); renderRail(); }, t("Kind of comment")));
      if (ns.kind !== "note") parts.push(...boxControls(() => st.textbox, (patch) => { Object.assign(st.textbox, patch); renderCtx(); }));
    } else if (state.tool === "fill") {
      parts.push(...fillControls(st.fill, renderCtx, { swatches, seg, colors: COLORS }));
      parts.push(h("button", { type: "button", class: "secondary", onclick: () => togglePanel("stamp", stampDialog) }, icon("stamp", 18), t("Stamp…")));
    }
    let hint = cur?.hint;
    if (state.tool === "highlight") hint = { insert: t("Click between two words where new words should go."), replace: t("Drag across the words to replace, then type the new ones."), underline: t("Drag across the words to underline."), strike: t("Drag across the words to strike out."), squiggly: t("Drag across the words to mark with a wavy line.") }[st.highlight.kind] || hint;
    if (state.tool === "note") hint = { textbox: t("Drag a box on the page, or click, then type."), callout: t("Click the spot the arrow points at, then type. Drag the box to move it.") }[st.note.kind] || hint;
    if (state.tool === "shapes" && st.shape.kind === "polygon") hint = t("Click each corner. Double-click, press Enter or click the first corner to finish.");
    if (state.tool === "link") parts.push(h("button", { type: "button", class: "secondary", title: t("Every web and e-mail address in the text becomes a link"), onclick: () => linksFromAddresses() }, icon("weblinks", 18), t("Links from web addresses")));
    if (hint) parts.push(h("span", { class: "hint" }, hint));
    // Reading with Select or Hand: no bar, so the page has the room (the hint is the button's tooltip, Find is Ctrl+F)
    hide = ["select", "hand"].includes(state.tool);
    parts.push(h("span", { class: "grow" }));
    if (state.tool === "redact") parts.push(h("button", { type: "button", class: "secondary", onclick: () => openFind(true) }, icon("search", 18), t("Find words to redact")));
    else parts.push(h("button", { type: "button", class: "ghost", title: t("Find (Ctrl+F)"), onclick: () => openFind() }, icon("search", 18), t("Find")));
  }
  bar.replaceChildren(...parts);
  bar.hidden = hide;
}

/* ======================================================================
   Opening files
   ====================================================================== */

const MIME = { pdf: "application/pdf", xps: "application/oxps", epub: "application/epub+zip", cbz: "application/vnd.comicbook+zip", svg: "image/svg+xml", tiff: "image/tiff", txt: "text/plain" };

const ALL_TYPES = ".pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.xps,.oxps,.epub,.cbz,.svg,.heic,.heif,.avif,.xml,.txt,application/pdf,image/*,text/plain";
const XML_TYPES = ".xml,application/xml,text/xml";
let pendingInsert = null;

const PICK_TYPES = [{ description: t("PDFs and images"), accept: {
  "application/pdf": [".pdf"],
  "image/*": [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".avif", ".svg"],
  "application/oxps": [".xps", ".oxps"],
  "application/epub+zip": [".epub"],
  "application/vnd.comicbook+zip": [".cbz"],
  "application/xml": [".xml"],
} }];

async function pickWithHandles({ intent, insertAt, newTab }) {
  let handles;
  try {
    handles = await window.showOpenFilePicker({ multiple: true, types: PICK_TYPES, excludeAcceptAllOption: false });
  } catch (err) {
    if (err?.name !== "AbortError") toast(t("Could not open the file picker: ") + err.message, "error");
    return;
  }
  const files = await Promise.all(handles.map((x) => x.getFile()));
  if (!files.length) return;
  pendingIntent = intent;
  openFiles(files, { insertAt, newTab, handle: handles.length === 1 ? handles[0] : null });
}

function chooseFiles({ images = false, einvoice = false, intent = null, insertAt = null, newTab = false } = {}) {
  if (!images && !einvoice && canPickFiles()) return pickWithHandles({ intent, insertAt, newTab });
  pendingIntent = intent;
  pendingInsert = insertAt;
  pendingNewTab = newTab;
  const input = $("#filePicker");
  input.accept = images ? "image/*,.heic,.heif" : einvoice ? XML_TYPES : ALL_TYPES;
  input.value = "";
  input.click();
}

function wireFilePicker() {
  const input = $("#filePicker");
  input.addEventListener("change", () => {
    const files = [...input.files];
    input.value = "";
    input.accept = ALL_TYPES;
    const insertAt = pendingInsert;
    const newTab = pendingNewTab;
    pendingInsert = null;
    pendingNewTab = false;
    if (!files.length) return;
    openFiles(files, { insertAt, newTab });
  });
}

// A new document with one empty page (A4, or US Letter where people use it), in a tab of its own.
async function newBlankDocument() {
  const [w, ht] = usCustomary() ? [612, 792] : [595.28, 841.89];
  const prevTab = state.pages.length ? beginTab() : null;
  try {
    await startWorker();
    const info = await call("blank", [w, ht]);
    info.size = 0;
    state.sources.set(info.id, info);
    ensureTab();
    state.fileName = t("Untitled") + ".pdf";
    state.pages = [{ key: newKey(), src: info.id, index: 0, w, h: ht }];
    state.fileHandle = null;
    state.currentPage = 0;
    state.fit = "width";
    history.clear();
    emit("pages");
    setView("edit");
    renderDocName();
    renderSaveButton();
    toast(t("A new blank PDF. Add text, pictures or pages, then download it."), "ok");
  } catch (err) {
    if (prevTab) cancelTab(prevTab);
    toast(t("Could not make a blank PDF: ") + err.message, "error");
  }
}

async function openFiles(fileList, { insertAt = null, handle = null, newTab = false } = {}) {
  let files = [...fileList];
  if (!files.length) return;
  const intent = pendingIntent;
  pendingIntent = null;
  // e-invoices (UBL XML) each become a readable PDF in a tab of their own
  if (files.some(isXmlFile)) {
    for (const f of files.filter(isXmlFile)) await openEInvoice(f);
    files = files.filter((f) => !isXmlFile(f));
    if (!files.length) return;
  }
  const added = [];
  const failed = [];
  // A new tab when a document is already open: the current one waits, untouched, in its own tab.
  const prevTab = newTab && state.pages.length ? beginTab() : null;
  const firstOpen = state.pages.length === 0;
  let singlePdf = false;
  try {
    busy(files.length > 1 ? t("Opening {length} files…", { length: files.length }) : t("Opening {name}…", { name: files[0].name }));
    await startWorker();
    for (const [n, f] of files.entries()) {
      if (files.length > 1) busy(t("Opening {name} ({1} of {length})…", { name: f.name, "1": n + 1, length: files.length }), n / files.length);
      try {
        let bytes = await readFile(f);
        const size = bytes.length;
        const kind = kindOf(f, bytes);
        let info;
        if (kind === "pdf" && files.length === 1) singlePdf = true;
        if (["pdf", "xps", "epub", "cbz", "svg", "tiff", "txt"].includes(kind)) {
          info = await call("open", [bytes, f.name, MIME[kind]], { transfer: [bytes.buffer] });
          let wrong = false, password = null;
          while (info.needsPassword) {
            busy(false);
            password = await askPassword(f.name, wrong);
            if (password == null) { await call("close", [info.id]); info = null; break; }
            busy(t("Opening {name}…", { name: f.name }));
            const r = await call("unlock", [info.id, password]);
            wrong = Boolean(r.wrongPassword);
            info = r.wrongPassword ? { ...info, needsPassword: true } : r;
          }
          if (!info) continue;
          if (password) info.password = password;
        } else if (["jpeg", "png", "gif", "bmp", "webp", "avif", "heic"].includes(kind)) {
          if (kind === "jpeg" && jpegOrientation(bytes) !== 1) bytes = await normalizeImage(bytes, "image/jpeg");
          else if (["webp", "avif", "heic", "gif", "bmp"].includes(kind)) {
            try { bytes = await normalizeImage(bytes, f.type || `image/${kind}`); } catch { if (kind === "heic") throw new Error(t("this browser cannot read iPhone HEIC photos. Save them as JPG first, or use Safari.")); throw new Error(t("this image format is not supported by your browser")); }
          }
          info = await call("openImage", [bytes, f.name, { size: "a4", margin: 0 }]);
        } else {
          failed.push(t("{name} (not a PDF or image)", { name: f.name }));
          continue;
        }
        info.size = size;
        state.sources.set(info.id, info);
        for (let i = 0; i < info.pageCount; i++) added.push({ key: newKey(), src: info.id, index: i, w: info.pages[i].w, h: info.pages[i].h });
        if (info.encrypted && info.password && !state.settings.security) state.settings.security = { userPassword: info.password, ownerPassword: info.password, fromSource: true };
      } catch (err) {
        console.error(err);
        failed.push(`${f.name} (${err.message})`);
      }
    }
  } catch (err) {
    failed.push(err.message);
  } finally {
    busy(false);
  }
  if (failed.length) toast(t("Could not open ") + failed.join(", "), "error", 8000);
  if (!added.length) {
    if (prevTab) cancelTab(prevTab);
    return;
  }
  ensureTab();

  if (firstOpen) {
    state.fileName = files.length === 1 ? files[0].name : added.length && new Set(added.map((p) => p.src)).size > 1 ? "Merged.pdf" : files[0].name;
    if (!/\.pdf$/i.test(state.fileName)) state.fileName = baseName(state.fileName) + ".pdf";
    state.pages = added;
    state.fileHandle = singlePdf && handle ? handle : null;
    state.currentPage = 0;
    state.fit = "width";
    history.clear();
    emit("pages");
    setView(intent?.view || "edit");
    if (intent?.tool) setTool(intent.tool);
    checkScanned();
    if (singlePdf && handle) rememberRecent(handle, files[0], added.length, added[0].src);
    noteUse();
  } else {
    const pages = [...state.pages];
    const at = insertAt == null ? pages.length : insertAt;
    pages.splice(at, 0, ...added);
    setPages(pages, tn(added.length, "Add {n} page", "Add {n} pages"));
    toast(tn(added.length, "Added {n} page.", "Added {n} pages."), "ok");
    if (state.view === "edit") setTimeout(() => scrollToPage(at), 60);
    if (state.fileName !== "Merged.pdf" && new Set(state.pages.map((p) => p.src)).size > 1 && !state.renamed) state.fileName = baseName(state.fileName) + " (merged).pdf";
  }
  renderDocName();
  renderSaveButton();
  if (added.some((p) => state.sources.get(p.src)?.hasForm)) toast(t("This PDF has form fields: click a field to fill it in."), "info", 6000);
  intent?.after?.();
}

/* ======================================================================
   Page rotation (keeps what you added in the right place)
   ====================================================================== */

function rotPoint(x, y, w, ht, d) {
  if (d === 90) return [ht - y, x];
  if (d === 270) return [y, w - x];
  if (d === 180) return [w - x, ht - y];
  return [x, y];
}

function rotBox(x, y, bw, bh, w, ht, d) {
  const [ax, ay] = rotPoint(x, y, w, ht, d), [bx, by] = rotPoint(x + bw, y + bh, w, ht, d);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

function rotQuad(q, w, ht, d) {
  const pts = [0, 2, 4, 6].map((i) => rotPoint(q[i], q[i + 1], w, ht, d));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys);
  return [x0, y0, x1, y0, x0, y1, x1, y1];
}

const normAngle = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

function rotateObjects(key, w, ht, delta) {
  const d = ((delta % 360) + 360) % 360;
  const list = state.objects[key];
  if (!list || !list.length) return;
  for (const o of list) {
    switch (o.type) {
      case "text": case "edittext": case "image": {
        [o.x, o.y] = rotPoint(o.x, o.y, w, ht, d);
        o.angle = normAngle((o.angle || 0) - d);
        if (o.cover) Object.assign(o.cover, rotBox(o.cover.x, o.cover.y, o.cover.w, o.cover.h, w, ht, d));
        break;
      }
      case "rect": case "ellipse": case "whiteout": case "cloud": case "field": case "link":
        Object.assign(o, rotBox(o.x, o.y, o.w, o.h, w, ht, d));
        break;
      case "polygon": {
        const out = [];
        for (let i = 0; i + 1 < o.points.length; i += 2) out.push(...rotPoint(o.points[i], o.points[i + 1], w, ht, d));
        o.points = out;
        break;
      }
      case "textbox": { // the box keeps its shape (its words stay level); its middle and the callout's tip turn
        const [cx, cy] = rotPoint(o.x + o.w / 2, o.y + o.h / 2, w, ht, d);
        o.x = cx - o.w / 2; o.y = cy - o.h / 2;
        if (o.callout) { const [tx, ty] = rotPoint(o.callout.x, o.callout.y, w, ht, d); o.callout = { x: tx, y: ty }; }
        break;
      }
      case "caret": {
        const half = (o.bottom - o.top) / 2;
        const [cx, cy] = rotPoint(o.x, o.top + half, w, ht, d);
        o.x = cx; o.top = cy - half; o.bottom = cy + half;
        break;
      }
      case "redact":
        if (o.quads) o.quads = o.quads.map((q) => rotQuad(q, w, ht, d));
        else Object.assign(o, rotBox(o.x, o.y, o.w, o.h, w, ht, d));
        break;
      case "highlight":
        o.quads = o.quads.map((q) => rotQuad(q, w, ht, d));
        break;
      case "line":
        [o.x1, o.y1] = rotPoint(o.x1, o.y1, w, ht, d);
        [o.x2, o.y2] = rotPoint(o.x2, o.y2, w, ht, d);
        break;
      case "ink":
        o.paths = o.paths.map((p) => { const out = []; for (let i = 0; i < p.length; i += 2) out.push(...rotPoint(p[i], p[i + 1], w, ht, d)); return out; });
        break;
      case "note": {
        const [cx, cy] = rotPoint(o.x + 10, o.y + 10, w, ht, d);
        o.x = cx - 10; o.y = cy - 10;
        break;
      }
      default: break;
    }
  }
}

async function rotatePages(keys, delta) {
  if (!keys.length) return;
  const apply = async (d) => {
    for (const key of keys) {
      const p = pageByKey(key);
      if (!p) continue;
      const r = await call("rotate", [p.src, p.index, d]);
      rotateObjects(key, p.w, p.h, d);
      for (const page of state.pages) if (page.src === p.src && page.index === p.index) { page.w = r.w; page.h = r.h; }
      const info = state.sources.get(p.src);
      if (info?.pages?.[p.index]) info.pages[p.index] = { w: r.w, h: r.h };
      thumbs.invalidate(key);
      emit("invalidate", key);
    }
    emit("pages");
  };
  await apply(delta);
  history.push({ label: t("Rotate"), undo: () => apply(-delta), redo: () => apply(delta) });
}

/* ======================================================================
   Find
   ====================================================================== */

let redactMode = false;

function openFind(forRedact = false) {
  redactMode = forRedact;
  $("#findbar").hidden = false;
  $("#findRedact").hidden = false;
  const i = $("#findInput");
  i.focus();
  i.select();
}

function closeFind() {
  $("#findbar").hidden = true;
  search.hits = [];
  search.current = -1;
  emit("search");
}

const runSearch = debounce(async (q) => {
  search.query = q;
  search.hits = [];
  search.current = -1;
  if (q.trim().length < 2) { emit("search"); updateFindCount(); return; }
  const order = new Map(state.pages.map((p, i) => [`${p.src}:${p.index}`, i]));
  const srcs = [...new Set(state.pages.map((p) => p.src))];
  const hits = [];
  for (const src of srcs) {
    const res = await call("search", [src, q.trim()]);
    for (const hit of res) {
      const i = order.get(`${src}:${hit.page}`);
      if (i != null) hits.push({ key: state.pages[i].key, quads: hit.quads, order: i });
    }
  }
  if (q !== search.query) return;
  hits.sort((a, b) => a.order - b.order || a.quads[0][1] - b.quads[0][1]);
  search.hits = hits;
  search.current = hits.length ? 0 : -1;
  emit("search");
  updateFindCount();
  focusHit();
}, 250);

function updateFindCount() {
  const n = search.hits.length;
  $("#findCount").textContent = search.query.trim().length < 2 ? "" : n ? t("{i} of {n}", { i: search.current + 1, n }) : t("No matches");
  $("#findRedact").disabled = !n;
  $("#findHighlight").disabled = !n;
}

// Every match gets the mark the Highlight tool has now (a highlight, unless another kind was picked).
function highlightAllHits() {
  const hits = search.hits;
  if (!hits.length) return;
  const hs = state.style.highlight;
  const kind = ["underline", "strike", "squiggly"].includes(hs.kind) ? hs.kind : "highlight";
  const color = kind === "highlight" ? hs.color : hs.colors[kind];
  const keys = [...new Set(hits.map((x) => x.key))];
  const before = Object.fromEntries(keys.map((k) => [k, clone(state.objects[k] || [])]));
  const now = Date.now();
  for (const hit of hits) (state.objects[hit.key] ||= []).push({ id: uid(), type: "highlight", style: kind === "highlight" ? "" : kind, quads: hit.quads, color, created: now });
  const after = Object.fromEntries(keys.map((k) => [k, clone(state.objects[k])]));
  history.push({
    label: t("Highlight matches"),
    undo: () => keys.forEach((k) => setObjects(k, clone(before[k]))),
    redo: () => keys.forEach((k) => setObjects(k, clone(after[k]))),
  });
  keys.forEach((k) => emit("objects", k));
  toast(tn(hits.length, "{n} match marked.", "{n} matches marked."), "ok");
}

function focusHit() {
  const hit = search.hits[search.current];
  if (!hit) return;
  if (state.view !== "edit") setView("edit");
  scrollToRect(hit.key, hit.quads[0].slice(0, 2).concat(hit.quads[0].slice(6)));
}

function stepHit(d) {
  const n = search.hits.length;
  if (!n) return;
  search.current = (search.current + d + n) % n;
  emit("search");
  updateFindCount();
  focusHit();
}

function redactAllHits() {
  const hits = search.hits;
  if (!hits.length) return;
  redactSearchConfirm(hits.length, () => {
    const keys = [...new Set(hits.map((x) => x.key))];
    const before = Object.fromEntries(keys.map((k) => [k, clone(state.objects[k] || [])]));
    for (const hit of hits) {
      const list = (state.objects[hit.key] ||= []);
      list.push({ id: Math.random().toString(36).slice(2), type: "redact", quads: hit.quads });
    }
    const after = Object.fromEntries(keys.map((k) => [k, clone(state.objects[k])]));
    history.push({
      label: t("Redact matches"),
      undo: () => keys.forEach((k) => setObjects(k, clone(before[k]))),
      redo: () => keys.forEach((k) => setObjects(k, clone(after[k]))),
    });
    keys.forEach((k) => emit("objects", k));
    toast(tn(hits.length, "{n} match marked. It is removed for good when you download.", "{n} matches marked. They are removed for good when you download."), "ok", 6000);
    closeFind();
  });
}

/* ======================================================================
   Top bar, status bar, thumbnails, menu
   ====================================================================== */

// The open documents, as tabs in the top bar.
function renderDocName() {
  const el = $("#docName");
  if (!tabs.length || (!state.pages.length && tabs.length <= 1)) {
    el.replaceChildren();
    document.title = t("Anchor PDF");
    $("#docHeading").textContent = "";
    return;
  }
  // A tab list as screen readers expect it: one stop for the Tab key, arrow keys move between the files,
  // Enter opens one and Delete closes it. The close buttons stay for the mouse.
  const moveFocus = (e, tb) => {
    const all = [...el.querySelectorAll(".doctab")];
    const i = all.findIndex((x) => x.dataset.tab === String(tb.id));
    const j = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: all.length - 1 }[e.key];
    if (j == null || !all.length) return false;
    all[(j + all.length) % all.length].focus();
    return true;
  };
  const list = h("div", { class: "doctabs", role: "tablist", "aria-label": t("Documents") }, ...tabs.map((tb) => {
    const active = tb.id === activeTab;
    const d = active ? state : tb.snap;
    const name = d.fileName || (d.pages.length ? "Untitled.pdf" : t("Opening…"));
    const n = d.pages.length;
    return h("div", {
      class: "doctab" + (active ? " active" : ""), role: "tab", "aria-selected": String(active), tabindex: active ? "0" : "-1", "data-tab": tb.id, "aria-keyshortcuts": "Delete",
      title: name + " · " + tn(n, "{n} page", "{n} pages") + (d.dirty ? t(" · changed, not saved yet") : ""),
      onclick: () => switchTab(tb.id),
      onkeydown: (e) => {
        // handled here only, so the page's own shortcuts (Delete removes a selected item) do not also fire
        if (e.key === "Enter" || e.key === " ") switchTab(tb.id);
        else if (e.key === "Delete") closeTab(tb.id);
        else if (!moveFocus(e, tb)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(tb.id); } },
    },
    // the name without ".pdf", so more of it fits; the tooltip keeps the full name
    h("span", { class: "dt-name" }, name.replace(/\.pdf$/i, "")),
    d.settings.security ? h("span", { class: "dt-lock", title: t("Saved with a password") }, icon("lock", 12)) : null,
    d.dirty ? h("span", { class: "dt-dirty", title: t("Changed, not saved yet") }) : null,
    // for the mouse; keyboards and screen readers close the tab with Delete (aria-keyshortcuts on the tab)
    h("span", { class: "dt-close", title: t("Close (middle-click)"), onclick: (e) => { e.stopPropagation(); closeTab(tb.id); } }, icon("x", 14)));
  }));
  el.replaceChildren(list, h("button", { type: "button", class: "dt-new ghost icon", title: t("Open another file in a new tab (Ctrl+O)"), "aria-label": t("Open another file in a new tab"), onclick: () => chooseFiles({ newTab: true }) }, icon("plus", 16)));
  el.querySelector(".doctab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  document.title = state.pages.length ? t("{fileName} · Anchor PDF", { fileName: state.fileName }) : t("Anchor PDF");
  $("#docHeading").textContent = state.pages.length ? state.fileName || "" : "";
}

// The page label of the current page, as other PDF readers will show it (when the user set labels).
function pageLabelNow() {
  const r = state.settings.pageLabels;
  const l = r?.length ? labelFor(r, state.currentPage) : "";
  return l && l !== String(state.currentPage + 1) ? ` (${l})` : "";
}

function renderStatus() {
  const bar = $("#statusbar");
  const n = state.pages.length;
  const input = h("input", { type: "number", min: 1, max: n, value: state.currentPage + 1, "aria-label": t("Page number") });
  input.addEventListener("change", () => scrollToPage(clamp(Number(input.value) - 1, 0, n - 1)));
  const zoomBtn = h("button", { type: "button", class: "ghost zoom-btn", title: t("Zoom options"), "aria-haspopup": "menu", onclick: () => zoomMenu(zoomBtn) }, `${Math.round(state.zoom * 100)}%`);
  bar.replaceChildren(
    h("span", {}, t("Page ")), input, h("span", {}, " " + t("of {n}", { n })), h("span", { id: "pageLabel", class: "muted" }, pageLabelNow()),
    h("span", { class: "grow" }),
    h("button", { type: "button", class: "ghost hide-sm privacy", title: t("Check that nothing leaves your device"), onclick: () => togglePanel("privacy", privacyPanel) }, icon("shield", 16), h("span", { class: "privacy-text" }, t("Files stay on this device"))),
    h("span", { class: "grow" }),
    h("button", { type: "button", class: "ghost icon", id: "btnSpread", title: state.spread ? t("Show one page at a time") : t("Show two pages side by side"), "aria-pressed": String(Boolean(state.spread)), onclick: () => setSpread(!state.spread) }, icon("twopages", 18)),
    h("button", { type: "button", class: "ghost icon", id: "btnReadMode", title: t("Read mode: only the pages (Ctrl+H)"), "aria-label": t("Read mode"), "aria-keyshortcuts": "Control+H", onclick: () => setReadMode(true) }, icon("readmode", 18)),
    h("button", { type: "button", class: "ghost icon", id: "btnReading", title: t("Full screen reading"), "aria-label": t("Full screen reading"), onclick: () => setReading(true) }, icon("fullscreen", 18)),
    h("span", { class: "sep", "aria-hidden": "true" }),
    h("button", { type: "button", class: "ghost icon", title: t("Zoom out (Ctrl+minus)"), "aria-label": t("Zoom out"), onclick: () => setZoom(state.zoom / 1.2) }, icon("zoomout", 18)),
    zoomBtn,
    h("button", { type: "button", class: "ghost icon", title: t("Zoom in (Ctrl+plus)"), "aria-label": t("Zoom in"), onclick: () => setZoom(state.zoom * 1.2) }, icon("zoomin", 18)),
  );
}

function setFit(mode) {
  state.fit = mode;
  fitZoom();
  renderStatus();
  requestAnimationFrame(() => scrollToPage(state.currentPage));
}

function zoomMenu(anchor) {
  const z = Math.round(state.zoom * 100);
  popupMenu([
    { label: t("Fit the width"), checked: state.fit === "width" || state.fit === true, run: () => setFit("width") },
    { label: t("Fit the whole page"), checked: state.fit === "page", run: () => setFit("page") },
    "-",
    ...[50, 75, 100, 125, 150, 200, 300].map((v) => ({ label: `${v}%`, checked: !state.fit && z === v, run: () => setZoom(v / 100) })),
  ], { anchor, align: "right", above: true });
}

/* ---------- full screen reading ---------- */

let fitBeforeReading = "width";

function setReading(on) {
  if (on === app.classList.contains("reading") || (on && !state.pages.length)) return;
  if (on) {
    finishEdit();
    closePopover();
    closePanel();
    closeTextView();
    select(null);
    if (state.view !== "edit") setView("edit");
    fitBeforeReading = state.fit || "width";
    app.classList.add("reading");
    state.fit = "page";
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    app.classList.remove("reading");
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    state.fit = fitBeforeReading;
  }
  const page = state.currentPage;
  requestAnimationFrame(() => requestAnimationFrame(() => { if (state.fit) fitZoom(); scrollToPage(page); renderStatus(); updateReadingBar(); if (on) turnLater(); else clearTimeout(autoTurn); }));
}

// Read mode (Ctrl+H, as in other PDF apps): only the pages, in the window, with a small bar to zoom and come
// back. Unlike full screen reading the pages scroll as usual and selecting, copying and shortcuts keep working.
let modeBar = null;
let modeIdle = 0;
const readModeOn = () => app.classList.contains("readmode");
function wakeModeBar() {
  if (!modeBar) return;
  modeBar.classList.remove("idle");
  clearTimeout(modeIdle);
  modeIdle = setTimeout(() => { if (modeBar && !modeBar.matches(":hover") && !modeBar.querySelector(":focus-visible")) modeBar.classList.add("idle"); }, 2500);
}
function setReadMode(on) {
  if (on === readModeOn() || (on && !state.pages.length)) return;
  if (on) {
    setReading(false);
    finishEdit();
    closePopover();
    closePanel();
    closeTextView();
    if (state.view !== "edit") setView("edit");
    app.classList.add("readmode");
    const btn = (ic, label, run) => h("button", { type: "button", class: "ghost icon", title: label, "aria-label": label, onclick: run }, icon(ic, 18));
    modeBar = h("div", { class: "readmode-bar", role: "region", "aria-label": t("Read mode") },
      btn("zoomout", t("Zoom out"), () => setZoom(state.zoom / 1.2)),
      h("span", { class: "rm-page" }),
      btn("zoomin", t("Zoom in"), () => setZoom(state.zoom * 1.2)),
      btn("fit", t("Fit width"), () => setFit("width")),
      h("button", { type: "button", class: "ghost", title: t("Show the bars again (Esc)"), onclick: () => setReadMode(false) }, icon("x", 18), t("Exit read mode")));
    app.append(modeBar);
    app.addEventListener("pointermove", wakeModeBar);
    wakeModeBar();
  } else {
    app.classList.remove("readmode");
    app.removeEventListener("pointermove", wakeModeBar);
    clearTimeout(modeIdle);
    modeBar?.remove();
    modeBar = null;
  }
  const page = state.currentPage;
  requestAnimationFrame(() => requestAnimationFrame(() => { if (state.fit) fitZoom(); scrollToPage(page); updateModeBar(); renderStatus(); }));
  emit("view-options");
}
function updateModeBar() {
  const el = modeBar?.querySelector(".rm-page");
  if (el) el.textContent = `${state.currentPage + 1} / ${state.pages.length}`;
}

function updateReadingBar() {
  $("#rdPage").textContent = `${state.currentPage + 1} / ${state.pages.length}`;
}

let autoTurn = null;
async function step(d) {
  if (state.reverseView) d = -d; // the next page down is the one before it
  const cur = state.currentPage;
  let next = cur + d;
  if (pageStep() === 2) {
    const base = pairStart(cur);
    next = state.coverPage ? (d > 0 ? (base === 0 ? 1 : base + 2) : base <= 1 ? 0 : base - 2) : base + d * 2;
  }
  next = clamp(next, 0, state.pages.length - 1);
  if (next === cur) return;
  if (!app.classList.contains("reading")) return scrollToPage(next);
  clearTimeout(autoTurn);
  await playTransition(cur, next, () => { scrollToPage(next); updateReadingBar(); });
  turnLater();
}

// A page with a time of its own (/Dur) turns by itself in full screen reading.
function turnLater() {
  clearTimeout(autoTurn);
  if (!app.classList.contains("reading")) return;
  const at = state.currentPage;
  transitionFor(at).then((tr) => {
    if (!tr?.dur || !app.classList.contains("reading") || state.currentPage !== at) return;
    autoTurn = setTimeout(() => { if (app.classList.contains("reading") && state.currentPage === at) step(1); }, tr.dur * 1000);
  });
}

/* ---------- printing ---------- */

// "Save" when the opened file itself can be written to (Edge, Chrome), "Download" everywhere else.
function renderSaveButton() {
  const b = $("#btnDownload");
  const save = Boolean(state.fileHandle);
  b.replaceChildren(icon(save ? "check" : "download", 18), h("span", { class: "lbl" }, save ? t("Save") : t("Download")));
  b.title = save ? t("Save into {name} (Ctrl+S)", { name: state.fileHandle.name }) : t("Download the PDF (Ctrl+S)");
}

function doPrint() {
  if (!state.pages.length) return;
  finishEdit();
  printDocument({ desktopPrint: desktop?.window?.print ? () => desktop.window.print() : null });
}

/* ---------- the Claude desktop app (only when this runs inside Claude) ---------- */

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function initDesktop() {
  if (!window.claude?.use) return;
  try { desktop = await window.claude.use("desktop"); } catch { desktop = null; }
  if (!desktop) return;
  try { desktopInstallState = (await desktop.install?.state?.()) || "unavailable"; } catch { desktopInstallState = "unavailable"; }
  if (desktop.app?.dock?.setIcon) {
    try {
      const res = await fetch(new URL("../icons/icon-192.png", import.meta.url));
      await desktop.app.dock.setIcon(await blobToDataUrl(await res.blob()));
    } catch { /* the app keeps a stock icon */ }
  }
}

async function desktopInstall() {
  try {
    const r = await desktop.install.request();
    if (r === "installed") toast(t("Claude is installing Anchor PDF as an app."), "ok");
    else if (r === "failed" || r === "unavailable") toast(t("Claude could not install it as an app here."), "error");
  } catch (err) {
    toast(t("Could not install: ") + err.message, "error");
  }
}

/* ---------- send by e-mail ----------
   The PDF goes into the device's own share window (Windows, macOS, Android, iOS), where the person picks Outlook,
   Mail, Gmail or another app; Anchor PDF itself sends nothing. Where a browser has no share window for files
   (Firefox, Linux), the PDF is saved to Downloads and a new e-mail opens, to attach it to. */

let externalOpenedAt = 0; // when a mailto: or ms-settings: link handed over to another app

function pdfFileName() {
  const base = (state.fileName || "document.pdf").replace(/\.[a-z0-9]{1,5}$/i, "");
  return (base || "document") + ".pdf";
}

async function sendByEmail() {
  if (!state.pages.length) return;
  finishEdit();
  const name = pdfFileName();
  let file;
  try {
    busy(t("Preparing {name}…", { name }));
    const { bytes } = await buildPdf({});
    file = new File([bytes], name, { type: "application/pdf" });
  } catch (err) {
    console.error(err);
    toast(t("Could not prepare the PDF: {message}", { message: err.message }), "error", 8000);
    return;
  } finally {
    busy(false);
  }
  const share = async () => {
    try {
      await navigator.share({ files: [file], title: name });
    } catch (err) {
      if (err?.name === "AbortError") return; // the share window was closed
      // making the PDF took long enough for the browser to forget the click: one more click shares it
      if (err?.name === "NotAllowedError") return toast(t("Your PDF is ready to send."), "ok", 15000, { label: t("Send by e-mail"), run: share });
      mailWithDownload(file);
    }
  };
  if (navigator.canShare?.({ files: [file] })) return share();
  mailWithDownload(file);
}

async function shareFile(file, readyText) {
  const share = async () => {
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (err?.name === "NotAllowedError") return toast(readyText, "ok", 15000, { label: t("Send by e-mail"), run: share });
      mailWithDownload(file);
    }
  };
  if (navigator.canShare?.({ files: [file] })) return share();
  mailWithDownload(file);
}

async function mailWithDownload(file) {
  try { await saveFile(file.name, file); } catch (err) { if (!err.cancelled) toast(err.message, "error"); return; }
  externalOpenedAt = Date.now();
  h("a", { href: "mailto:?subject=" + encodeURIComponent(file.name) }).click();
  toast(t("{name} is in your Downloads folder. Attach it to the e-mail that just opened.", { name: file.name }), "ok", 12000);
}

/* ---------- make Anchor PDF the default PDF app (Windows, Edge or Chrome) ----------
   No app may set itself as the default: Windows lets only the user choose, in its own Settings, and its
   User Choice Protection Driver blocks scripts from changing the .pdf setting. So this takes the shortest
   way: install (the browser's own window), then Windows Settings at Default apps, with the clicks left. */
const onWindows = /Windows NT/.test(navigator.userAgent);
const chromium = Boolean(navigator.userAgentData?.brands?.some((b) => /Chromium|Edge|Chrome/.test(b.brand)));
const canMakeDefault = onWindows && chromium;
const standalone = () => matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: minimal-ui)").matches;

function openWindowsDefaults() {
  externalOpenedAt = Date.now();
  h("a", { href: "ms-settings:defaultapps" }).click();
}

async function makeDefaultPdfApp() {
  if (installPrompt && !standalone()) {
    const prompt = installPrompt;
    installPrompt = null;
    prompt.prompt();
    const choice = await prompt.userChoice.catch(() => null);
    if (choice?.outcome !== "accepted") { toast(t("Anchor PDF needs to be installed first, so Windows can offer it for PDFs."), "info", 8000); return; }
    // the click that started this has expired by now, so Settings opens from the guide's own button
    return defaultAppGuide({ openSettings: openWindowsDefaults });
  }
  openWindowsDefaults();
  defaultAppGuide({ openSettings: openWindowsDefaults });
}

/* At start-up, like desktop PDF apps, the installed app asks whether it should open your PDFs. A web app can't
   see which app Windows uses for .pdf, so it stops asking once it has been started from a PDF (then it opens
   PDFs already), after "Yes", or when "Ask again when Anchor PDF starts" is unticked. */
const ASK_KEY = "anchor-pdf:default-ask"; // "0": don't ask at start-up
const FROM_FILE_KEY = "anchor-pdf:started-from-file"; // "1": started from a PDF at least once
let launchedWithFiles = false;
function askAtStart() { try { return localStorage.getItem(ASK_KEY) !== "0" && localStorage.getItem(FROM_FILE_KEY) !== "1"; } catch { return false; } }
function setAskAtStart(on) {
  try {
    if (on) { localStorage.removeItem(ASK_KEY); localStorage.removeItem(FROM_FILE_KEY); } else localStorage.setItem(ASK_KEY, "0");
  } catch { /* private mode: asked again next time */ }
}
function startupDefaultQuestion() {
  if (!canMakeDefault || !standalone() || !askAtStart()) return;
  setTimeout(() => {
    // opened from a PDF, or busy with something already: not now
    if (launchedWithFiles || state.pages.length || $("#dialog").open || commandsOpen()) return;
    let again = true, yes = false;
    const { close } = openDialog({
      title: t("Open PDFs with Anchor PDF?"),
      body: h("div", { class: "options" },
        h("p", {}, t("Make Anchor PDF the app that opens when you double-click a PDF.")),
        h("p", { class: "muted" }, t("Windows lets only you change this, in its own Settings. Anchor PDF takes you to the right page and shows the last clicks.")),
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: true, onchange: (e) => (again = e.target.checked) }), t("Ask again when Anchor PDF starts"))),
      actions: [
        h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Not now")),
        h("button", { type: "button", class: "primary", onclick: () => { yes = true; close(); makeDefaultPdfApp(); } }, t("Yes, set it up")),
      ],
      // after Yes it doesn't ask again: the app can't check the result, and the menu keeps the way back
      onClose: () => setAskAtStart(!yes && again),
    });
  }, 1200);
}

// Browsers never let a page open their developer tools, so the menu shows the key instead.
const DEVTOOLS_KEYS = isMac ? "⌥⌘I" : "F12";
function devtoolsHint() {
  toast(isMac ? t("A website can't open the developer tools itself. Press ⌥⌘I (Option+Command+I).") : t("A website can't open the developer tools itself. Press F12 or Ctrl+Shift+I."), "info", 10000);
}

async function openMenu() {
  const doc = state.pages.length > 0;
  const recent = (await listRecent()).slice(0, 6);
  // recent files in their own group, plain text with the day they were opened, so they read as history
  const recentMenu = recent.length ? ["-", { heading: t("Recent files") }, ...recent.map((r) => ({ icon: "pdf", label: r.name, note: whenText(r.opened), cls: "menu-recent", title: r.name, run: () => openRecent(r) })), "-"] : [];
  const canDesktop = desktopInstallState === "available";
  popupMenu([
    { icon: "open", label: t("Open a file…"), keys: "Ctrl+O", run: openAnother },
    ...recentMenu,
    doc && state.fileHandle && { icon: "download", label: t("Save as or download a copy…"), run: () => downloadDialog() },
    doc && { icon: "plus", label: t("Add files to this document…"), run: () => chooseFiles({ insertAt: state.pages.length }) },
    { icon: "image", label: t("Images to PDF"), run: () => chooseFiles({ images: true, newTab: doc }) },
    { icon: "invoice", label: t("E-invoice to PDF"), run: () => chooseFiles({ einvoice: true, newTab: doc }) },
    { icon: "write", label: t("Write a document"), run: startWriter },
    doc && { icon: "split", label: t("Split into several files"), run: () => { setView("organize"); splitDialog(); } },
    doc && "-",
    doc && { icon: "print", label: t("Print…"), keys: "Ctrl+P", run: doPrint },
    doc && { icon: "mail", label: t("Send by e-mail…"), run: sendByEmail },
    doc && { icon: "shield", label: t("Check before you send…"), run: () => togglePanel("safe", () => safeDialog(safeHooks())) },
    doc && signedNow() && { icon: "certificate", label: t("Signatures…"), run: () => togglePanel("signatures", signaturesPanel) },
    doc && "-",
    doc && { icon: "search", label: t("Find text"), keys: "Ctrl+F", run: () => { setView("edit"); openFind(); } },
    doc && { icon: "fullscreen", label: t("Full screen reading"), run: () => setReading(true) },
    doc && { icon: "props", label: t("Document properties"), run: () => togglePanel("props", propertiesPanel) },
    doc && { icon: "x", label: t("Close this document"), run: closeDocument },
    "-",
    installPrompt && { icon: "install", label: t("Install Anchor PDF as an app"), run: async () => { installPrompt.prompt(); installPrompt = null; } },
    canDesktop && { icon: "app", label: t("Install as an app in Claude"), run: desktopInstall },
    { icon: "open", label: t("Use it as your PDF viewer"), run: () => viewerHelpPanel({ desktopInstall: canDesktop ? desktopInstall : null, makeDefault: canMakeDefault ? makeDefaultPdfApp : null }) },
    recentSupported() && { icon: "clock", label: t("Keep a list of recent files"), checked: recentEnabled(), run: async () => { await setRecentEnabled(!recentEnabled()); renderRecent(); } },
    { label: t("Wide tool bar (names next to the icons)"), checked: railWide, run: () => setRailWide(!railWide) },
    "-",
    { icon: "palette", label: t("Appearance: theme, colours, dark pages…"), run: () => togglePanel("appearance", appearancePanel) },
    "-",
    { icon: "info", label: t("About, privacy and licence"), run: aboutDialog },
    { icon: "shield", label: t("Check that nothing leaves your device"), run: () => togglePanel("privacy", privacyPanel) },
    { icon: "code", label: t("Developer tools"), keys: DEVTOOLS_KEYS, run: devtoolsHint },
    { icon: "bug", label: t("Report a problem"), href: feedbackUrl("bug") },
    { icon: "help", label: t("Ask a question or suggest an idea"), href: feedbackUrl("question") },
    canRate() && { icon: "star", label: t("Rate Anchor PDF"), run: openRating },
    { icon: "github", label: t("Source code"), href: SOURCE_URL },
  ], { anchor: $("#btnMenu"), align: "right" });
}

// Open another file: it gets its own tab, and the current document stays as it is.
function openAnother() {
  chooseFiles({ newTab: state.pages.length > 0 });
}

// Files dropped on "Open in a new tab".
function replaceWith(files, handle = null) {
  openFiles(files, { handle: handle?.kind === "file" ? handle : null, newTab: true });
}

/* ======================================================================
   Document tabs: several files open at once. The active document lives in `state`;
   the others wait as snapshots, their files still open in the PDF worker.
   ====================================================================== */

const TAB_FIELDS = ["sources", "pages", "objects", "settings", "fileName", "fileHandle", "renamed", "dirty", "view", "zoom", "fit", "spread", "currentPage"];
const tabs = []; // [{ id, snap }]: snap is null for the active tab, whose data is in `state`
let activeTab = null;
let tabSeq = 0;

function emptyDoc() {
  return {
    sources: new Map(), pages: [], objects: {}, settings: { pageNumbers: null, watermark: null, security: null },
    fileName: "", fileHandle: null, renamed: false, dirty: false, view: null, zoom: 1, fit: "width", spread: state.spread, currentPage: 0, history: null,
  };
}

function snapshot() {
  const snap = {};
  for (const k of TAB_FIELDS) snap[k] = state[k];
  snap.history = history.swap(null);
  return snap;
}

function restore(snap) {
  for (const k of TAB_FIELDS) state[k] = snap[k];
  history.swap(snap.history || null);
}

// Puts away what is going on in the current document (typing, pop-ups, search) before another one shows.
function settle() {
  if (isComparing()) closeCompare();
  finishEdit();
  closePopover();
  cancelPlacing();
  closePanel();
  closeFind();
  setReading(false);
  closeTextView();
  stopReading();
  if (state.selection) select(null);
  search.hits = [];
  search.current = -1;
}

function showDocument() {
  const view = state.pages.length ? state.view || "edit" : "welcome";
  state.view = null;
  emit("pages");
  emit("settings");
  setView(view);
  renderDocName();
  renderSaveButton();
  renderRail();
  renderCtx();
  emit("history");
  if (view !== "welcome") requestAnimationFrame(() => { if (state.fit) fitZoom(); else emit("zoom"); scrollToPage(state.currentPage); });
  if (state.pages.length) checkScanned(); else hideNotice();
}

function ensureTab() {
  if (activeTab == null) {
    activeTab = ++tabSeq;
    tabs.push({ id: activeTab, snap: null });
  }
}

// Starts a new, empty tab next to the current one; returns the tab to go back to if nothing opens.
function beginTab() {
  ensureTab();
  settle();
  const prev = tabs.find((t) => t.id === activeTab);
  prev.snap = snapshot();
  restore(emptyDoc());
  activeTab = ++tabSeq;
  tabs.splice(tabs.indexOf(prev) + 1, 0, { id: activeTab, snap: null });
  return prev.id;
}

function cancelTab(backTo) {
  const i = tabs.findIndex((t) => t.id === activeTab);
  if (i >= 0) tabs.splice(i, 1);
  const back = tabs.find((t) => t.id === backTo);
  activeTab = back.id;
  restore(back.snap);
  back.snap = null;
  showDocument();
}

function switchTab(id) {
  if (id === activeTab) return;
  const target = tabs.find((t) => t.id === id);
  if (!target) return;
  settle();
  const cur = tabs.find((t) => t.id === activeTab);
  if (cur) cur.snap = snapshot();
  activeTab = id;
  restore(target.snap);
  target.snap = null;
  showDocument();
}

function stepTab(d) {
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.id === activeTab);
  switchTab(tabs[(i + d + tabs.length) % tabs.length].id);
}

function closeTab(id) {
  if (id !== activeTab) switchTab(id);
  closeDocument();
}

// Closes the document in the active tab and shows the next one (or the start screen).
function closeNow() {
  settle();
  for (const id of state.sources.keys()) call("close", [id]);
  const i = tabs.findIndex((t) => t.id === activeTab);
  if (i >= 0) tabs.splice(i, 1);
  history.clear();
  const next = tabs[Math.min(Math.max(i, 0), tabs.length - 1)];
  if (next) {
    activeTab = next.id;
    restore(next.snap);
    next.snap = null;
    return showDocument();
  }
  activeTab = null;
  restore(emptyDoc());
  hideNotice();
  emit("pages");
  setView("welcome");
  renderDocName();
  renderRail();
  renderSaveButton();
  renderRecent();
  document.title = t("Anchor PDF");
}

function closeDocument() {
  if (!state.dirty) return closeNow();
  const { close } = openDialog({
    title: t("Close without saving?"),
    body: h("p", {}, ...tp("Your changes to {name} exist only in this window. If you close it now, they are gone.", { name: h("strong", {}, state.fileName) })),
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Keep working")), h("button", { type: "button", class: "primary", onclick: () => { close(); closeNow(); } }, t("Close it"))],
  });
}

const anyDirty = () => state.dirty || tabs.some((t) => t.snap?.dirty);

// The open documents, as they are now (with their changes), for Compare: this tab first.
function compareDocs() {
  const list = [{ key: `tab:${activeTab}`, name: state.fileName, build: async () => (await buildPdf({ noSecurity: true })).bytes }];
  for (const t of tabs) {
    if (t.id === activeTab || !t.snap?.pages.length) continue;
    const snap = t.snap;
    list.push({ key: `tab:${t.id}`, name: snap.fileName, build: async () => (await buildPdf({ noSecurity: true }, snap.pages, undefined, snap)).bytes });
  }
  return list;
}

/* ======================================================================
   Recent files (start screen and menu)
   ====================================================================== */

async function rememberRecent(handle, file, pages, src) {
  if (!recentEnabled()) return;
  let thumb = null;
  try {
    const p0 = state.sources.get(src)?.pages?.[0];
    const scale = p0 ? Math.min(1, 150 / p0.w) : 0.2;
    const r = await call("renderPng", [src, 0, scale]);
    thumb = new Blob([r.png], { type: "image/png" });
  } catch { /* no picture, just the name */ }
  await addRecent({ handle, name: file.name, size: file.size, pages, thumb });
  renderRecent();
}

async function openRecent(r) {
  try {
    const { file, handle } = await reopen(r);
    await openFiles([file], { handle, newTab: state.pages.length > 0 });
  } catch (err) {
    toast(t("Could not open {name}: {message}.", { name: r.name, message: err.message }), "error", 8000, { label: t("Remove from the list"), run: async () => { await removeRecent(r.id); renderRecent(); } });
  }
}

const thumbUrls = [];
async function renderRecent() {
  const box = $("#recent");
  if (!box) return;
  thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const list = await listRecent();
  if (!list.length) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  box.replaceChildren(
    h("div", { class: "recent-head" },
      h("h2", {}, t("Recent files")),
      h("button", { type: "button", class: "link-btn", onclick: async () => { await clearRecent(); renderRecent(); } }, t("Clear the list")),
      h("button", { type: "button", class: "link-btn", title: t("Stop keeping a list of the files you open"), onclick: async () => { await setRecentEnabled(false); renderRecent(); toast(t("Anchor PDF no longer keeps a list of recent files. Turn it back on in the menu."), "ok"); } }, t("Turn off"))),
    h("div", { class: "recent-list" }, list.map((r) => {
      const url = r.thumb ? URL.createObjectURL(r.thumb) : null;
      if (url) thumbUrls.push(url);
      return h("div", { class: "recent-item" },
        h("button", { type: "button", class: "recent-open", title: t("Open {name}", { name: r.name }), onclick: () => openRecent(r) },
          h("span", { class: "recent-thumb" }, url ? h("img", { src: url, alt: "" }) : icon("pdf", 28)),
          h("span", { class: "recent-name" }, r.name),
          h("span", { class: "recent-meta" }, [whenText(r.opened), r.pages ? tn(r.pages, "{n} page", "{n} pages") : ""].filter(Boolean).join(" · "))),
        h("button", { type: "button", class: "recent-x ghost icon", "aria-label": t("Remove {name} from the list", { name: r.name }), title: t("Remove from the list (the file itself stays)"), onclick: async () => { await removeRecent(r.id); renderRecent(); } }, icon("x", 14)));
    })));
}

/* ======================================================================
   Notice for scanned documents (pages that are only pictures)
   ====================================================================== */

const noticeDismissed = new Set(); // source ids whose notice was closed with "Not now"

function hideNotice() { $("#noticebar").hidden = true; }

/* ---------- e-invoices ----------
   A UBL e-invoice (Peppol) becomes a readable PDF (einvoice.js); the notice says where it came from and
   offers the files the supplier put inside it, often its own PDF of the invoice. */
const invoiceSources = new Map(); // source id -> { name, attachments }
async function openEInvoice(file) {
  let made;
  try {
    busy(t("Reading the e-invoice {name}…", { name: file.name }));
    const bytes = await readFile(file);
    const inv = parseEInvoice(new TextDecoder().decode(bytes));
    busy(t("Making a readable PDF of the e-invoice…"));
    made = { inv, ...(await invoicePdf(inv, bytes, file.name)) };
  } catch (e) {
    busy(false);
    if (e instanceof EInvoiceError) return toast(e.message, "error", 9000);
    console.error(e);
    return toast(t("The e-invoice could not be turned into a PDF: {error}", { error: String(e.message || e).split("\n")[0] }), "error", 9000);
  }
  busy(false);
  await openFiles([new File([made.pdf], invoiceFileName(made.inv), { type: "application/pdf" })], { newTab: state.pages.length > 0 });
  const src = state.pages[0]?.src;
  if (src == null) return;
  invoiceSources.set(src, { name: file.name, attachments: made.inv.attachments.filter((a) => a.base64) });
  checkScanned();
}
function openInvoiceAttachment(a) {
  const name = a.filename || a.id || "attachment";
  const bytes = attachmentBytes(a);
  if (/pdf/i.test(a.mime) || /\.pdf$/i.test(name)) openFiles([new File([bytes], /\.pdf$/i.test(name) ? name : name + ".pdf", { type: "application/pdf" })], { newTab: true });
  else saveFile(name, bytes, a.mime || "application/octet-stream");
}

/* ---------- Write a document ----------
   The writer (writer.js) makes an accessible PDF and opens it in a tab; the notice offers to edit the text. */
const writerSources = new Map(); // source id -> why it is not PDF/UA ("" when it is)
function startWriter() {
  openWriter({
    open: async (file, note) => {
      await openFiles([file], { newTab: state.pages.length > 0 });
      const src = state.pages[0]?.src;
      if (src == null) return;
      writerSources.set(src, note);
      checkScanned();
    },
  });
}
function writerNotice(srcs) {
  for (const id of srcs) {
    if (!writerSources.has(id) || noticeDismissed.has(id)) continue;
    const note = writerSources.get(id);
    $("#noticebar").replaceChildren(icon("edittext", 18),
      h("span", {}, h("strong", {}, t("Made with Write a document.")), " ",
        note ? t("It is a tagged PDF, but not PDF/UA: {reason}", { reason: note }) : t("Tagged for screen readers (PDF/UA-1).")),
      h("span", { class: "grow" }),
      h("button", { type: "button", class: "secondary", onclick: startWriter }, icon("edittext", 16), t("Edit the text")),
      h("button", { type: "button", class: "ghost", onclick: () => { noticeDismissed.add(id); hideNotice(); } }, "OK"));
    $("#noticebar").hidden = false;
    return true;
  }
  return false;
}

// made from an e-invoice: say so, and offer the files that came inside it
function invoiceNotice(srcs) {
  for (const id of srcs) {
    const inv = invoiceSources.get(id);
    if (!inv || noticeDismissed.has(id)) continue;
    $("#noticebar").replaceChildren(icon("invoice", 18),
      h("span", {}, h("strong", {}, t("Made from the e-invoice {name}.", { name: inv.name })), " ", t("The original file is attached inside this PDF.")),
      h("span", { class: "grow" }),
      ...inv.attachments.slice(0, 3).map((a) => {
        const name = a.filename || a.id || "attachment";
        const pdf = /pdf/i.test(a.mime) || /\.pdf$/i.test(name);
        return h("button", { type: "button", class: "secondary", onclick: () => openInvoiceAttachment(a) }, pdf ? t("Open {name}", { name }) : t("Save {name}", { name }));
      }),
      h("button", { type: "button", class: "ghost", onclick: () => { noticeDismissed.add(id); hideNotice(); } }, "OK"));
    $("#noticebar").hidden = false;
    return true;
  }
  return false;
}

// Documents with digital signatures (source id -> how many), for the Signatures panel and menu entry.
const signedSources = new Map();
const signedNow = () => state.pages.some((p) => signedSources.get(p.src) > 0);

async function checkScanned() {
  const pages = state.pages.slice(0, 3);
  const srcs = [...new Set(state.pages.map((p) => p.src))];
  if (!pages.length || srcs.every((id) => noticeDismissed.has(id))) return hideNotice();
  if (invoiceNotice(srcs) || writerNotice(srcs)) return;
  // a digitally signed PDF: say so, because saving changes to it ends what the signature covers
  for (const id of srcs) {
    let sigs = [];
    try { sigs = await call("signatures", [id]); } catch { /* none */ }
    signedSources.set(id, sigs.length);
    if (sigs.length && !noticeDismissed.has(id)) {
      let who = [];
      try { who = await signerNames(id); } catch { /* keep the names in the PDF */ }
      const names = (who.length ? who : [...new Set(sigs.map((x) => x.name).filter(Boolean))]).join(", ");
      $("#noticebar").replaceChildren(icon("idcard", 18),
        h("span", {}, h("strong", {}, names ? t("This PDF is digitally signed by {names}.", { names }) : t("This PDF is digitally signed.")), " ", t("Read it as it is. If you change it and save, the signature no longer covers your version.")),
        h("span", { class: "grow" }),
        h("button", { type: "button", class: "secondary", onclick: () => togglePanel("signatures", signaturesPanel) }, icon("certificate", 16), t("Show the signatures")),
        h("button", { type: "button", class: "ghost", onclick: () => { noticeDismissed.add(id); hideNotice(); } }, "OK"));
      $("#noticebar").hidden = false;
      return;
    }
  }
  let empty = 0;
  for (const p of pages) {
    try {
      const t = await call("text", [p.src, [p.index]]);
      if (t.replace(/\s+/g, "").length < 20) empty++;
    } catch { /* treat as text */ }
  }
  // (a check that started before an e-invoice's notice was known must not hide it)
  { const now = [...new Set(state.pages.map((p) => p.src))]; if (invoiceNotice(now) || writerNotice(now)) return; }
  if (!state.pages.length || empty * 2 < pages.length) return hideNotice();
  const bar = $("#noticebar");
  bar.replaceChildren(
    icon("ocr", 18),
    h("span", {}, h("strong", {}, t("This PDF is a scan or photo. ")), t("Its words are only a picture. Read the text to search, copy and edit it.")),
    h("span", { class: "grow" }),
    h("button", { type: "button", class: "primary", onclick: () => { if (panelId() !== "ocr") togglePanel("ocr", ocrDialog); } }, t("Read the text (OCR)")),
    h("button", { type: "button", class: "ghost", onclick: () => { srcs.forEach((id) => noticeDismissed.add(id)); hideNotice(); } }, t("Not now")));
  bar.hidden = false;
}

/* ======================================================================
   Welcome screen tasks
   ====================================================================== */

const TASKS = [
  [t("Edit & sign"), t("Type, sign, draw and add pictures"), "sign", { tool: "text" }],
  [t("Merge files"), t("Combine PDFs and images into one"), "plus", { view: "organize" }],
  [t("Organize pages"), t("Reorder, rotate, delete, extract"), "pages", { view: "organize" }],
  [t("Compress"), t("Make a PDF smaller"), "compress", { after: () => compressDialog() }],
  [t("Fill in a form"), t("Type into a PDF form"), "text", { tool: "select" }],
  [t("Redact"), t("Remove private information for good"), "redact", { tool: "redact" }],
  [t("Check before you send"), t("Everything a PDF gives away, then a clean copy"), "shield", { after: () => togglePanel("safe", () => safeDialog(safeHooks())) }],
  [t("Find text hidden under boxes"), t("Black boxes that only cover text: remove it for real"), "eyeoff", { after: () => togglePanel("safe-covered", () => safeDialog({ ...safeHooks(), focus: "covered" })) }],
  [t("Remove hidden information"), t("Author, earlier versions, GPS in photos, scripts"), "fileinfo", { after: () => togglePanel("safe-hidden", () => safeDialog({ ...safeHooks(), focus: "hidden" })) }],
  [t("Find personal data"), t("IBAN, ID and card numbers, e-mail, phone"), "user", { after: () => togglePanel("safe-personal", () => safeDialog({ ...safeHooks(), focus: "personal" })) }],
  [t("Make searchable"), t("Read the text in scans (OCR)"), "ocr", { after: () => ocrDialog() }],
  [t("Add or remove a password"), t("Lock a PDF, or unlock one you can open"), "lock", { after: () => protectDialog() }],
  [t("PDF to Word, Excel or PowerPoint"), t("Also to images (PNG, JPG) or text"), "convert", { after: () => convertDialog({ onImagesToPdf: () => chooseFiles({ images: true }) }) }],
  [t("Images to PDF"), t("Turn photos and scans into one PDF"), "image", { view: "organize", images: true }],
  [t("E-invoice to PDF"), t("Read a UBL e-invoice (Peppol) as a normal invoice"), "invoice", { einvoice: true }],
  [t("Write a document"), t("A letter or report, saved as an accessible PDF"), "write", { writer: true }],
  [t("Page numbers"), t("Number the pages"), "numbers", { after: () => pageNumbersDialog() }],
  [t("Split"), t("Cut one PDF into several"), "split", { view: "organize", after: () => splitDialog() }],
  [t("Compare two PDFs"), t("See every word that changed"), "compare", { after: () => compareDialog(compareDocs()) }],
  [t("Sign with your eID"), t("A legally valid digital signature"), "idcard", { after: () => esignDialog({ openSigned: (file, handle) => openFiles([file], { handle, newTab: true }) }) }],
];

function renderTasks() {
  $("#tasks").replaceChildren(...TASKS.map(([title, desc, ic, intent]) =>
    h("button", { type: "button", class: "task", "data-task": intent.writer ? "writer" : intent.einvoice ? "einvoice" : intent.images ? "images" : null, onclick: () => (intent.writer ? startWriter() : chooseFiles({ images: Boolean(intent.images), einvoice: Boolean(intent.einvoice), intent })) }, icon(ic, 22), h("strong", {}, title), h("span", {}, desc))));
  $$(".ic-wrap").forEach((el) => el.replaceChildren(icon(el.dataset.icon, 24)));
  $(".drop-icon").replaceChildren(icon("open", 44));
}

/* ======================================================================
   Start-up
   ====================================================================== */

function wireTopbar() {
  $("#btnUndo").replaceChildren(icon("undo", 20));
  $("#btnRedo").replaceChildren(icon("redo", 20));
  $("#btnMenu").replaceChildren(icon("menu", 20));
  $("#findClose").replaceChildren(icon("x", 18));
  $("#btnUndo").onclick = () => doUndo();
  $("#btnRedo").onclick = () => doRedo();
  $("#btnMenu").onclick = openMenu;
  $("#btnTheme").onclick = () => setTheme(effectiveTheme() === "dark" ? "light" : "dark");
  $("#btnNight").replaceChildren(icon("nightpage", 20));
  $("#btnNight").onclick = () => setNight(!nightPages());
  nightButton(nightPages());
  $("#btnLook").replaceChildren(icon("palette", 20));
  $("#btnLook").title = t("Appearance: theme, colours, dark pages");
  $("#btnLook").setAttribute("aria-label", t("Appearance"));
  $("#btnLook").onclick = () => togglePanel("appearance", appearancePanel);
  $("#welcomeProof").onclick = () => togglePanel("privacy", privacyPanel);
  try { performance.setResourceTimingBufferSize(5000); } catch { /* older browsers keep the default */ }
  $("#btnCommands").replaceChildren(icon("search", 16), h("span", { class: "lbl" }, t("Search tools…")), h("kbd", {}, t("Ctrl K")));
  // the visible words are now the button's name, as screen readers and voice control expect
  $("#btnCommands").removeAttribute("aria-label");
  $("#btnCommands").onclick = openCommandBar;
  applyAccent();
  applyContrast();
  applyNight();
  applyTheme();
  $("#btnDownload").onclick = () => (state.fileHandle ? quickSave() : downloadDialog());
  $("#btnOpen").onclick = () => openAnother();
  $("#btnOpen").replaceChildren(icon("open", 18), h("span", { class: "lbl" }, t("Open")));
  $("#btnPrint").onclick = () => doPrint();
  $("#btnPrint").replaceChildren(icon("print", 20));
  $("#btnEmail").onclick = () => sendByEmail();
  $("#btnEmail").replaceChildren(icon("mail", 20));
  renderSaveButton();
  $("#rdPrev").replaceChildren(icon("prev", 20));
  $("#rdNext").replaceChildren(icon("chevron", 20));
  $("#rdExit").replaceChildren(icon("exitfull", 20));
  $("#rdPrev").onclick = () => step(-1);
  $("#rdNext").onclick = () => step(1);
  $("#rdExit").onclick = () => setReading(false);
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && app.classList.contains("reading")) setReading(false); });
  $("#dropZone").addEventListener("click", (e) => { e.preventDefault(); chooseFiles(); });
  $("#btnExample").addEventListener("click", async () => {
    try {
      busy(t("Opening the example file…"));
      const res = await fetch(new URL("../examples/example.pdf", import.meta.url));
      if (!res.ok) throw new Error(t("HTTP {status}", { status: res.status }));
      const blob = await res.blob();
      busy(false);
      openFiles([new File([blob], "Example.pdf", { type: "application/pdf" })], { newTab: true });
    } catch (err) {
      busy(false);
      toast(t("Could not open the example file: ") + err.message, "error");
    }
  });
  $("#dropZone").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); chooseFiles(); } });
  $("#findInput").addEventListener("input", (e) => runSearch(e.target.value));
  $("#findInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); stepHit(e.shiftKey ? -1 : 1); }
    if (e.key === "Escape") closeFind();
  });
  $("#findNext").onclick = () => stepHit(1);
  $("#findPrev").onclick = () => stepHit(-1);
  $("#findClose").onclick = closeFind;
  $("#findRedact").onclick = redactAllHits;
  $("#findHighlight").onclick = highlightAllHits;
}

async function doUndo() { finishEdit(); await history.undo(); }
async function doRedo() { finishEdit(); await history.redo(); }

function wireDragDrop() {
  let depth = 0;
  const overlay = $("#dropOverlay");
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  const modeAt = (e) => {
    if (!state.pages.length) return "open";
    if (state.view === "organize") return "add";
    return e.clientX < window.innerWidth / 2 ? "open" : "add";
  };
  const hide = () => { depth = 0; overlay.hidden = true; $("#dropZone").classList.remove("over"); };
  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    overlay.hidden = false;
    overlay.dataset.layout = !state.pages.length ? "none" : state.view === "organize" ? "add" : "both";
    $("#dropZone").classList.add("over");
  });
  window.addEventListener("dragleave", (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) hide(); });
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    overlay.dataset.mode = modeAt(e);
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const mode = modeAt(e);
    hide();
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    const items = [...(e.dataTransfer.items || [])].filter((i) => i.kind === "file");
    const handleP = files.length === 1 && items.length === 1 && items[0].getAsFileSystemHandle ? items[0].getAsFileSystemHandle().catch(() => null) : Promise.resolve(null);
    if (mode === "open" && state.pages.length) return handleP.then((handle) => replaceWith(files, handle));
    if (!state.pages.length) return handleP.then((handle) => openFiles(files, { handle: handle?.kind === "file" ? handle : null }));
    let insertAt = null;
    const card = e.target.closest?.(".card");
    if (card) insertAt = state.pages.findIndex((p) => p.key === card.dataset.key) + 1;
    openFiles(files, { insertAt });
  });
}

function wireKeys() {
  document.addEventListener("keydown", (e) => {
    const inField = e.target.closest?.("input, textarea, select, [contenteditable]");
    const k = e.key.toLowerCase();
    if (mod(e) && k === "o") { e.preventDefault(); openAnother(); return; }
    if (e.ctrlKey && (e.key === "Tab" || e.key === "PageDown" || e.key === "PageUp") && tabs.length > 1) {
      e.preventDefault();
      stepTab(e.key === "PageUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1);
      return;
    }
    if (mod(e) && k === "p") { e.preventDefault(); doPrint(); return; }
    if (mod(e) && k === "k") { e.preventDefault(); if (!commandsOpen()) openCommandBar(); return; }
    if (e.ctrlKey && e.key === "F1" && useRibbon()) { e.preventDefault(); setRibbonCollapsed(!ribbonCollapsed); return; }
    if (e.key === "Escape" && ribbonPeek) { e.preventDefault(); ribbonPeek = false; renderRail(); $("#rbtab-" + ribbonTab)?.focus(); return; }
    if (!state.pages.length) return;
    if (e.key === "Escape" && textViewOpen() && !document.querySelector("dialog[open]")) { e.preventDefault(); closeTextView(); return; }
    if (e.ctrlKey && !e.altKey && !e.shiftKey && k === "h") { e.preventDefault(); setReadMode(!readModeOn()); return; }
    if (mod(e) && !e.shiftKey && !e.altKey && k === "b" && !inField && state.view === "edit") { e.preventDefault(); addBookmark(); return; }
    if (mod(e) && !e.shiftKey && !e.altKey && (k === "c" || k === "x") && !inField && state.selection && !isEditing() && !window.getSelection()?.toString()) {
      if (copyItem(k === "x")) { e.preventDefault(); return; }
    }
    if (e.key === "Escape" && readModeOn() && !inField && !state.selection && !isEditing() && !document.querySelector("dialog[open]") && $("#menu").hidden) { e.preventDefault(); if (!$("#findbar").hidden) closeFind(); else setReadMode(false); return; }
    if (app.classList.contains("reading")) {
      if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(e.key)) { e.preventDefault(); step(1); }
      else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(e.key)) { e.preventDefault(); step(-1); }
      else if (e.key === "Home") { e.preventDefault(); scrollToPage(0); }
      else if (e.key === "End") { e.preventDefault(); scrollToPage(state.pages.length - 1); }
      else if (e.key === "Escape") { e.preventDefault(); setReading(false); }
      return;
    }
    if (mod(e) && k === "s") { e.preventDefault(); if (e.shiftKey) downloadDialog(); else quickSave(); return; }
    if (mod(e) && k === "f") { e.preventDefault(); openFind(); return; }
    if (inField || isEditing() || document.querySelector("dialog[open]")) return;
    if (mod(e) && k === "z") { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
    if (mod(e) && k === "y") { e.preventDefault(); doRedo(); return; }
    if (mod(e) && (e.key === "=" || e.key === "+")) { e.preventDefault(); setZoom(state.zoom * 1.2); return; }
    if (mod(e) && e.key === "-") { e.preventDefault(); setZoom(state.zoom / 1.2); return; }
    if (mod(e) && e.key === "0") { e.preventDefault(); setFit("width"); return; }
    if (state.view !== "edit" || state.selection || e.target.closest?.(".thumb, .sidepanel, .menu, .textview")) return;
    if (e.key === "PageDown" || e.key === "PageUp") { e.preventDefault(); step(e.key === "PageDown" ? 1 : -1); }
    else if (e.key === "Home" && !mod(e)) { e.preventDefault(); scrollToPage(0); }
    else if (e.key === "End" && !mod(e)) { e.preventDefault(); scrollToPage(state.pages.length - 1); }
  });
}

function init() {
  translatePage();
  app.dataset.tool = state.tool;
  initViewer();
  const pageTools = { duplicate: duplicatePages, reverse: reversePages, interleave: interleaveDialog, crop: (o) => togglePanel("crop", () => cropDialog(o)) };
  initOrganizer({ rotate: rotatePages, addFiles: () => chooseFiles({ insertAt: state.pages.length }), ...pageTools });
  initSidebar({ rotate: rotatePages, addFiles: (at) => chooseFiles({ insertAt: at }), ...pageTools });
  initClipboard({ openFiles });
  initCompare({ show: () => setView("compare"), hide: (prev) => setView(prev && prev !== "compare" ? prev : "edit") });
  wireTopbar();
  wireFilePicker();
  wireDragDrop();
  wireKeys();
  renderTasks();
  renderRail();
  renderCtx();
  renderRecent();
  document.documentElement.dataset.ready = "1"; // see app.css: the filled-in parts may show now

  on((what, detail) => {
    if (what === "snapshot") snapshotArea(detail);
    if (what === "link-added") requestAnimationFrame(() => $("#ctxbar .link-uri")?.focus());
    if (what === "pages") { renderStatus(); renderDocName(); renderRail(); updateReadingBar(); if (!state.pages.length) setReadMode(false); else updateModeBar(); }
    if (what === "view" && state.view !== "edit") setReadMode(false);
    if (what === "file-handle" || what === "saved") { renderDocName(); renderSaveButton(); }
    if (what === "current") {
      updateModeBar();
      if (app.classList.contains("reading")) turnLater(); // a page with a time of its own turns by itself
      const input = $("#statusbar input");
      if (input) input.value = state.currentPage + 1;
      if ($("#pageLabel")) $("#pageLabel").textContent = pageLabelNow();
      updateReadingBar();
    }
    if (what === "zoom" || what === "view-options") renderStatus();
    if (what === "view-options") renderRail(); // the View tab's buttons show what is on
    if (what === "hidecomments") renderRail();
    if (what === "settings-changed") renderStatus();
    if (what === "selection" || what === "editing") renderCtx();
    if (what === "objects" && state.selection?.key === detail) renderCtx();
    if (what === "set-tool") setTool(detail);
    if (what === "set-view") setView(detail);
    if (what === "settings-changed" || what === "settings") { renderRail(); renderDocName(); }
    if (what === "history") {
      $("#btnUndo").disabled = !history.canUndo();
      $("#btnRedo").disabled = !history.canRedo();
      $("#btnDownload").disabled = !state.pages.length;
      $("#btnPrint").disabled = !state.pages.length;
      $("#btnEmail").disabled = !state.pages.length;
      renderDocName();
    }
    if (what === "escape-idle" && panelId()) closePanel();
    if (what === "open-ocr" && panelId() !== "ocr") togglePanel("ocr", ocrDialog);
    if (what === "ocr-done") checkScanned();
    if (what === "need-signature") signatureDialog();
    if (what === "need-image") pickImage();
    if (what === "fill-click") {
      const objs = fillObjects(detail.pt, state.style.fill, uid);
      if (!objs) toast(state.style.fill.kind === "name" ? t("Type your name in the bar above the page first.") : t("Type your initials in the bar above the page first."));
      else editObjects(detail.key, t("Fill in"), (list) => list.push(...objs));
    }
    if (what === "open-split") splitDialog();
    if (what === "download-pages") downloadDialog(detail.pages, detail.name);
    if (what === "placing" && !state.placing && state.tool !== "select" && ["sign", "image"].includes(state.tool)) setTool("select");
  });
  emit("history");
  document.addEventListener("panelchange", () => renderRail());
  initDesktop();

  window.addEventListener("beforeunload", (e) => {
    if (Date.now() - externalOpenedAt < 3000) return; // a mailto: or ms-settings: link does not leave the page
    if (anyDirty()) { e.preventDefault(); e.returnValue = ""; }
  });
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });

  // Start the PDF engine early, so the first file opens quickly. (Opening a file starts it anyway.)
  let warming = false;
  const warm = () => {
    if (warming) return;
    warming = true;
    startWorker().catch((err) => toast(err.message, "error", 10000));
  };
  const soon = () => ("requestIdleCallback" in window ? requestIdleCallback(warm, { timeout: 2000 }) : setTimeout(warm, 500));
  const offline = "serviceWorker" in navigator && window.isSecureContext && !window.claude;
  const hadController = offline && Boolean(navigator.serviceWorker.controller);
  // On the very first visit, wait until the offline copy is in place (at most 15 s): the engine (5 MB) then
  // loads from it, instead of being downloaded twice, once for the page and once for the offline copy.
  if (offline && !hadController) setTimeout(warm, 15000); else soon();

  // Offline support (not available inside some embedded viewers, which is fine).
  if (offline) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // first visit: the offline copy is ready
      if (!hadController) return soon();
      // a new version took over: reload at once if nothing is open; otherwise offer it
      if (!state.pages.length) return location.reload();
      toast(t("A new version of Anchor PDF is ready. It loads the next time you open the app."), "ok", 8000);
    });
    navigator.serviceWorker.register("sw.js").catch(warm);
  }
  // Browser tests only (automation cannot click native file pickers): open files together with their file handles, as Edge does.
  if (navigator.webdriver) {
    window.__anchorTest = {
      openHandles: async (handles) => {
        const files = await Promise.all(handles.map((x) => x.getFile()));
        await openFiles(files, { handle: handles.length === 1 ? handles[0] : null, newTab: true });
      },
    };
  }
  startupDefaultQuestion();
  // the rating card: after a save, once the app has been used on a few days (rating.js)
  initRating({ beforeExternal: () => { externalOpenedAt = Date.now(); }, busy: () => commandsOpen() || readModeOn() || app.classList.contains("reading") });
  on((what) => { if (what === "saved") afterSave(); });
  // Files opened with "Open with" when installed as an app
  if ("launchQueue" in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files?.length) return;
      launchedWithFiles = true;
      try { localStorage.setItem(FROM_FILE_KEY, "1"); } catch { /* private mode */ }
      const files = await Promise.all(params.files.map((fh) => fh.getFile()));
      // each file you open with "Open with" (or by double-clicking it) gets its own tab
      for (const [i, f] of files.entries()) await openFiles([f], { handle: params.files[i], newTab: state.pages.length > 0 });
    });
  }
}

init();
