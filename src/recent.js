// SPDX-License-Identifier: AGPL-3.0-or-later
import { t, tn } from "./i18n.js";
// Recent files: the files you opened last, so you can open them again with one click.
// Only a reference to each file is kept (a "file handle", which Edge and Chrome offer), with its
// name, size, page count and a small picture of the first page. All of it stays in this browser
// on this device, and "Clear the list" removes it. Browsers without file handles (Firefox, Safari)
// cannot reopen a file by themselves, so there the list is not kept at all.
//
// The list itself and the file references live in two separate stores: showing the list never
// reads a file reference back, only clicking an entry does. (Some browser builds have crashed when
// reading file references back in private windows; a guard turns the list off if that happens.)

const DB_NAME = "anchor-pdf";
const LIST = "recent";
const HANDLES = "handles";
const MAX = 12;
const OFF_KEY = "anchor-pdf:recent-off";
const GUARD_KEY = "anchor-pdf:recent-reading";

export const recentSupported = () => "showOpenFilePicker" in window && "indexedDB" in window && window.isSecureContext;

const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};

// The last read of a file reference never finished: the browser went down while reading it.
// Turn the list off rather than risk that again.
if (ls.get(GUARD_KEY)) {
  ls.del(GUARD_KEY);
  ls.set(OFF_KEY, "1");
}

export const recentEnabled = () => recentSupported() && ls.get(OFF_KEY) !== "1";

export async function setRecentEnabled(on) {
  if (on) ls.del(OFF_KEY);
  else { ls.set(OFF_KEY, "1"); await clearRecent(); }
}

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(LIST, { keyPath: "id" });
        req.result.createObjectStore(HANDLES);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

async function tx(stores, mode, fn) {
  const t = (await db()).transaction(stores, mode);
  const finished = new Promise((resolve, reject) => { t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); });
  const result = await fn(t);
  await finished;
  return result;
}

// Newest first. Reads only names, dates and pictures, never the file references.
export async function listRecent() {
  if (!recentEnabled()) return [];
  try {
    const all = await tx([LIST], "readonly", (t) => done(t.objectStore(LIST).getAll()));
    return all.sort((a, b) => b.opened - a.opened);
  } catch {
    return [];
  }
}

// Remembers a file that was just opened. `thumb` is a small picture (Blob) of its first page.
// A file with the same name replaces the older entry.
export async function addRecent({ handle, name, size, pages, thumb }) {
  if (!recentEnabled() || !handle || handle.kind !== "file") return;
  try {
    name = name || handle.name;
    const list = await listRecent();
    const same = list.find((r) => r.name.toLowerCase() === name.toLowerCase());
    const id = same?.id || Math.random().toString(36).slice(2, 12);
    const extra = list.filter((r) => r.id !== id).slice(MAX - 1);
    await tx([LIST, HANDLES], "readwrite", (t) => {
      t.objectStore(LIST).put({ id, name, size: size || 0, pages: pages || 0, thumb: thumb || null, opened: Date.now() });
      t.objectStore(HANDLES).put(handle, id);
      for (const r of extra) { t.objectStore(LIST).delete(r.id); t.objectStore(HANDLES).delete(r.id); }
    });
  } catch { /* the list is a convenience: never let it break opening a file */ }
}

export async function removeRecent(id) {
  try { await tx([LIST, HANDLES], "readwrite", (t) => { t.objectStore(LIST).delete(id); t.objectStore(HANDLES).delete(id); }); } catch { /* already gone */ }
}

export async function clearRecent() {
  try { await tx([LIST, HANDLES], "readwrite", (t) => { t.objectStore(LIST).clear(); t.objectStore(HANDLES).clear(); }); } catch { /* nothing to clear */ }
}

// Reads the file of an entry again. The browser may first ask for permission to read it.
export async function reopen(entry) {
  ls.set(GUARD_KEY, String(Date.now()));
  let h;
  try {
    h = await tx([HANDLES], "readonly", (t) => done(t.objectStore(HANDLES).get(entry.id)));
  } finally {
    ls.del(GUARD_KEY);
  }
  if (!h) throw new Error(t("the file reference is missing"));
  let perm = await h.queryPermission({ mode: "read" });
  if (perm !== "granted") perm = await h.requestPermission({ mode: "read" });
  if (perm !== "granted") throw new Error(t("permission to read the file was not given"));
  try {
    return { file: await h.getFile(), handle: h };
  } catch (err) {
    if (err?.name === "NotFoundError") throw new Error(t("the file was moved, renamed or deleted"));
    throw err;
  }
}

// "Today 14:05", "Yesterday 09:12", "26 Nov", "26 Nov 2025"
export function whenText(ms) {
  const d = new Date(ms), now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (diff === 0) return t("Today {time}", { time });
  if (diff === 1) return t("Yesterday {time}", { time });
  const opts = { day: "numeric", month: "short" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString([], opts);
}
