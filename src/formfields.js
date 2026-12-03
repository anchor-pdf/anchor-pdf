// SPDX-License-Identifier: AGPL-3.0-or-later
// Making a fillable form: the options of the Form fields tool and of a field, and the Field properties panel.
// The fields become real PDF form fields when the file is saved (engine.js, addFields).
import { t, tn } from "./i18n.js";
import { state, editObjects, findObject, on } from "./state.js";
import { h, icon, openPanel, panelId, closePanel, clamp } from "./util.js";
import { FIELD_NAMES } from "./viewer.js";

export const FIELD_KINDS = ["text", "check", "radio", "choice", "date", "sign"];
export const FIELD_ICONS = { text: "ftext", check: "fcheck", radio: "fradio", choice: "fchoice", date: "calendar", sign: "fsign" };
export const DATE_FORMATS = ["dd/mm/yyyy", "mm/dd/yyyy", "yyyy-mm-dd", "dd.mm.yyyy"];

const change = (key, id, label, fn) => editObjects(key, label, (l) => { const o = l.find((x) => x.id === id); if (o) fn(o); });

// The words of a field for the options bar: its name, or the group of a radio button.
export function fieldQuick(key, o) {
  const input = h("input", { type: "text", value: o.kind === "radio" ? o.group : o.name, "aria-label": o.kind === "radio" ? t("Group name") : t("Field name"), size: "14", spellcheck: "false" });
  input.addEventListener("change", () => {
    const v = input.value.trim();
    if (!v) { input.value = o.kind === "radio" ? o.group : o.name; return; }
    change(key, o.id, t("Rename field"), (x) => { if (x.kind === "radio") x.group = v; else x.name = v; });
  });
  return h("label", {}, o.kind === "radio" ? t("Group") : t("Name"), input);
}

let current = null; // { key, id } of the field the panel shows
on((what, detail) => {
  if (what === "objects" && current && detail === current.key && panelId() === "fieldprops") {
    if (!findObject(current.key, current.id)) closePanel();
  }
});

// Field properties: everything about one field, in the panel beside the page.
export function fieldPanel(key, id) {
  const o = findObject(key, id);
  if (!o) return;
  current = { key, id };
  const set = (label, fn) => change(key, id, label, fn);
  const text = (label, get, put, attrs = {}) => {
    const i = h("input", { type: "text", value: get() || "", spellcheck: "false", ...attrs });
    i.addEventListener("change", () => set(label, (x) => put(x, i.value.trim())));
    return h("label", {}, label, i);
  };
  const check = (label, get, put) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: Boolean(get()), onchange: (e) => set(label, (x) => put(x, e.target.checked)) }), label);
  const rows = [];
  if (o.kind === "radio") {
    rows.push(text(t("Group name"), () => o.group, (x, v) => { if (v) x.group = v; }));
    rows.push(text(t("Value of this button"), () => o.choice, (x, v) => { if (v) x.choice = v; }));
    rows.push(h("p", { class: "muted" }, t("Radio buttons with the same group name go together: choosing one clears the others.")));
  } else {
    rows.push(text(t("Name"), () => o.name, (x, v) => { if (v) x.name = v; }));
  }
  rows.push(text(t("Description for screen readers"), () => o.tip, (x, v) => { x.tip = v; }, { placeholder: t("For example: Your date of birth") }));
  rows.push(check(t("Required"), () => o.required, (x, v) => { x.required = v; }));
  rows.push(check(t("Read only"), () => o.readonly, (x, v) => { x.readonly = v; }));
  if (o.kind === "text" || o.kind === "date" || o.kind === "choice") {
    const size = h("select", { onchange: (e) => set(t("Change field"), (x) => { x.size = Number(e.target.value); }) },
      [0, 8, 9, 10, 11, 12, 14, 16, 18].map((n) => h("option", { value: n, selected: n === (o.size || 0) }, n ? `${n} pt` : t("Fit the field"))));
    rows.push(h("label", {}, t("Text size"), size));
  }
  if (o.kind === "text") {
    rows.push(check(t("Several lines"), () => o.multiline, (x, v) => { x.multiline = v; }));
    const max = h("input", { type: "number", min: 0, max: 9999, value: o.maxLen || 0 });
    max.addEventListener("change", () => set(t("Change field"), (x) => { x.maxLen = clamp(Number(max.value) || 0, 0, 9999); }));
    rows.push(h("label", {}, t("Most characters (0: no limit)"), max));
    rows.push(text(t("Text to start with"), () => o.value, (x, v) => { x.value = v; }));
  }
  if (o.kind === "date") {
    const fmt = h("select", { onchange: (e) => set(t("Change field"), (x) => { x.dateFmt = e.target.value; }) },
      DATE_FORMATS.map((f) => h("option", { value: f, selected: f === (o.dateFmt || "dd/mm/yyyy") }, f.toUpperCase())));
    rows.push(h("label", {}, t("Date format"), fmt));
    rows.push(h("p", { class: "muted" }, t("Most PDF apps check the date and offer a calendar.")));
  }
  if (o.kind === "choice") {
    const opts = h("textarea", { rows: 5, spellcheck: "true" });
    opts.value = (o.options || []).join("\n");
    opts.addEventListener("change", () => set(t("Change field"), (x) => {
      x.options = opts.value.split("\n").map((s) => s.trim()).filter(Boolean);
      if (x.value && !x.options.includes(x.value)) x.value = "";
    }));
    rows.push(h("label", {}, t("Choices, one per line"), opts));
    rows.push(check(t("People can also type their own"), () => o.editable, (x, v) => { x.editable = v; }));
  }
  if (o.kind === "check") rows.push(check(t("Ticked to start with"), () => o.value, (x, v) => { x.value = v; }));
  if (o.kind === "radio") rows.push(check(t("Chosen to start with"), () => o.value, (x, v) => { x.value = v; }));
  if (o.kind === "sign") rows.push(h("p", { class: "muted" }, t("An empty field where people sign, in this app or in another PDF app.")));
  openPanel({
    id: "fieldprops",
    title: FIELD_NAMES()[o.kind] || t("Form field"),
    body: h("div", { class: "options fieldprops" }, ...rows),
    onClose: () => { current = null; },
  });
}

// How many fields the user added (shown on "Try the form").
export const fieldCount = () => Object.values(state.objects).flat().filter((o) => o.type === "field").length;
export const fieldsLabel = (n) => tn(n, "{n} field", "{n} fields");
