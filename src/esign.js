// SPDX-License-Identifier: AGPL-3.0-or-later
// Sign with an eID card (Belgian eID and other European cards) through Web eID: a free, open-source
// browser extension and app (https://web-eid.eu, MIT licence) that lets a web page ask the card
// for a signature. Web eID shows which website asks; the PIN is typed in a separate PIN window (for
// Belgian cards, the one of the official Belgian eID software, which Web eID uses to reach the card).
// The PDF never leaves this device. The talking to Web eID below follows its library web-eid.js (MIT,
// Estonian Information System Authority). The signature itself is built in pades.js.
import { t, tn } from "./i18n.js";
import { state } from "./state.js";
import { call } from "./rpc.js";
import { $, h, icon, toast, openDialog, saveFile, baseName, clamp } from "./util.js";
import { busy } from "./dialogs.js";
import { buildSpec } from "./export.js";
import { baselineRatio } from "./fonts.js";
import { signPdf, signerName, pickAlgorithm, b64 } from "./pades.js";
import { readCertificate } from "./asn1.js";

export const WEB_EID_URL = "https://web-eid.eu/";
export const BELGIAN_EID_URL = "https://eid.belgium.be/en";

/* ---------- Web eID: messages to and from the extension ---------- */

const LIB_VERSION = "2.1.0";
const pending = new Map();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener("message", (e) => {
    // only the extension's content script, which posts into this very window
    if (e.source !== window || e.origin !== window.location.origin) return;
    const m = e.data;
    if (typeof m?.action !== "string" || !m.action.startsWith("web-eid:")) return;
    const base = m.action.replace(/-(success|failure|ack)$/, "");
    const p = pending.get(base);
    if (!p) return;
    if (m.action.endsWith("-ack")) clearTimeout(p.ackTimer);
    else if (m.action.endsWith("-success")) { finish(base); p.resolve(m); }
    else if (m.action.endsWith("-failure")) { finish(base); p.reject(webEidError(m.error)); }
  });
}

function finish(base) {
  const p = pending.get(base);
  if (p) { clearTimeout(p.ackTimer); clearTimeout(p.replyTimer); pending.delete(base); }
}

function webEidError(err) {
  const e = new Error(err?.message || t("Web eID reported an error"));
  e.code = err?.code || "ERR_WEBEID_UNKNOWN_ERROR";
  return e;
}

const started = performance.now();
async function send(action, payload, timeout) {
  listen();
  if (!window.isSecureContext) throw webEidError({ code: "ERR_WEBEID_CONTEXT_INSECURE", message: t("This page is not secure (https)") });
  const wait = 1000 - (performance.now() - started); // the extension needs a moment after the page loads
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (pending.has(action)) throw webEidError({ code: "ERR_WEBEID_ACTION_PENDING", message: t("Web eID is already busy with this") });
  return new Promise((resolve, reject) => {
    const p = { resolve, reject };
    p.ackTimer = setTimeout(() => { finish(action); reject(webEidError({ code: "ERR_WEBEID_EXTENSION_UNAVAILABLE", message: t("Web eID was not found in this browser") })); }, 1000);
    p.replyTimer = setTimeout(() => { finish(action); reject(webEidError({ code: "ERR_WEBEID_ACTION_TIMEOUT", message: t("Web eID did not answer in time") })); }, timeout);
    pending.set(action, p);
    window.postMessage({ action, libraryVersion: LIB_VERSION, ...payload }, "*");
  });
}

const lang = () => (navigator.language || "en").slice(0, 2);
const webEid = {
  status: () => send("web-eid:status", {}, 6000),
  signingCertificate: () => send("web-eid:get-signing-certificate", { options: { lang: lang() } }, 6000 + 240000),
  sign: (certificate, hash, hashFunction) => send("web-eid:sign", { certificate, hash, hashFunction, options: { lang: lang() } }, 6000 + 240000),
};

