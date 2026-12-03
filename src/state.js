// SPDX-License-Identifier: AGPL-3.0-or-later
// The workspace: open files, the page list, what the user added, and undo/redo.
import { clone } from "./util.js";

export const state = {
  sources: new Map(), // id -> { id, name, pageCount, pages, hasForm, encrypted, password }
  pages: [], // [{ key, src, index, w, h }] in output order
  objects: {}, // page key -> [objects the user added]
  settings: { pageNumbers: null, watermark: null, security: null },
  fileName: "",
  fileHandle: null, // the opened file itself, when the browser lets us save straight back into it
  view: "welcome", // welcome | edit | organize
  tool: "select",
  style: {
    text: { family: "sans", bold: false, size: 12, color: "#111111" },
    draw: { color: "#1d4ed8", width: 2 },
    shape: { kind: "rect", color: "#d32f2f", width: 2, fill: "" },
    // kind: highlight | underline | strike | squiggly | replace | insert; each kind keeps its own colour
    highlight: { kind: "highlight", color: "#ffd400", colors: { underline: "#0b7a3e", strike: "#d32f2f", squiggly: "#d32f2f", replace: "#1d4ed8", insert: "#1d4ed8" } },
    // the Comment tool: a sticky note, a text box or a callout
    note: { kind: "note" },
    textbox: { color: "#d32f2f", fill: "", size: 12, border: 1 },
    // new form fields: text | check | radio | choice | date | sign
    field: { kind: "text", group: "", dateFmt: "dd/mm/yyyy" },
    fill: { kind: "check", size: 14, color: "#111111", dateFmt: "short" },
  },
  selection: null, // { key, id }
  hideComments: false, // "Hide comments": on screen only, the file keeps them
  zoom: 1,
  fit: "width",
  currentPage: 0,
  placing: null, // { imageId, w, h, url } while a signature or image waits for a click
  dirty: false,
};

const listeners = new Set();
export const on = (fn) => listeners.add(fn);
export function emit(what, detail) {
  for (const fn of listeners) fn(what, detail);
}

let keySeq = 0;
export const newKey = () => "p" + ++keySeq;

/* ---------- undo / redo ---------- */

const undoStack = [];
const redoStack = [];
export const history = {
  push(entry) {
    undoStack.push(entry);
    if (undoStack.length > 300) undoStack.shift();
    redoStack.length = 0;
    state.dirty = true;
    emit("history");
  },
  async undo() {
    const e = undoStack.pop();
    if (!e) return;
    await e.undo();
    redoStack.push(e);
    emit("history");
  },
  async redo() {
    const e = redoStack.pop();
    if (!e) return;
    await e.redo();
    undoStack.push(e);
    emit("history");
  },
  canUndo: () => undoStack.length > 0,
  canRedo: () => redoStack.length > 0,
  clear() {
    undoStack.length = 0;
    redoStack.length = 0;
    emit("history");
  },
  // Each document tab keeps its own undo history: hands out the current one and installs `next`.
  swap(next = null) {
    const cur = { undo: undoStack.splice(0), redo: redoStack.splice(0) };
    if (next) { undoStack.push(...next.undo); redoStack.push(...next.redo); }
    emit("history");
    return cur;
  },
};

/* ---------- objects ---------- */

export function setObjects(key, list) {
  state.objects[key] = list;
  if (state.selection && state.selection.key === key && !list.some((o) => o.id === state.selection.id)) {
    state.selection = null;
    emit("selection");
  }
  emit("objects", key);
}

// Changes one page's objects as a single undo step.
export function editObjects(key, label, mutate, before = null) {
  const prev = before || clone(state.objects[key] || []);
  const list = clone(state.objects[key] || []);
  mutate(list);
  const next = clone(list);
  state.objects[key] = list;
  history.push({ label, undo: () => setObjects(key, clone(prev)), redo: () => setObjects(key, clone(next)) });
  emit("objects", key);
}

export const findObject = (key, id) => (state.objects[key] || []).find((o) => o.id === id);

/* ---------- pages ---------- */

export function setPages(pages, label) {
  const prev = state.pages.map((p) => ({ ...p }));
  const next = pages.map((p) => ({ ...p }));
  state.pages = pages;
  emit("pages");
  if (label) {
    history.push({
      label,
      undo: () => { state.pages = prev.map((p) => ({ ...p })); emit("pages"); },
      redo: () => { state.pages = next.map((p) => ({ ...p })); emit("pages"); },
    });
  }
}

export const pageByKey = (key) => state.pages.find((p) => p.key === key);
export const totalObjects = () => Object.values(state.objects).reduce((n, l) => n + (l?.length || 0), 0);

// Pictures the user added (signatures, photos): id -> { url, w, h }. The bytes live in the worker.
export const images = new Map();

// Current search results: [{ key, quads }] and the index of the one in focus.
export const search = { hits: [], current: -1, query: "" };
