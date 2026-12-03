// Makes test files for finding fields: a flat form drawn with lines and boxes (flatform.pdf), the same form
// as a scan (flatform-scan.pdf, a picture only), and comments files as other apps write them (comments.xfdf,
// comments.fdf). node tests/make_flatform.mjs [fixtures-dir]
import * as mupdf from "../vendor/mupdf/mupdf.js";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] || join(here, "fixtures");

const doc = new mupdf.PDFDocument();
const helv = doc.addSimpleFont(new mupdf.Font("Helvetica"));
const bold = doc.addSimpleFont(new mupdf.Font("Helvetica-Bold"));
const t = (x, y, s, size = 11, f = "F1") => `BT /${f} ${size} Tf ${x} ${y} Td (${s.replace(/[\\()]/g, "\\$&")}) Tj ET`;
const line = (x0, x1, y, w = 0.6) => `${w} w ${x0} ${y} m ${x1} ${y} l S`;
const box = (x, y, w, h, lw = 0.8) => `${lw} w ${x} ${y} ${w} ${h} re S`;
const c = [
  "0 G 0 g",
  t(72, 790, "Membership application", 18, "F2"),
  t(72, 740, "Full name:"), line(135, 400, 738),
  t(72, 712, "Date of birth: __/__/____"),
  t(72, 684, "E-mail: ______________________________"),
  t(72, 656, "City:"), line(103, 250, 654), t(270, 656, "Postcode:"), line(325, 420, 654),
  box(72, 622, 10, 10), t(88, 623, "I agree to the terms"),
  box(72, 602, 10, 10), t(88, 603, "Send me the newsletter"),
  box(72, 500, 451, 80), t(76, 568, "Comments", 9),
  t(72, 470, "Section 2", 13, "F2"), line(72, 523, 465, 1),
  // a table: labels on the left, answers on the right
  line(72, 523, 440), line(72, 523, 418), line(72, 523, 396), line(72, 523, 374),
  "0.6 w 72 374 m 72 440 l S 220 374 m 220 440 l S 523 374 m 523 440 l S",
  t(78, 425, "Company"), t(78, 403, "VAT number"), t(78, 381, "Phone"),
  line(72, 250, 150), t(72, 136, "Signature", 9), line(320, 450, 150), t(320, 136, "Date", 9),
].join("\n");
doc.insertPage(-1, doc.addPage([0, 0, 595.28, 841.89], 0, { Font: { F1: helv, F2: bold } }, c));
doc.setMetaData("info:Title", "Flat form test");
const bytes = doc.saveToBuffer("compress=yes").asUint8Array();
writeFileSync(join(OUT, "flatform.pdf"), bytes);

// The scan: the page as a grey picture at 150 dpi, slightly crooked lines are not needed for the test
const page = doc.loadPage(0);
const pix = page.toPixmap(mupdf.Matrix.scale(150 / 72, 150 / 72), mupdf.ColorSpace.DeviceGray, false, true);
const png = pix.asPNG();
const scan = new mupdf.PDFDocument();
const img = scan.addImage(new mupdf.Image(png));
scan.insertPage(-1, scan.addPage([0, 0, 595.28, 841.89], 0, { XObject: { Im0: img } }, "q 595.28 0 0 841.89 0 0 cm /Im0 Do Q"));
writeFileSync(join(OUT, "flatform-scan.pdf"), scan.saveToBuffer("compress=yes").asUint8Array());

// Comments as Acrobat writes them: a highlight with a reply, a review status, a sticky note, a text box and a drawing
writeFileSync(join(OUT, "comments.xfdf"), `<?xml version="1.0" encoding="UTF-8"?>
<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">
<annots>
<highlight color="#FFFF00" creationdate="D:20261201101500+01'00'" flags="print" date="D:20261201101500+01'00'" name="rev-hl-1" page="0" coords="72,752,240,752,72,736,240,736" rect="72,736,240,752" subject="Highlight" title="Reviewer"><contents>Check the spelling of this name.</contents></highlight>
<text color="#FFFF00" creationdate="D:20261201102000+01'00'" flags="print,nozoom,norotate" date="D:20261201102000+01'00'" name="rev-reply-1" icon="Comment" page="0" rect="72,736,92,756" subject="Sticky Note" title="Author" inreplyto="rev-hl-1" replyType="reply"><contents>Fixed, thanks.</contents></text>
<text color="#FFFF00" flags="hidden,print,nozoom,norotate" date="D:20261201102500+01'00'" name="rev-state-1" icon="Comment" page="0" rect="72,736,92,756" title="Author" inreplyto="rev-hl-1" replyType="reply" state="Completed" statemodel="Review"><contents>Completed set by Author</contents></text>
<text color="#FFD400" flags="print,nozoom,norotate" date="D:20261201103000+01'00'" name="rev-note-1" icon="Comment" page="0" rect="430,700,450,720" title="Reviewer" open="no"><contents>Add a field for the phone number?</contents></text>
<freetext flags="print" date="D:20261201103500+01'00'" name="rev-box-1" page="0" rect="300,560,500,590" title="Reviewer" width="1" justification="0"><contents>Make this box bigger.</contents><defaultappearance>/Helv 11 Tf 1 0 0 rg</defaultappearance></freetext>
<ink color="#1D4ED8" flags="print" date="D:20261201104000+01'00'" name="rev-ink-1" page="0" rect="420,140,520,170" title="Reviewer" width="2"><inklist><gesture>425,150;450,165;475,145;500,165;515,150</gesture></inklist></ink>
</annots>
<f href="flatform.pdf"/>
</xfdf>
`);

writeFileSync(join(OUT, "comments.fdf"), `%FDF-1.2
%âãÏÓ
1 0 obj
<</FDF<</Annots[2 0 R 3 0 R]/F(flatform.pdf)>>>>
endobj
2 0 obj
<</Type/Annot/Subtype/Square/Page 0/Rect[300 600 400 640]/C[1 0 0]/NM(fdf-sq-1)/T(Second reviewer)/Contents(Move these boxes up.)/F 4/BS<</W 2>>>>
endobj
3 0 obj
<</Type/Annot/Subtype/Text/Page 0/Rect[305 645 325 665]/IRT 2 0 R/NM(fdf-reply-1)/T(Second reviewer)/Contents(Or leave them.)/F 4>>
endobj
trailer
<</Root 1 0 R>>
%%EOF
`, "latin1");

// Form data as other apps export it, for form.pdf (fields: fullname, …)
writeFileSync(join(OUT, "formdata.xfdf"), `<?xml version="1.0" encoding="UTF-8"?>
<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">
<fields>
<field name="fullname"><value>Alex Morgan</value></field>
<field name="nosuchfield"><value>left out</value></field>
</fields>
</xfdf>
`);
console.log("made flatform.pdf, flatform-scan.pdf, comments.xfdf, comments.fdf, formdata.xfdf in", OUT);
