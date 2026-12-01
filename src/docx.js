// SPDX-License-Identifier: AGPL-3.0-or-later
// A small Word (.docx) writer. It rebuilds paragraphs, text styles and pictures from the
// page text; it does not try to copy the exact layout (columns, tables, positions).
import { zipSync, strToU8 } from "../vendor/fflate/fflate.js";

const esc = (s) =>
  s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const hexColor = (c) => {
  if (!c || c.length < 3) return null;
  const h = c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
  return h === "000000" ? null : h;
};

function run(span) {
  if (span.br) return "<w:r><w:br/></w:r>";
  const props = [];
  const fontName = span.mono ? "Courier New" : span.serif ? "Times New Roman" : "Arial";
  props.push(`<w:rFonts w:ascii="${fontName}" w:hAnsi="${fontName}" w:cs="${fontName}"/>`);
  if (span.bold) props.push("<w:b/>");
  if (span.italic) props.push("<w:i/>");
  const col = hexColor(span.color);
  if (col) props.push(`<w:color w:val="${col}"/>`);
  const hp = Math.max(2, Math.round(span.size * 2));
  props.push(`<w:sz w:val="${hp}"/><w:szCs w:val="${hp}"/>`);
  return `<w:r><w:rPr>${props.join("")}</w:rPr><w:t xml:space="preserve">${esc(span.text)}</w:t></w:r>`;
}

// Joins the lines of a text block into paragraphs. A line break is treated as a wrap (joined
// with a space) only when the next line's first word would not have fitted on the line before;
// otherwise the break was intended and is kept. A clearly larger gap starts a new paragraph.
function lineText(line) { return line.spans.map((s) => s.text).join(""); }

function paragraphs(block) {
  const out = [];
  const right = block.bbox[2];
  const tol = (block.bbox[2] - block.bbox[0]) * 0.03 + 2;
  const canWrap = block.lines.filter((l) => right - l.bbox[2] < tol).length >= 2;
  let cur = null, prev = null;
  for (const line of block.lines) {
    const text = lineText(line);
    const h = line.bbox[3] - line.bbox[1];
    const gap = prev ? line.bbox[1] - prev.bbox[3] : 0;
    if (!cur || gap > h * 0.8) {
      cur = { spans: [], x0: line.bbox[0], x1: line.bbox[2] };
      out.push(cur);
    } else {
      const avg = (line.bbox[2] - line.bbox[0]) / Math.max(1, text.length);
      const firstWord = (text.trim().split(/\s+/)[0] || "").length;
      const prevText = lineText(prev).trimEnd();
      const sentenceBreak = /[.!?:;]$/.test(prevText) && /^\p{Lu}/u.test(text.trim());
      const wrapped = canWrap && right - prev.bbox[2] < avg * (firstWord + 1) && !sentenceBreak;
      const last = cur.spans[cur.spans.length - 1];
      if (wrapped) {
        if (last && last.text.endsWith("-") && !last.text.endsWith(" -")) last.text = last.text.slice(0, -1);
        else if (last && !/\s$/.test(last.text)) last.text += " ";
      } else {
        if (last) last.text = last.text.replace(/\s+$/, "");
        cur.spans.push({ br: true });
      }
    }
    for (const s of line.spans) cur.spans.push({ ...s });
    cur.x0 = Math.min(cur.x0, line.bbox[0]);
    cur.x1 = Math.max(cur.x1, line.bbox[2]);
    prev = line;
  }
  for (const p of out) {
    const last = p.spans[p.spans.length - 1];
    if (last && !last.br) last.text = last.text.replace(/\s+$/, "");
  }
  return out;
}

export function buildDocx(pages) {
  const media = {};
  const rels = [];
  let imgN = 0;
  const body = [];
  const first = pages[0] || { width: 595, height: 842 };
  const margin = 54; // points
  const contentW = first.width - 2 * margin;

  pages.forEach((page, pi) => {
    if (pi > 0) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    const blocks = [...page.blocks].sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
    for (const block of blocks) {
      if (block.type === "image") {
        imgN++;
        const ext = block.jpeg ? "jpg" : "png";
        const name = `image${imgN}.${ext}`;
        media["word/media/" + name] = block.data;
        const rid = "rIdImg" + imgN;
        rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
        let w = block.bbox[2] - block.bbox[0], h = block.bbox[3] - block.bbox[1];
        if (w > contentW) { h *= contentW / w; w = contentW; }
        const cx = Math.round(w * 12700), cy = Math.round(h * 12700);
        body.push(
          `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${imgN}" name="Picture ${imgN}"/>` +
          `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
          `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${imgN}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
          `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
          `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
          `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
        );
        continue;
      }
      for (const para of paragraphs(block)) {
        const center = (para.x0 + para.x1) / 2;
        const centered = Math.abs(center - page.width / 2) < page.width * 0.04 && para.x1 - para.x0 < page.width * 0.7 && para.x0 > page.width * 0.15;
        const indent = Math.max(0, Math.round((para.x0 - margin) * 20));
        const pPr = centered
          ? '<w:pPr><w:jc w:val="center"/><w:spacing w:after="120"/></w:pPr>'
          : `<w:pPr><w:spacing w:after="120"/>${indent > 200 && indent < 6000 ? `<w:ind w:left="${indent}"/>` : ""}</w:pPr>`;
        body.push(`<w:p>${pPr}${para.spans.map(run).join("")}</w:p>`);
      }
    }
  });

  const twips = (pt) => Math.round(pt * 20);
  const orient = first.width > first.height ? ' w:orient="landscape"' : "";
  const sect = `<w:sectPr><w:pgSz w:w="${twips(first.width)}" w:h="${twips(first.height)}"${orient}/><w:pgMar w:top="${twips(margin)}" w:right="${twips(margin)}" w:bottom="${twips(margin)}" w:left="${twips(margin)}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
    `<w:body>${body.join("")}${sect}</w:body></w:document>`;

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    "</w:styles>";

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpg" ContentType="image/jpeg"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    "</Types>";

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    "</Relationships>";

  const docRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    rels.join("") + "</Relationships>";

  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const core =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:creator>Anchor PDF</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`;

  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rootRels),
    "word/document.xml": strToU8(documentXml),
    "word/styles.xml": strToU8(stylesXml),
    "word/_rels/document.xml.rels": strToU8(docRels),
    "docProps/core.xml": strToU8(core),
    ...media,
  });
}
