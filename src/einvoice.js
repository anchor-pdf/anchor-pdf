// SPDX-License-Identifier: AGPL-3.0-or-later
// E-invoices made readable. Since 1 January 2026 Belgian companies send each other structured e-invoices
// (UBL, through the Peppol network) instead of PDFs. This turns a UBL invoice or credit note
// (Peppol BIS Billing 3.0) into a normal invoice as a PDF, in the interface language: tagged for screen
// readers (PDF/UA-1), fit for the archive (PDF/A-3b), with the original XML attached inside, so nothing
// is lost. Files the supplier put inside the e-invoice (often its own PDF) can be opened or saved.
// Everything happens on the device.

import { t, tn, lang, LOCALES } from "./i18n.js";
import { typstPdf, typstEngine } from "./typst.js";

const UBL = "urn:oasis:names:specification:ubl:schema:xsd:";

/* ---------- reading the XML ---------- */
const kids = (el, name) => (el ? [...el.children].filter((c) => c.localName === name) : []);
const kid = (el, name) => kids(el, name)[0] || null;
function at(el, path) {
  let cur = el;
  for (const p of path.split("/")) {
    cur = kid(cur, p);
    if (!cur) return null;
  }
  return cur;
}
const txt = (el, path) => ((path ? at(el, path) : el)?.textContent || "").trim();
const num = (s) => (s === "" || s == null ? NaN : Number(String(s).trim()));

export class EInvoiceError extends Error {}

function address(addr) {
  return addr ? {
    street: txt(addr, "StreetName"), extra: txt(addr, "AdditionalStreetName"), line: txt(addr, "AddressLine/Line"),
    zip: txt(addr, "PostalZone"), city: txt(addr, "CityName"), region: txt(addr, "CountrySubentity"), country: txt(addr, "Country/IdentificationCode"),
  } : null;
}

function party(p) {
  if (!p) return { name: "", legalName: "", companyId: "", vat: "", endpoint: null, address: null, contact: {} };
  const legal = kid(p, "PartyLegalEntity");
  const ep = kid(p, "EndpointID");
  return {
    name: txt(p, "PartyName/Name") || txt(legal, "RegistrationName"),
    legalName: txt(legal, "RegistrationName"),
    companyId: txt(legal, "CompanyID"),
    vat: kids(p, "PartyTaxScheme").map((s) => txt(s, "CompanyID")).find(Boolean) || "",
    endpoint: ep ? { id: ep.textContent.trim(), scheme: ep.getAttribute("schemeID") || "" } : null,
    address: address(kid(p, "PostalAddress")),
    contact: { name: txt(p, "Contact/Name"), phone: txt(p, "Contact/Telephone"), email: txt(p, "Contact/ElectronicMail") },
  };
}

const allowance = (a) => ({
  charge: txt(a, "ChargeIndicator") === "true",
  reason: txt(a, "AllowanceChargeReason") || txt(a, "AllowanceChargeReasonCode"),
  amount: num(txt(a, "Amount")),
  vatCat: txt(a, "TaxCategory/ID"),
  vatPct: txt(a, "TaxCategory/Percent"),
});

