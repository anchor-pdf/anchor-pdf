// SPDX-License-Identifier: AGPL-3.0-or-later
// Links: what a drawn link points at (a web address, an e-mail address or a page of this document), and links made
// from the web and e-mail addresses written in the text.
import { t, tn } from "./i18n.js";
import { state, emit, history, setObjects, pageByKey } from "./state.js";
import { call } from "./rpc.js";
import { h, icon, toast, clone, uid } from "./util.js";
import { scrollToPage, updateSelected } from "./viewer.js";
import { busy } from "./dialogs.js";

// What a person types becomes an address a PDF reader can open; anything else (scripts, files) is refused.
export function normalizeAddress(v) {
  v = String(v || "").trim();
  if (!v) return "";
  if (/^mailto:/i.test(v)) return v;
  if (/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(v)) return "mailto:" + v;
  if (/^https?:\/\//i.test(v)) return v;
  if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/i.test(v)) return "https://" + v;
  return null;
}

// The bar above the page for a selected link: a web address or a page, and a way to try it.
export function linkControls(o, seg) {
  const kind = o.to ? "page" : "web";
  const parts = [];
  parts.push(seg([["web", t("Web address"), "globe"], ["page", t("Page"), "pages"]], kind, (k) => {
    if (k === kind) return;
    if (k === "page") updateSelected(t("Change link"), (x) => { x.to = state.pages[state.currentPage || 0]?.key || state.pages[0].key; x.uri = ""; x.toY = null; });
    else updateSelected(t("Change link"), (x) => { x.to = null; x.uri = ""; });
    emit("selection");
  }, t("Link to")));
  if (kind === "web") {
    const input = h("input", { type: "text", inputmode: "url", class: "link-uri", placeholder: "https://… " + t("or an e-mail address"), "aria-label": t("Web or e-mail address"), value: (o.uri || "").replace(/^mailto:/i, ""), style: { width: "18em" } });
    const commit = () => {
      const uri = normalizeAddress(input.value);
      if (uri === null) { input.setCustomValidity(t("Type a web address (https://…) or an e-mail address.")); input.reportValidity(); return; }
      input.setCustomValidity("");
      if (uri !== (o.uri || "")) updateSelected(t("Change link"), (x) => { x.uri = uri; x.to = null; });
    };
    input.addEventListener("change", commit);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); commit(); input.blur(); } });
    parts.push(input);
    if (o.uri && /^https?:/i.test(o.uri)) parts.push(h("button", { type: "button", class: "secondary", title: t("Open the address in a new tab, to check it"), onclick: () => window.open(o.uri, "_blank", "noopener") }, icon("open", 18), t("Try it")));
  } else {
    const n = state.pages.length;
    const cur = Math.max(1, state.pages.findIndex((p) => p.key === o.to) + 1);
    const input = h("input", { type: "number", min: "1", max: String(n), value: String(cur), "aria-label": t("Page number"), style: { width: "5em" } });
    input.addEventListener("change", () => {
      const i = Math.min(n, Math.max(1, Math.round(Number(input.value) || 1))) - 1;
      updateSelected(t("Change link"), (x) => { x.to = state.pages[i].key; x.uri = ""; x.toY = null; });
    });
    parts.push(h("label", {}, t("Page"), input, h("span", { class: "muted" }, t("of {n}", { n }))));
    parts.push(h("button", { type: "button", class: "secondary", onclick: () => { const i = state.pages.findIndex((p) => p.key === o.to); if (i >= 0) scrollToPage(i); } }, icon("pages", 18), t("Go there")));
  }
  return parts;
}

const overlaps = (a, b) => a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;

// Every web and e-mail address in the text that is no link yet becomes one (one undo step for the whole document).
export async function linksFromAddresses() {
  if (!state.pages.length) return;
  const bySrc = new Map();
  state.pages.forEach((p) => { if (!bySrc.has(p.src)) bySrc.set(p.src, new Set()); bySrc.get(p.src).add(p.index); });
  const adds = new Map();
  let n = 0;
  busy(t("Looking for web addresses…"));
  try {
    for (const [src, set] of bySrc) {
      const res = await call("webLinks", [src, [...set]]);
      for (const r of res) {
        for (const p of state.pages.filter((q) => q.src === src && q.index === r.index)) {
          const mine = (state.objects[p.key] || []).filter((o) => o.type === "link");
          const list = r.links.filter((l) => !mine.some((m) => overlaps(m, l)));
          if (!list.length) continue;
          adds.set(p.key, list.map((l) => ({ id: uid(), type: "link", x: l.x, y: l.y, w: l.w, h: l.h, uri: l.uri, to: null, toY: null })));
          n += list.length;
        }
      }
    }
  } catch (err) {
    busy(false);
    return toast(t("Could not read the text: ") + err.message, "error");
  }
  busy(false);
  if (!n) return toast(t("No web or e-mail addresses without a link were found. A scan needs Searchable (OCR) first."), "info", 6000);
  const before = new Map([...adds.keys()].map((k) => [k, clone(state.objects[k] || [])]));
  for (const [k, list] of adds) state.objects[k] = [...(state.objects[k] || []), ...list];
  const after = new Map([...adds.keys()].map((k) => [k, clone(state.objects[k])]));
  history.push({
    label: t("Links from web addresses"),
    undo: () => before.forEach((l, k) => setObjects(k, clone(l))),
    redo: () => after.forEach((l, k) => setObjects(k, clone(l))),
  });
  for (const k of adds.keys()) emit("objects", k);
  toast(tn(n, "{n} address is now a link.", "{n} addresses are now links."), "ok");
}

export const pageLinkCount = (key) => (state.objects[key] || []).filter((o) => o.type === "link").length;
export const linkTarget = (o) => (o.uri ? o.uri : o.to ? pageByKey(o.to) : null);
