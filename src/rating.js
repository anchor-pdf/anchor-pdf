/* Asking for a rating in the Microsoft Store.
   Microsoft's rules for this: every rating request sends people to the Store's own rating page, whatever they
   think of the app; ask at a good moment (after real use, never in the middle of a task); never pay or reward
   anyone for a rating. So: a small card after a save, only once the app has been used on 3 different days.
   The version installed from the Store opens its own review page; a browser on Windows gets the Store page,
   where the app can be installed (free) and rated. "Not now" asks again after a week, "No thanks" after two
   weeks, and after "Rate it" the card never comes back (the menu entry stays). */
import { t } from "./i18n.js";
import { $, h, icon } from "./util.js";

const PRODUCT_ID = "9NMV7PZ5C9TT";
export const STORE_PAGE = `https://apps.microsoft.com/detail/${PRODUCT_ID}`;
export const STORE_REVIEW = `ms-windows-store://review/?ProductId=${PRODUCT_ID}`;
const DAY = 864e5;
export const RATING_RULES = { days: 3, saves: 1, notNow: 7 * DAY, noThanks: 14 * DAY };
const KEY = "anchor-pdf:rating"; // { days: ["2026-12-03", ...], saves, next, rated }
const STORE_KEY = "anchor-pdf:from-store"; // "1": this app was once started as the Microsoft Store version

const onWindows = /Windows NT/.test(navigator.userAgent);
const standalone = () => matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: minimal-ui)").matches;

// Edge starts a web app installed from the Microsoft Store with this referrer on its first page. Later pages
// (a reload, a new version) don't have it, so the app remembers it; in a normal browser tab it's the browser version.
function detectStore() {
  const now = document.referrer.startsWith("app-info://platform/microsoft-store");
  try {
    if (now) localStorage.setItem(STORE_KEY, "1");
    return now || (standalone() && localStorage.getItem(STORE_KEY) === "1");
  } catch { return now; }
}
export const fromStore = detectStore();
// the Microsoft Store is for Windows; inside an embedded viewer (Claude's) the app doesn't ask
export const canRate = () => onWindows && !window.claude;

function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
function write(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: no card */ } }
function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// A day the app was used with a document: opened, made or saved.
export function noteUse() {
  if (!canRate()) return;
  const s = read();
  const day = localDay();
  const days = s.days || [];
  if (days.includes(day)) return;
  s.days = [...days, day].slice(-10);
  write(s);
}

export function ratingDue(now = Date.now()) {
  if (!canRate()) return false;
  const s = read();
  return !s.rated && (s.days?.length || 0) >= RATING_RULES.days && (s.saves || 0) >= RATING_RULES.saves && now >= (s.next || 0);
}

let hooks = { beforeExternal: () => {}, busy: () => false };
export function initRating(h2) { hooks = { ...hooks, ...h2 }; }

// Opens the Store: the review page in the Store version, the Store's web page in a browser.
export function openRating() {
  if (fromStore) {
    hooks.beforeExternal();
    h("a", { href: STORE_REVIEW }).click();
  } else {
    window.open(STORE_PAGE, "_blank", "noopener");
  }
}

function answer(kind) {
  const s = read();
  if (kind === "rate") s.rated = true;
  else s.next = Date.now() + (kind === "never" ? RATING_RULES.noThanks : RATING_RULES.notNow);
  write(s);
}

let card = null;
function closeCard(kind) {
  if (!card) return;
  answer(kind);
  card.remove();
  card = null;
}

export function showRatingCard() {
  if (card) return card;
  const title = h("h2", { id: "rateTitle" }, t("Do you like Anchor PDF?"));
  card = h("div", { class: "rate-card", role: "dialog", "aria-modal": "false", "aria-labelledby": "rateTitle", "aria-describedby": "rateText" },
    h("div", { class: "rate-head" }, h("span", { class: "rate-star" }, icon("star", 22)), title,
      h("button", { type: "button", class: "icon ghost", "aria-label": t("Close"), onclick: () => closeCard("later") }, icon("x", 18))),
    h("p", { id: "rateText" }, fromStore
      ? t("A rating or a short review in the Microsoft Store helps other people find it.")
      : t("Anchor PDF is also in the Microsoft Store, free. A rating there helps other people find it.")),
    h("div", { class: "rate-actions" },
      h("button", { type: "button", class: "primary", onclick: () => { closeCard("rate"); openRating(); } }, fromStore ? t("Rate it") : t("Open the Store page")),
      h("button", { type: "button", class: "ghost", onclick: () => closeCard("later") }, t("Not now")),
      h("button", { type: "button", class: "ghost", onclick: () => closeCard("never") }, t("No thanks"))));
  card.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeCard("later"); } });
  document.body.append(card);
  return card;
}

// After a save: count it, and when the time has come, show the card a moment later (after the "Saved" message),
// unless something else is going on then (a dialog, full screen reading, the command box).
export function afterSave() {
  if (!canRate()) return;
  const s = read();
  s.saves = (s.saves || 0) + 1;
  write(s);
  noteUse();
  if (!ratingDue()) return;
  setTimeout(() => {
    if (card || !ratingDue() || hooks.busy() || $("#dialog")?.open || document.fullscreenElement) return;
    showRatingCard();
  }, 2500);
}
