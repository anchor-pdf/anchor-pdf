// SPDX-License-Identifier: AGPL-3.0-or-later
// Printing: builds the PDF with everything you added, turns each page into an image at
// print resolution, and hands those pages to the browser's own print dialog.
import { t, tn } from "./i18n.js";
import { state } from "./state.js";
import { call } from "./rpc.js";
import { buildPdf } from "./export.js";
import { busy, downloadDialog } from "./dialogs.js";
import { h, toast, openDialog } from "./util.js";

let printing = false;

// `desktopPrint` is the Claude desktop app's print call when Anchor PDF runs there as an app.
export async function printDocument({ desktopPrint = null } = {}) {
  if (!state.pages.length || printing) return;
  printing = true;
  const urls = [];
  let area = null, style = null, info = null;
  const cleanup = () => {
    area?.remove();
    style?.remove();
    urls.forEach((u) => URL.revokeObjectURL(u));
    printing = false;
  };
  try {
    busy(t("Preparing to print…"), 0);
    const { bytes } = await buildPdf({ forPrint: true });
    info = await call("open", [bytes, "print.pdf", "application/pdf"], { transfer: [bytes.buffer] });
    const n = info.pageCount;
    const dpi = n > 100 ? 120 : n > 30 ? 150 : 200;
    area = h("div", { id: "printArea", "aria-hidden": "true" });
    const names = new Map();
    const rules = [];
    for (let i = 0; i < n; i++) {
      busy(t("Preparing page {0} of {n} for printing…", { "0": i + 1, n }), i / n);
      const [jpg] = await call("pageImages", [info.id, [i], "jpg", dpi, 90]);
      const url = URL.createObjectURL(new Blob([jpg], { type: "image/jpeg" }));
      urls.push(url);
      const w = info.pages[i].w.toFixed(2), ht = info.pages[i].h.toFixed(2);
      const sizeKey = `${w}x${ht}`;
      if (!names.has(sizeKey)) {
        const name = `anchorp${names.size}`;
        names.set(sizeKey, name);
        rules.push(`@page ${name} { size: ${w}pt ${ht}pt; margin: 0; }`, `#printArea .${name} { page: ${name}; width: ${w}pt; height: ${ht}pt; }`);
      }
      area.append(h("div", { class: `print-page ${names.get(sizeKey)}` }, h("img", { src: url, alt: "" })));
    }
    call("close", [info.id]);
    info = null;
    style = h("style", { id: "printStyle" }, rules.join("\n"));
    document.head.append(style);
    document.body.append(area);
    await Promise.all([...area.querySelectorAll("img")].map((img) => img.decode().catch(() => {})));
    busy(false);
  } catch (err) {
    busy(false);
    if (info) call("close", [info.id]);
    cleanup();
    toast(t("Could not prepare the pages for printing: ") + err.message, "error", 8000);
    return;
  }

  if (desktopPrint) {
    try {
      await desktopPrint();
    } catch (err) {
      toast(/EBUSY|ENOTSUP/.test(err?.message || "") ? t("Click once in the window, then try Print again.") : t("Printing did not start: ") + (err?.message || err), "error", 8000);
    } finally {
      cleanup();
    }
    return;
  }

  // Some embedded viewers (like Claude's artifact preview) block the print dialog without telling the page.
  let started = false;
  const onBefore = () => { started = true; };
  window.addEventListener("beforeprint", onBefore, { once: true });
  window.addEventListener("afterprint", () => setTimeout(cleanup, 300), { once: true });
  try {
    window.print();
  } catch {
    started = false;
  }
  setTimeout(() => {
    window.removeEventListener("beforeprint", onBefore);
    if (started) return;
    cleanup();
    if (window.claude) blockedHelp();
  }, 700);
}

function blockedHelp() {
  const { close } = openDialog({
    title: t("Printing is blocked here"),
    body: h("div", { class: "options" },
      h("p", {}, t("This preview runs inside Claude, which does not let pages open the print dialog.")),
      h("p", { class: "muted" }, t("Download the PDF and print it from your PDF reader, or install Anchor PDF as an app from the menu: printing works there.")),
    ),
    actions: [
      h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Close")),
      h("button", { type: "button", class: "primary", onclick: () => { close(); downloadDialog(); } }, t("Download the PDF")),
    ],
  });
}