// Reads a UBL invoice or credit note. Throws EInvoiceError with a plain message for anything else.
export function parseEInvoice(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new EInvoiceError(t("This file is not valid XML, so it cannot be an e-invoice."));
  const root = doc.documentElement;
  if (root.localName === "CrossIndustryInvoice") throw new EInvoiceError(t("This is a CII e-invoice (Factur-X, ZUGFeRD or XRechnung). Anchor PDF reads UBL e-invoices, the format Peppol uses, for now."));
  const kind = root.localName === "Invoice" ? "invoice" : root.localName === "CreditNote" ? "creditnote" : null;
  if (!kind || !(root.namespaceURI || "").startsWith(UBL)) throw new EInvoiceError(t("This XML file is not an e-invoice Anchor PDF can read. It reads UBL invoices and credit notes, the format Peppol uses."));
  const lineTag = kind === "invoice" ? "InvoiceLine" : "CreditNoteLine";
  const qtyTag = kind === "invoice" ? "InvoicedQuantity" : "CreditedQuantity";
  const tot = kid(root, "LegalMonetaryTotal");
  const taxTotal = kids(root, "TaxTotal").find((x) => kids(x, "TaxSubtotal").length) || kid(root, "TaxTotal");
  return {
    kind,
    number: txt(root, "ID"),
    issueDate: txt(root, "IssueDate"),
    dueDate: txt(root, "DueDate") || kids(root, "PaymentMeans").map((pm) => txt(pm, "PaymentDueDate")).find(Boolean) || "",
    currency: txt(root, "DocumentCurrencyCode") || "EUR",
    notes: kids(root, "Note").map((n) => n.textContent.trim()).filter(Boolean),
    buyerRef: txt(root, "BuyerReference"),
    orderRef: txt(root, "OrderReference/ID"),
    contractRef: txt(root, "ContractDocumentReference/ID"),
    projectRef: txt(root, "ProjectReference/ID"),
    corrects: kids(root, "BillingReference").map((b) => txt(b, "InvoiceDocumentReference/ID")).filter(Boolean),
    period: { start: txt(root, "InvoicePeriod/StartDate"), end: txt(root, "InvoicePeriod/EndDate") },
    supplier: party(at(root, "AccountingSupplierParty/Party")),
    customer: party(at(root, "AccountingCustomerParty/Party")),
    delivery: { date: txt(root, "Delivery/ActualDeliveryDate"), address: address(at(root, "Delivery/DeliveryLocation/Address")) },
    payment: kids(root, "PaymentMeans").map((pm) => ({
      code: txt(pm, "PaymentMeansCode"),
      id: kids(pm, "PaymentID").map((x) => x.textContent.trim()).filter(Boolean).join(", "),
      iban: txt(pm, "PayeeFinancialAccount/ID"),
      accountName: txt(pm, "PayeeFinancialAccount/Name"),
      bic: txt(pm, "PayeeFinancialAccount/FinancialInstitutionBranch/ID"),
      mandate: txt(pm, "PaymentMandate/ID"),
    })),
    terms: kids(root, "PaymentTerms").map((x) => txt(x, "Note")).filter(Boolean).join(" "),
    allowances: kids(root, "AllowanceCharge").map(allowance),
    taxes: kids(taxTotal, "TaxSubtotal").map((s) => ({
      taxable: num(txt(s, "TaxableAmount")), amount: num(txt(s, "TaxAmount")),
      cat: txt(s, "TaxCategory/ID"), pct: txt(s, "TaxCategory/Percent"), reason: txt(s, "TaxCategory/TaxExemptionReason"),
    })),
    taxTotal: num(txt(taxTotal, "TaxAmount")),
    totals: {
      lines: num(txt(tot, "LineExtensionAmount")), excl: num(txt(tot, "TaxExclusiveAmount")), incl: num(txt(tot, "TaxInclusiveAmount")),
      allowances: num(txt(tot, "AllowanceTotalAmount")), charges: num(txt(tot, "ChargeTotalAmount")), prepaid: num(txt(tot, "PrepaidAmount")),
      rounding: num(txt(tot, "PayableRoundingAmount")), payable: num(txt(tot, "PayableAmount")),
    },
    lines: kids(root, lineTag).map((l) => {
      const q = kid(l, qtyTag);
      const item = kid(l, "Item");
      return {
        id: txt(l, "ID"), qty: num(q?.textContent), unit: q?.getAttribute("unitCode") || "", amount: num(txt(l, "LineExtensionAmount")),
        name: txt(item, "Name"), description: txt(item, "Description"), note: kids(l, "Note").map((n) => n.textContent.trim()).join(" "),
        sellersId: txt(item, "SellersItemIdentification/ID"), price: num(txt(l, "Price/PriceAmount")), baseQty: num(txt(l, "Price/BaseQuantity")),
        vatCat: txt(item, "ClassifiedTaxCategory/ID"), vatPct: txt(item, "ClassifiedTaxCategory/Percent"),
        period: { start: txt(l, "InvoicePeriod/StartDate"), end: txt(l, "InvoicePeriod/EndDate") },
        allowances: kids(l, "AllowanceCharge").map(allowance),
      };
    }),
    attachments: kids(root, "AdditionalDocumentReference").map((r) => {
      const bin = at(r, "Attachment/EmbeddedDocumentBinaryObject");
      return {
        id: txt(r, "ID"), description: txt(r, "DocumentDescription"),
        mime: bin?.getAttribute("mimeCode") || "", filename: bin?.getAttribute("filename") || "", base64: bin ? bin.textContent.replace(/\s+/g, "") : "",
        uri: txt(r, "Attachment/ExternalReference/URI"),
      };
    }).filter((a) => a.base64 || a.uri),
  };
}

