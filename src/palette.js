// SPDX-License-Identifier: AGPL-3.0-or-later
// The colour palette behind "More colours": 50 colours in 10 columns (greys and nine colours, from light to dark),
// the colours picked last, and the system's own colour picker for anything else.
import { h } from "./util.js";
import { t } from "./i18n.js";

const GREYS = [["White", "#ffffff"], ["Light grey", "#d1d5db"], ["Grey", "#9ca3af"], ["Dark grey", "#4b5563"], ["Black", "#000000"]];
const HUES = [
  ["Red", ["#fee2e2", "#fca5a5", "#ef4444", "#b91c1c", "#7f1d1d"]],
  ["Orange", ["#ffedd5", "#fdba74", "#f97316", "#c2410c", "#7c2d12"]],
  ["Yellow", ["#fef9c3", "#fde047", "#eab308", "#a16207", "#713f12"]],
  ["Green", ["#dcfce7", "#86efac", "#22c55e", "#15803d", "#14532d"]],
  ["Teal", ["#ccfbf1", "#5eead4", "#14b8a6", "#0f766e", "#134e4a"]],
  ["Blue", ["#dbeafe", "#93c5fd", "#3b82f6", "#1d4ed8", "#1e3a8a"]],
  ["Purple", ["#ede9fe", "#c4b5fd", "#8b5cf6", "#6d28d9", "#4c1d95"]],
  ["Pink", ["#fce7f3", "#f9a8d4", "#ec4899", "#be185d", "#831843"]],
  ["Brown", ["#efebe9", "#bcaaa4", "#8d6e63", "#5d4037", "#3e2723"]],
];
const SHADES = ["{color}: lightest shade", "{color}: light shade", null, "{color}: dark shade", "{color}: darkest shade"];
// names for the quick colours in the tool bars
const QUICK = { "#111111": "Black", "#1d4ed8": "Blue", "#d32f2f": "Red", "#0b7a3e": "Green", "#f57c00": "Orange", "#7c3aed": "Purple", "#ffd400": "Yellow", "#7ee081": "Green", "#7cc7ff": "Blue", "#ff9ecf": "Pink" };
const RECENT_KEY = "anchor-pdf:recent-colours";
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c || "");

// A name screen readers can say, such as "Blue: light shade"; colours without a name are read as their code.
export function colourName(hex) {
  const c = (hex || "").toLowerCase();
  if (QUICK[c]) return t(QUICK[c]);
  for (const [name, value] of GREYS) if (value === c) return t(name);
  for (const [name, shades] of HUES) {
    const i = shades.indexOf(c);
    if (i >= 0) return SHADES[i] ? t(SHADES[i], { color: t(name) }) : t(name);
  }
  return t("Colour ") + c;
}

function recentColours() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]").filter(isHex).slice(0, 10); } catch { return []; }
}

function remember(c) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([c, ...recentColours().filter((x) => x !== c)].slice(0, 10))); } catch { /* private mode */ }
}

let closeOpen = null;

export function openPalette(anchor, current, onPick) {
  closeOpen?.();
  const cur = (current || "").toLowerCase();
  const pick = (c) => { const v = c.toLowerCase(); remember(v); close(); onPick(v); };
  const cell = (c) => h("button", { type: "button", class: "pal-cell", "data-color": c, style: { background: c }, title: colourName(c), "aria-label": colourName(c), "aria-pressed": String(c === cur), tabindex: "-1", onclick: () => pick(c) });
  const grid = h("div", { class: "pal-grid" });
  for (let r = 0; r < 5; r++) {
    grid.append(cell(GREYS[r][1]));
    for (const [, shades] of HUES) grid.append(cell(shades[r]));
  }
  const recent = recentColours();
  const custom = h("input", { type: "color", class: "pal-native", value: isHex(cur) ? cur : "#000000", tabindex: "-1", "aria-hidden": "true" });
  custom.addEventListener("change", () => pick(custom.value));
  const pop = h("div", { class: "palette-pop", role: "dialog", "aria-label": t("More colours") },
    grid,
    recent.length ? h("div", { class: "pal-label" }, t("Recent colours")) : null,
    recent.length ? h("div", { class: "pal-grid pal-recent" }, recent.map(cell)) : null,
    h("button", { type: "button", class: "ghost pal-other", onclick: () => custom.click() }, t("Other colour")),
    custom);
  document.body.append(pop);

  // below the button, or above it when there is no room, always inside the window
  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pw - 8))}px`;
  pop.style.top = `${r.bottom + 6 + ph > innerHeight - 8 ? Math.max(8, r.top - ph - 6) : r.bottom + 6}px`;

  // arrow keys move through the colours (10 to a row), Enter picks, Escape closes
  const cells = [...pop.querySelectorAll(".pal-cell")];
  let at = Math.max(0, cells.findIndex((x) => x.getAttribute("aria-pressed") === "true"));
  const focusAt = (i) => { cells[at].tabIndex = -1; at = (i + cells.length) % cells.length; cells[at].tabIndex = 0; cells[at].focus(); };
  pop.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 10, ArrowUp: -10 }[e.key];
    if (step && e.target.classList.contains("pal-cell")) { e.preventDefault(); focusAt(at + step); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); anchor.focus(); }
  });
  cells.forEach((x, i) => x.addEventListener("focus", () => { at = i; }));
  const away = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  function close() {
    pop.remove();
    document.removeEventListener("pointerdown", away, true);
    closeOpen = null;
  }
  closeOpen = close;
  setTimeout(() => document.addEventListener("pointerdown", away, true), 0);
  focusAt(at);
}