function explain(err) {
  switch (err?.code) {
    case "ERR_WEBEID_EXTENSION_UNAVAILABLE": return t("Web eID was not found in this browser. Install it (see below), then reload this page.");
    case "ERR_WEBEID_NATIVE_UNAVAILABLE": return t("The Web eID extension is there, but its app is not installed or not running. Install Web eID from its website and restart the browser.");
    case "ERR_WEBEID_USER_CANCELLED": return t("Cancelled in the Web eID window.");
    case "ERR_WEBEID_USER_TIMEOUT": return t("Web eID waited too long for the card or the PIN. Try again.");
    case "ERR_WEBEID_VERSION_MISMATCH": case "ERR_WEBEID_VERSION_INVALID": return t("Web eID needs an update: install the latest version from its website.");
    case "ERR_WEBEID_NATIVE_FATAL": return t("Web eID could not use the card: ") + err.message + ". Check that the card is in the reader and that the Belgian eID software is installed.";
    case "ERR_WEBEID_ACTION_PENDING": return t("Web eID is still busy: finish or close its window first.");
    default: return err?.message || String(err);
  }
}

/* ---------- the panel ---------- */

let flow = null; // { cert, certB64, info, algorithm, placed, visible, cleanup }

export function esignDialog({ openSigned }) {
  cancelPlacing();
  flow = { visible: true, placed: null };
  const status = h("div", { class: "note-box", id: "eidStatus" }, t("Looking for Web eID…"));
  const who = h("div", { id: "eidWho", class: "muted" });
  const readBtn = h("button", { type: "button", class: "secondary", id: "eidRead", onclick: () => readCard() }, icon("idcard", 18), t("Read my card"));
  const whereVisible = h("input", { type: "radio", name: "eidWhere", value: "box", checked: true });
  const whereHidden = h("input", { type: "radio", name: "eidWhere", value: "none" });
  const placeHint = h("p", { class: "muted", id: "eidPlace" }, t("After reading your card, click on the page where the signature box goes."));
  const reason = h("input", { type: "text", id: "eidReason", placeholder: t("For example: I agree with this document"), maxlength: "120" });
  const location = h("input", { type: "text", id: "eidLocation", placeholder: t("City or town"), maxlength: "60" });
  const signBtn = h("button", { type: "button", class: "primary", id: "eidSign", disabled: true, onclick: () => doSign(openSigned) }, icon("sign", 18), t("Sign and save"));
  const body = h("div", { class: "options esign" },
    h("p", {}, t("A legally valid digital signature with your eID card (a qualified electronic signature in the EU). You type the PIN in a separate PIN window, never in this page, and your PDF never leaves this device.")),
    status,
    h("div", { class: "row" }, readBtn, who),
    h("div", { class: "options", role: "radiogroup", "aria-label": t("Signature box") },
      h("label", { class: "option" }, whereVisible, h("div", {}, h("strong", {}, t("A visible signature box")), h("span", {}, t("Shows your name and the date where you click.")))),
      h("label", { class: "option" }, whereHidden, h("div", {}, h("strong", {}, t("No visible box")), h("span", {}, "The signature is in the file only; PDF readers list it.")))),
    placeHint,
    h("label", { class: "stack" }, t("Reason (optional)"), reason),
    h("label", { class: "stack" }, t("Place (optional)"), location),
    h("details", { class: "muted" },
      h("summary", {}, t("What you need, once")),
      h("ul", {},
        h("li", {}, t("A card reader (USB) with your eID card in it.")),
        h("li", {}, t("The Belgian eID software from "), h("a", { href: BELGIAN_EID_URL, target: "_blank", rel: "noopener" }, "eid.belgium.be"), t(" (you may have it already). Web eID uses it to reach a Belgian card, and it asks for the PIN.")),
        h("li", {}, t("Web eID: free and open source, made for EU eID cards, the Belgian one included. Install it from "), h("a", { href: WEB_EID_URL, target: "_blank", rel: "noopener" }, "web-eid.eu"), t(", turn on its extension when the browser asks, and restart the browser.")),
        h("li", {}, t("Works in Edge, Chrome and Firefox. Kids-ID cards cannot sign.")))));
  body.addEventListener("change", () => {
    flow.visible = whereVisible.checked;
    if (!flow.visible) { removePreview(); flow.placed = null; cancelPlacing(); }
    else if (flow.cert && !flow.placed) startPlacing();
    update();
  });
  const { close } = openDialog({ panel: "esign", title: t("Sign with your eID card"), body, actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Close")), signBtn], onClose: () => { cancelPlacing(); removePreview(); flow = null; } });
  flow.close = close;
  checkStatus();
}

async function checkStatus() {
  const el = $("#eidStatus");
  try {
    const s = await webEid.status();
    if (!el?.isConnected) return;
    el.className = "note-box";
    el.replaceChildren(icon("check", 16), t(" Web eID is ready (app {0}). Put your card in the reader.", { "0": s.nativeApp || "?" }));
  } catch (err) {
    if (!el?.isConnected) return;
    el.className = "warn-box";
    el.replaceChildren(explain(err), " ", h("a", { href: WEB_EID_URL, target: "_blank", rel: "noopener" }, t("Get Web eID")));
  }
}

async function readCard() {
  const who = $("#eidWho");
  try {
    who.textContent = t("Confirm in the Web eID window…");
    const r = await webEid.signingCertificate();
    const der = b64.decode(r.certificate);
    const info = readCertificate(der);
    if (info.notAfter && info.notAfter < new Date()) throw new Error(t("this certificate expired on {0}", { "0": info.notAfter.toLocaleDateString() }));
    flow.cert = der;
    flow.certB64 = r.certificate;
    flow.info = info;
    flow.name = signerName(info.subject);
    flow.algorithm = pickAlgorithm(r.supportedSignatureAlgorithms, info.keyType);
    who.replaceChildren(icon("idcard", 16), " ", h("strong", {}, flow.name), info.notAfter ? t(" · valid until {0}", { "0": info.notAfter.toLocaleDateString() }) : "");
    if (flow.visible) startPlacing();
  } catch (err) {
    who.textContent = "";
    toast(t("Could not read the card: ") + explain(err), "error", 9000);
  }
  update();
}

function update() {
  const btn = $("#eidSign");
  if (!btn || !flow) return;
  btn.disabled = !flow.cert || (flow.visible && !flow.placed);
  const hint = $("#eidPlace");
  if (hint) {
    hint.hidden = !flow.visible;
    hint.textContent = !flow.cert ? t("After reading your card, click on the page where the signature box goes.")
      : flow.placed ? t("The box is on page {0}. Click elsewhere to move it.", { "0": state.pages.findIndex((p) => p.key === flow.placed.key) + 1 })
        : t("Now click on the page where the signature box goes.");
  }
}

/* ---------- placing the visible box ---------- */

const BOX = { w: 210, h: 58 };

function boxLines() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const when = `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())} (UTC${off >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)})`;
  const reason = $("#eidReason")?.value.trim();
  return { title: t("Digitally signed with eID by"), name: flow?.name || "", when, reason };
}

function startPlacing() {
  cancelPlacing();
  const pagesEl = $("#pages");
  if (!pagesEl) return;
  $("#app").dataset.placingSig = "1";
  const onDown = (e) => {
    const pageEl = e.target.closest?.(".page");
    if (!pageEl || !flow) return;
    e.preventDefault();
    e.stopPropagation();
    const layer = pageEl.querySelector(".pg-layer");
    const r = layer.getBoundingClientRect();
    const scale = r.width / parseFloat(layer.style.width);
    const p = state.pages.find((x) => x.key === pageEl.dataset.key);
    if (!p) return;
    const x = (e.clientX - r.left) / scale, y = (e.clientY - r.top) / scale;
    const x0 = clamp(x - BOX.w / 2, 4, Math.max(4, p.w - BOX.w - 4)), y0 = clamp(y - BOX.h / 2, 4, Math.max(4, p.h - BOX.h - 4));
    flow.placed = { key: p.key, rect: [x0, y0, x0 + BOX.w, y0 + BOX.h] };
    drawPreview(layer);
    update();
  };
  pagesEl.addEventListener("pointerdown", onDown, true);
  flow.cleanup = () => { pagesEl.removeEventListener("pointerdown", onDown, true); delete $("#app").dataset.placingSig; };
}

function cancelPlacing() {
  flow?.cleanup?.();
  if (flow) flow.cleanup = null;
}

function removePreview() {
  document.querySelectorAll(".esign-preview").forEach((el) => el.remove());
}

function drawPreview(layer) {
  removePreview();
  const [x0, y0, x1, y1] = flow.placed.rect;
  const l = boxLines();
  layer.append(h("div", { class: "esign-preview", style: { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` } },
    h("small", {}, l.title), h("strong", {}, l.name), h("small", {}, l.when)));
}

/* ---------- signing ---------- */

async function doSign(openSigned) {
  if (!flow?.cert) return;
  if (state.settings.security) return toast(t("This document is set to get a password. Signing and a password together are not supported yet: remove the password, sign, and share the signed file as it is."), "error", 10000);
  const f = flow;
  const index = f.visible ? state.pages.findIndex((p) => p.key === f.placed.key) : 0;
  const reason = $("#eidReason")?.value.trim() || "";
  const loc = $("#eidLocation")?.value.trim() || "";
  try {
    busy(t("Preparing the document…"));
    const spec = await buildSpec({ noSecurity: true });
    if (f.visible) {
      const [x0, y0, x1, y1] = f.placed.rect;
      const l = boxLines();
      const green = [0.11, 0.42, 0.28];
      const text = (font, size, str, top, color = [0.1, 0.1, 0.1]) => ({ type: "text", font, size, color, lines: [str], angle: 0, x: x0 + 8, y: top + baselineRatio(font) * size });
      const objs = [
        { type: "rect", x: x0, y: y0, w: x1 - x0, h: y1 - y0, stroke: green, fill: [0.96, 0.985, 0.97], lineWidth: 1 },
        text("sans", 7.5, l.title, y0 + 6, green),
        text("sans-bold", 11, l.name, y0 + 17),
        text("sans", 7.5, l.when, y0 + 33, [0.3, 0.3, 0.3]),
      ];
      if (l.reason) objs.push(text("sans", 7.5, l.reason.length > 52 ? l.reason.slice(0, 51) + "…" : l.reason, y0 + 44, [0.3, 0.3, 0.3]));
      (spec.objects[f.placed.key] ||= []).push(...objs);
    }
    const { bytes } = await call("build", [spec]);
    busy(t("Type your PIN in the PIN window…"));
    const { bytes: signed } = await signPdf({
      pdf: bytes, page: index, rect: f.visible ? f.placed.rect : null, cert: f.cert, algorithm: f.algorithm,
      name: f.name, reason, location: loc,
      sign: async (hash, hashFunction) => {
        const r = await webEid.sign(f.certB64, b64.encode(hash), hashFunction);
        return b64.decode(r.signature);
      },
    });
    busy(false);
    const name = `${baseName(state.fileName)} (signed).pdf`;
    const handle = await saveSigned(name, signed);
    f.close?.();
    toast(t("Signed by {name}. Saved as {1}.", { name: f.name, "1": handle?.name || name }), "ok", 9000, { label: t("Open it"), run: () => openSigned(new File([signed], handle?.name || name, { type: "application/pdf" }), handle) });
  } catch (err) {
    busy(false);
    console.error(err);
    toast(t("Not signed: ") + explain(err), "error", 10000);
  }
}

async function saveSigned(name, bytes) {
  if (window.showSaveFilePicker && !navigator.webdriver && window.top === window) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: t("PDF document"), accept: { "application/pdf": [".pdf"] } }] });
      const w = await handle.createWritable();
      await w.write(bytes);
      await w.close();
      return handle;
    } catch {
      // closed the save window: download it rather than lose a signature made with the PIN
    }
  }
  await saveFile(name, bytes);
  return null;
}