/* ---------- making it readable ---------- */
const UNITS = { HUR: "h", MIN: "min", KGM: "kg", GRM: "g", TNE: "t", MTR: "m", KMT: "km", MTK: "m²", MTQ: "m³", LTR: "l", KWH: "kWh", MWH: "MWh" };
const PLAIN_UNITS = new Set(["C62", "H87", "EA", "XPP", "NAR", "NMP", "SET", "PR", "ZZ", "XUN", "XBX", ""]);
// days, weeks, months and years need the plural forms of the language ("1 jaar", "12 maanden")
const TIME = { DAY: ["{n} day", "{n} days"], WEE: ["{n} week", "{n} weeks"], MON: ["{n} month", "{n} months"], ANN: ["{n} year", "{n} years"] };
function unitName(code) {
  if (PLAIN_UNITS.has(code) || TIME[code]) return "";
  return UNITS[code] || code;
}
function vatName(cat, pct) {
  const special = { Z: t("Zero rated"), E: t("Exempt from VAT"), AE: t("Reverse charge"), K: t("Intra-community supply"), G: t("Export outside the EU"), O: t("Outside the scope of VAT") }[cat];
  if (special) return special;
  return pct === "" ? cat : `${Number(pct).toLocaleString(LOCALES[lang] || "en-GB")}%`;
}
// Belgian structured communication: 12 digits, shown as +++123/4567/89012+++
// (the first 10 digits modulo 97 give the last two; a remainder of 0 is written 97)
export function structured(s) {
  const d = s.replace(/[^0-9]/g, "");
  if (d.length !== 12 || !/^[+*\d\s/]+$/.test(s)) return "";
  const r = Number(d.slice(0, 10)) % 97;
  return (r === 0 ? 97 : r) === Number(d.slice(10)) ? `+++${d.slice(0, 3)}/${d.slice(3, 7)}/${d.slice(7)}+++` : "";
}
// BE0123456789 is shown as BE 0123.456.789
function vatNumber(v) {
  const m = /^BE([01]\d{9})$/i.exec(v.replace(/[\s.]/g, ""));
  return m ? `BE ${m[1].slice(0, 4)}.${m[1].slice(4, 7)}.${m[1].slice(7)}` : v;
}
const pay = (code) => ({ 30: t("Bank transfer"), 31: t("Bank transfer"), 42: t("Bank transfer"), 58: t("Bank transfer"), 49: t("Direct debit"), 59: t("Direct debit"), 48: t("Card"), 54: t("Card"), 55: t("Card"), 10: t("Cash") }[code] || "");

export function invoiceTitle(inv) {
  return (inv.kind === "creditnote" ? t("Credit note {number}", { number: inv.number }) : t("Invoice {number}", { number: inv.number })) + (inv.supplier.name ? ` · ${inv.supplier.name}` : "");
}
export function invoiceFileName(inv) {
  const base = `${inv.kind === "creditnote" ? t("Credit note") : t("Invoice")} ${inv.number}${inv.supplier.name ? " " + inv.supplier.name : ""}`;
  return base.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) + ".pdf";
}

