// Makes tests/fixtures/commented.pdf: two pages of text with comments made by "another app" (a note with a
// pop-up and a reply, a highlight with a remark, a text box), for the comment tools: node tests/make_commented.mjs
import * as mupdf from "../vendor/mupdf/mupdf.js";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const doc = new mupdf.PDFDocument();
const font = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
const lines = [
  ["The tenant pays the rent before the fifth day of each month.", "The deposit is two months of rent."],
  ["Either party may end this agreement with three months notice.", "This agreement is governed by the law of the place of the property."],
];
lines.forEach((ls, p) => {
  const ops = ["BT /F1 12 Tf 72 760 Td 16 TL"];
  ls.forEach((l, i) => ops.push(`${i ? "T* " : ""}(${l}) Tj`));
  ops.push("ET");
  const res = doc.addObject({ Font: { F1: font } });
  doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, res, ops.join("\n")));
});
const page = doc.loadPage(0);
const when = new Date(Date.UTC(2026, 10, 20, 9, 30));
const note = page.createAnnotation("Text");
note.setRect([400, 60, 420, 80]);
note.setContents("Check the date with the landlord.");
note.setAuthor("Reviewer");
note.setColor([1, 0.85, 0.1]);
note.setModificationDate(when);
note.setPopup([430, 60, 590, 160]);
note.update();
const reply = page.createAnnotation("Text");
reply.setRect([400, 60, 420, 80]);
reply.setContents("Agreed.");
reply.setAuthor("Owner");
reply.setModificationDate(when);
reply.getObject().put("IRT", note.getObject());
reply.update();
const hl = page.createAnnotation("Highlight");
// "fifth day" on the first line: the words are found with a search, as another app would
const q = page.search("fifth day")[0];
hl.setQuadPoints(q);
hl.setColor([1, 0.85, 0.1]);
hl.setContents("Is the fifth day right?");
hl.setAuthor("Reviewer");
hl.setModificationDate(when);
hl.update();
const p2 = doc.loadPage(1);
const box = p2.createAnnotation("FreeText");
box.setRect([300, 200, 500, 240]);
box.setContents("Text box from another app");
box.setDefaultAppearance("Helv", 11, [0, 0, 0.6]);
box.setAuthor("Reviewer");
box.setModificationDate(when);
box.update();
doc.setMetaData("info:Title", "Commented test");
writeFileSync(join(here, "fixtures", "commented.pdf"), doc.saveToBuffer("compress").asUint8Array());
console.log("wrote tests/fixtures/commented.pdf");
