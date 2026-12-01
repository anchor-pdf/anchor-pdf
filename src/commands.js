// SPDX-License-Identifier: AGPL-3.0-or-later
// The command bar (Ctrl+K, or the search box in the top bar): type what you want to do,
// in the words you know from other apps, and go straight there.
import { t, tn } from "./i18n.js";
import { h, icon, macKeys } from "./util.js";

// Lower case without accents, so "e-mail", "E-mail" and "é-mail" match; letters that do not decompose
// (Turkish ı, Polish ł, German ß) are mapped by hand.
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i").replace(/ł/g, "l").replace(/ß/g, "ss");

// How well a command fits what was typed. Every typed word has to start a word of the command's
// name or of one of its other names; whole words and the command's own name count most.
function score(cmd, q) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  // Other names count in English and in the interface language, so both "merge" and its translation work.
  const keys = cmd.keys || [];
  const names = [cmd.label, ...keys, ...keys.map((k) => t(k))].map(norm);
  let total = 0;
  for (const w of words) {
    let best = 0;
    names.forEach((text, i) => {
      const own = i === 0;
      const tokens = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      // a word early in the name is what the command is about ("Send by e-mail" before "…, e-mail, phone")
      const early = (k) => (own ? 0.05 / (1 + k) : 0);
      const whole = tokens.indexOf(w);
      const start = whole < 0 ? tokens.findIndex((t) => t.startsWith(w)) : -1;
      if (whole >= 0) best = Math.max(best, (own ? 3 : 2.5) + early(whole));
      else if (start >= 0) best = Math.max(best, (own ? 2 : 1.5) + early(start));
      else if (w.length >= 4 && text.includes(w)) best = Math.max(best, 1);
    });
    if (!best) return 0;
    total += best;
  }
  return total;
}

let current = null;
export const commandsOpen = () => Boolean(current);

// `commands`: [{ label, keys: [other names], icon, hint, run, when }]. `extra(q)` adds commands that
// depend on what was typed (such as "Go to page 12"); `onFind(q)` searches the document's text.
export function openCommands(commands, { extra = () => [], onFind = null } = {}) {
  current?.close();
  const input = h("input", { type: "search", class: "cmd-input", placeholder: t("What do you want to do? For example: merge, sign, page 3"), "aria-label": t("Search tools and actions"), autocomplete: "off", spellcheck: "false", role: "combobox", "aria-expanded": "true", "aria-controls": "cmdList" });
  const list = h("ul", { class: "cmd-list", id: "cmdList", role: "listbox" });
  const box = h("div", { class: "cmd-box", role: "dialog", "aria-modal": "true", "aria-label": t("Search tools and actions") },
    h("div", { class: "cmd-field" }, icon("search", 18), input, h("kbd", {}, t("Esc"))), list);
  const veil = h("div", { class: "cmd-veil", onmousedown: (e) => { if (e.target === veil) close(); } }, box);
  document.body.append(veil);
  let items = [], sel = 0;

  function render() {
    const q = input.value.trim();
    const ranked = commands.filter((c) => !c.when || c.when())
      .map((c, i) => [score(c, q), i, c]).filter(([s]) => s > 0)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, q ? 9 : 40).map(([, , c]) => c);
    items = [...extra(q), ...ranked];
    if (q.length >= 2 && onFind) items.push({ label: t("Find “{q}” in this document", { q }), icon: "search", run: () => onFind(q) });
    sel = Math.max(0, Math.min(sel, items.length - 1));
    list.replaceChildren(...(items.length ? items.map((c, i) => h("li", {
      id: "cmd-" + i, role: "option", "aria-selected": String(i === sel), class: i === sel ? "on" : null,
      onmousemove: () => { if (sel !== i) { sel = i; mark(); } }, onclick: () => go(i),
    }, icon(c.icon || "chevron", 18), h("span", { class: "cmd-label" }, c.label), c.hint ? h("kbd", {}, macKeys(c.hint)) : null))
      : [h("li", { class: "empty" }, t("Nothing found. Try another word, such as merge, sign or compress."))]));
    input.setAttribute("aria-activedescendant", items.length ? "cmd-" + sel : "");
  }
  function mark() {
    [...list.children].forEach((li, i) => { li.classList.toggle("on", i === sel); li.setAttribute("aria-selected", String(i === sel)); });
    list.children[sel]?.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", "cmd-" + sel);
  }
  function go(i) {
    const c = items[i];
    if (!c) return;
    close();
    c.run();
  }
  input.addEventListener("input", () => { sel = 0; render(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
    else if (e.key === "Enter") { e.preventDefault(); go(sel); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  const opener = document.activeElement;
  function close() {
    if (!current) return;
    veil.remove();
    current = null;
    opener?.focus?.();
  }
  current = { close };
  render();
  input.focus();
  return current;
}