// Everything the PDF shows, as ready-made text in the interface language (Typst only lays it out).
export function invoiceData(inv, xmlName) {
  const locale = LOCALES[lang] || "en-GB";
  const money = (n) => (Number.isFinite(n) ? new Intl.NumberFormat(locale, { style: "currency", currency: inv.currency }).format(n) : "");
  const date = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
    return m ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(+m[1], +m[2] - 1, +m[3])) : s || "";
  };
  const qty = (n) => (Number.isFinite(n) ? n.toLocaleString(locale, { maximumFractionDigits: 4 }) : "");
  const addrLines = (p) => {
    const a = p.address;
    const out = [];
    if (p.legalName && p.legalName !== p.name) out.push(p.legalName);
    if (a) {
      for (const l of [a.street, a.extra, a.line]) if (l) out.push(l);
      const city = [a.zip, a.city].filter(Boolean).join(" ");
      const place = [city, a.region].filter(Boolean).join(", ");
      if (place || a.country) out.push([place, a.country && a.country !== "BE" ? a.country : ""].filter(Boolean).join(" · ") || a.country);
    }
    if (p.vat) out.push(`${t("VAT number")}: ${vatNumber(p.vat)}`);
    if (p.companyId && p.companyId.replace(/\D/g, "") !== p.vat.replace(/\D/g, "")) out.push(`${t("Enterprise number")}: ${p.companyId}`);
    if (p.contact?.name) out.push(p.contact.name);
    const reach = [p.contact?.phone, p.contact?.email].filter(Boolean).join(" · ");
    if (reach) out.push(reach);
    return out;
  };
  const meta = [[t("Number"), inv.number], [t("Date"), date(inv.issueDate)]];
  if (inv.dueDate) meta.push([t("Due date"), date(inv.dueDate)]);
  if (inv.corrects.length) meta.push([t("Corrects invoice"), inv.corrects.join(", ")]);
  if (inv.orderRef) meta.push([t("Order"), inv.orderRef]);
  if (inv.buyerRef) meta.push([t("Your reference"), inv.buyerRef]);
  if (inv.contractRef) meta.push([t("Contract"), inv.contractRef]);
  if (inv.projectRef) meta.push([t("Project"), inv.projectRef]);
  if (inv.period.start || inv.period.end) meta.push([t("Period"), [date(inv.period.start), date(inv.period.end)].filter(Boolean).join(" – ")]);
  if (inv.delivery.date) meta.push([t("Delivered"), date(inv.delivery.date)]);
  const da = inv.delivery.address;
  if (da) meta.push([t("Delivery address"), [da.street, da.extra, [da.zip, da.city].filter(Boolean).join(" "), da.country].filter(Boolean).join(", ")]);
  const lines = inv.lines.map((l) => {
    const desc = [l.description !== l.name ? l.description : "", l.note, l.sellersId ? `${t("Item code")}: ${l.sellersId}` : "",
      l.period.start || l.period.end ? [date(l.period.start), date(l.period.end)].filter(Boolean).join(" – ") : "",
      ...l.allowances.map((a) => `${a.charge ? t("Charge") : t("Discount")}${a.reason ? ` (${a.reason})` : ""}: ${money(a.charge ? a.amount : -a.amount)}`)].filter(Boolean).join(" · ");
    const unit = unitName(l.unit);
    const withUnit = (n) => (TIME[l.unit] && Number.isFinite(n) ? tn(n, ...TIME[l.unit]).replace(String(n), qty(n)) : `${qty(n)}${unit ? " " + unit : ""}`);
    const per = Number.isFinite(l.baseQty) && l.baseQty !== 1 ? ` / ${withUnit(l.baseQty)}` : "";
    return { name: l.name || l.description || "", desc, qty: withUnit(l.qty), price: money(l.price) + per, vat: vatName(l.vatCat, l.vatPct), amount: money(l.amount) };
  });
  const T = inv.totals;
  const totals = [];
  const push = (label, n, bold = false) => { if (Number.isFinite(n)) totals.push([label, money(n), bold]); };
  if (inv.allowances.length) push(t("Total of the lines"), T.lines);
  push(t("Total excluding VAT"), T.excl);
  push(t("Total VAT"), inv.taxTotal);
  push(t("Total including VAT"), T.incl);
  if (T.prepaid) push(t("Already paid"), -T.prepaid);
  if (T.rounding) push(t("Rounding"), T.rounding);
  push(inv.kind === "creditnote" ? t("Amount to be refunded") : t("Amount to pay"), T.payable, true);
  const payment = [];
  let reference = "";
  let referenceLabel = "";
  for (const p of inv.payment) {
    const how = pay(p.code);
    if (how) payment.push([t("How"), how]);
    if (p.iban) payment.push([t("IBAN"), p.iban.replace(/(.{4})(?=.)/g, "$1 ")]);
    if (p.bic) payment.push([t("BIC"), p.bic]);
    if (p.accountName) payment.push([t("Account name"), p.accountName]);
    if (p.mandate) payment.push([t("Mandate"), p.mandate]);
    if (p.id && !reference) {
      const s = structured(p.id);
      reference = s || p.id;
      referenceLabel = s ? t("Structured communication") : t("Payment reference");
    }
  }
  if (inv.dueDate && payment.length) payment.push([t("Due date"), date(inv.dueDate)]);
  if (inv.terms) payment.push([t("Payment terms"), inv.terms]);
  const heading = inv.kind === "creditnote" ? t("Credit note") : t("Invoice");
  return {
    lang: lang || "en",
    title: invoiceTitle(inv),
    heading,
    labels: {
      to: inv.kind === "creditnote" ? t("To") : t("Invoice to"), lines: t("What was invoiced"), description: t("Description"), quantity: t("Quantity"), unitPrice: t("Unit price"),
      vat: t("VAT"), amount: t("Amount"), allowances: t("Discounts and charges"), vatSummary: t("VAT summary"), rate: t("Rate"), taxable: t("Taxable amount"),
      vatAmount: t("VAT amount"), payment: t("Payment"), notes: t("Notes"), attachments: t("Files inside the e-invoice"), page: t("Page {page} of {total}"),
    },
    supplier: { name: inv.supplier.name, lines: addrLines(inv.supplier) },
    customer: { name: inv.customer.name, lines: addrLines(inv.customer) },
    meta,
    lines,
    allowances: inv.allowances.map((a) => ({ label: `${a.charge ? t("Charge") : t("Discount")}${a.reason ? `: ${a.reason}` : ""}`, vat: vatName(a.vatCat, a.vatPct), amount: money(a.charge ? a.amount : -a.amount) })),
    vat: inv.taxes.map((x) => ({ rate: vatName(x.cat, x.pct) + (x.reason ? ` (${x.reason})` : ""), base: money(x.taxable), amount: money(x.amount) })),
    totals,
    payment,
    reference,
    referenceLabel,
    notes: inv.notes,
    attachments: inv.attachments.map((a) => [a.filename || a.id, a.description].filter(Boolean).join(": ") || a.uri),
    footer: t("Made by Anchor PDF from the e-invoice {name} (UBL). The original file is attached inside this PDF.", { name: xmlName }),
    xmlPath: "/" + attachName(xmlName),
    attachDescription: t("The original e-invoice (UBL), as received"),
  };
}

function attachName(name) {
  const n = (name || "e-invoice.xml").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^_+/, "");
  return /\.xml$/i.test(n) ? n : n + ".xml";
}

// The layout. All text comes from /invoice.json, so nothing in the e-invoice can act as Typst markup.
const TEMPLATE = String.raw`#let inv = json("/invoice.json")
#let L = inv.labels
#let brand = rgb("#1d6b47")
#let soft = luma(85)
#set document(title: inv.title, author: inv.supplier.name, keywords: ("e-invoice", "UBL", "Peppol"))
#set text(font: "Carlito", size: 10pt, lang: inv.lang)
#set par(leading: 0.55em)
#set page(paper: "a4", margin: (x: 18mm, top: 16mm, bottom: 22mm), footer: context {
  set text(size: 7.5pt, fill: soft)
  grid(columns: (1fr, auto), column-gutter: 8mm, inv.footer,
    align(right, L.page.replace("{page}", str(here().page())).replace("{total}", str(counter(page).final().first()))))
})
#show heading.where(level: 1): it => block(below: 8pt, text(size: 22pt, weight: "bold", fill: brand, it.body))
#show heading.where(level: 2): it => block(above: 14pt, below: 6pt, text(size: 9pt, weight: "bold", fill: brand, upper(it.body)))
#pdf.attach(inv.xmlPath, relationship: "source", mime-type: "application/xml", description: inv.attachDescription)

#grid(columns: (1fr, auto), column-gutter: 10mm,
  [
    #text(size: 14pt, weight: "bold", inv.supplier.name)
    #linebreak()
    #inv.supplier.lines.join(linebreak())
  ],
  align(right)[
    #heading(level: 1, inv.heading)
    #grid(columns: (auto, auto), column-gutter: 8pt, row-gutter: 5pt, align: (right, left),
      ..inv.meta.map(m => (text(fill: soft, m.at(0)), text(weight: "bold", m.at(1)))).flatten())
  ],
)

#heading(level: 2, L.to)
#text(size: 11pt, weight: "bold", inv.customer.name)
#linebreak()
#inv.customer.lines.join(linebreak())

#heading(level: 2, L.lines)
#table(
  columns: (1fr, auto, auto, auto, auto),
  stroke: (x, y) => if y == 0 { (bottom: 0.8pt + black) } else { (bottom: 0.4pt + luma(205)) },
  inset: (x: 4pt, y: 5pt),
  align: (x, y) => if x == 0 { left } else { right },
  table.header(..(L.description, L.quantity, L.unitPrice, L.vat, L.amount).map(c => text(weight: "bold", c))),
  ..inv.lines.map(l => (
    [#l.name#if l.desc != "" { linebreak(); text(size: 8.5pt, fill: soft, l.desc) }],
    l.qty, l.price, l.vat, l.amount,
  )).flatten(),
)

#if inv.allowances.len() > 0 {
  heading(level: 2, L.allowances)
  table(columns: (1fr, auto, auto), stroke: (x, y) => if y == 0 { (bottom: 0.8pt + black) } else { (bottom: 0.4pt + luma(205)) },
    inset: (x: 4pt, y: 5pt), align: (x, y) => if x == 0 { left } else { right },
    table.header(..(L.description, L.vat, L.amount).map(c => text(weight: "bold", c))),
    ..inv.allowances.map(a => (a.label, a.vat, a.amount)).flatten())
}

#grid(columns: (1fr, 74mm), column-gutter: 10mm,
  [
    #heading(level: 2, L.vatSummary)
    #table(columns: (1fr, auto, auto), stroke: (x, y) => if y == 0 { (bottom: 0.8pt + black) } else { (bottom: 0.4pt + luma(205)) },
      inset: (x: 4pt, y: 5pt), align: (x, y) => if x == 0 { left } else { right },
      table.header(..(L.rate, L.taxable, L.vatAmount).map(c => text(weight: "bold", c))),
      ..inv.vat.map(v => (v.rate, v.base, v.amount)).flatten())
  ],
  [
    #v(26pt)
    #grid(columns: (1fr, auto), row-gutter: 6pt, column-gutter: 8pt,
      ..inv.totals.map(r => if r.at(2) {
        (text(size: 12pt, weight: "bold", r.at(0)), text(size: 12pt, weight: "bold", r.at(1)))
      } else { (r.at(0), r.at(1)) }).flatten())
  ],
)

#if inv.payment.len() > 0 or inv.reference != "" {
  heading(level: 2, L.payment)
  grid(columns: (auto, 1fr), column-gutter: 10pt, row-gutter: 5pt, ..inv.payment.map(p => (text(fill: soft, p.at(0)), p.at(1))).flatten())
  if inv.reference != "" {
    v(6pt)
    block(stroke: 1.2pt + brand, inset: (x: 10pt, y: 8pt), radius: 4pt,
      [#text(fill: soft, inv.referenceLabel) #h(8pt) #text(size: 13pt, weight: "bold", inv.reference)])
  }
}

#if inv.notes.len() > 0 {
  heading(level: 2, L.notes)
  for n in inv.notes { par(n) }
}

#if inv.attachments.len() > 0 {
  heading(level: 2, L.attachments)
  list(..inv.attachments)
}
`;

// The PDF: PDF/A-3b and PDF/UA-1 with the XML attached; if the text has characters the font lacks,
// which the archive standard forbids, it falls back to a plain tagged PDF (still with the XML inside).
export async function invoicePdf(inv, xmlBytes, xmlName) {
  const data = invoiceData(inv, xmlName);
  const files = { "/invoice.json": new TextEncoder().encode(JSON.stringify(data)), [data.xmlPath]: xmlBytes };
  await typstEngine();
  try {
    return { pdf: await typstPdf(TEMPLATE, files, "a-3b,ua-1"), standards: "PDF/A-3b, PDF/UA-1" };
  } catch (e) {
    console.info("E-invoice PDF without PDF/A and PDF/UA:", e.message);
    return { pdf: await typstPdf(TEMPLATE, files, ""), standards: "" };
  }
}

export function attachmentBytes(a) {
  const bin = atob(a.base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function isXmlFile(f) {
  return /\.xml$/i.test(f.name || "") || /(^|\/|\+)xml$/i.test(f.type || "");
}
