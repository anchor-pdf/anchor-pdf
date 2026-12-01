"""Example e-invoices for tests/einvoice.py, written to a temporary folder:

- invoice-be.xml: a Peppol BIS 3.0 (UBL) invoice between two Belgian companies, with 21% and 6% VAT,
  a document discount, a structured communication, Turkish and Romanian letters, and the supplier's own
  PDF inside (tests/fixtures/sample.pdf)
- creditnote-be.xml: a credit note that corrects that invoice
- invoice-long.xml: 60 lines, to see the table run over several pages with its header repeated
- reverse-charge.xml: an invoice to a Dutch company with reverse charge (VAT category AE)
- cii.xml: the start of a CII e-invoice (Factur-X / ZUGFeRD), which Anchor PDF does not read yet
- note.xml: XML that is no e-invoice at all
"""
import base64, os, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
NS = ('xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" '
      'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"')


def ogm(base10):
    r = int(base10) % 97
    d = base10 + f"{97 if r == 0 else r:02d}"
    return f"+++{d[:3]}/{d[3:7]}/{d[7:]}+++"


def tax(cat, pct):
    p = f"<cbc:Percent>{pct}</cbc:Percent>" if pct is not None else ""
    return f'<cbc:ID>{cat}</cbc:ID>{p}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>'


def party(endpoint, name, street, zip_, city, country, vat, legal, contact):
    vat_xml = f'<cac:PartyTaxScheme><cbc:CompanyID>{vat}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>' if vat else ""
    return (f'<cac:Party><cbc:EndpointID schemeID="0208">{endpoint}</cbc:EndpointID>'
            f'<cac:PartyName><cbc:Name>{name}</cbc:Name></cac:PartyName>'
            f'<cac:PostalAddress><cbc:StreetName>{street}</cbc:StreetName><cbc:CityName>{city}</cbc:CityName><cbc:PostalZone>{zip_}</cbc:PostalZone>'
            f'<cac:Country><cbc:IdentificationCode>{country}</cbc:IdentificationCode></cac:Country></cac:PostalAddress>{vat_xml}'
            f'<cac:PartyLegalEntity><cbc:RegistrationName>{legal}</cbc:RegistrationName></cac:PartyLegalEntity>{contact}</cac:Party>')


SUPPLIER = party("0123456749", "Atelier Lumière", "Bondgenotenlaan 1", "3000", "Leuven", "BE", "BE0123456749", "Atelier Lumière BV",
                 "<cac:Contact><cbc:Name>Ionuț Popescu</cbc:Name><cbc:Telephone>+32 2 555 01 23</cbc:Telephone>"
                 "<cbc:ElectronicMail>billing@atelier-lumiere.example</cbc:ElectronicMail></cac:Contact>")
CUSTOMER = party("0987654394", "Studio Meuse", "Place d'Armes 1", "5000", "Namur", "BE", "BE0987654394", "Studio Meuse SRL",
                 "<cac:Contact><cbc:Name>Elif Şahin</cbc:Name></cac:Contact>")


def line(tag, qtag, i, qty, unit, amount, name, price, cat, pct, desc="", code=""):
    d = f"<cbc:Description>{desc}</cbc:Description>" if desc else ""
    c = f"<cac:SellersItemIdentification><cbc:ID>{code}</cbc:ID></cac:SellersItemIdentification>" if code else ""
    return (f'<cac:{tag}><cbc:ID>{i}</cbc:ID><cbc:{qtag} unitCode="{unit}">{qty}</cbc:{qtag}>'
            f'<cbc:LineExtensionAmount currencyID="EUR">{amount:.2f}</cbc:LineExtensionAmount>'
            f'<cac:Item>{d}<cbc:Name>{name}</cbc:Name>{c}<cac:ClassifiedTaxCategory>{tax(cat, pct)}</cac:ClassifiedTaxCategory></cac:Item>'
            f'<cac:Price><cbc:PriceAmount currencyID="EUR">{price:.2f}</cbc:PriceAmount></cac:Price></cac:{tag}>')


def subtotal(base, amount, cat, pct, reason=""):
    r = f"<cbc:TaxExemptionReason>{reason}</cbc:TaxExemptionReason>" if reason else ""
    p = f"<cbc:Percent>{pct}</cbc:Percent>" if pct is not None else ""
    return (f'<cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">{base:.2f}</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">{amount:.2f}</cbc:TaxAmount>'
            f'<cac:TaxCategory><cbc:ID>{cat}</cbc:ID>{p}{r}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>')


def invoice(number, lines_xml, subtotals, tax_total, totals, extra_head="", extra_body="", customer=CUSTOMER):
    t = totals
    allow = f'<cbc:AllowanceTotalAmount currencyID="EUR">{t["allow"]:.2f}</cbc:AllowanceTotalAmount>' if t.get("allow") else ""
    return (f'<?xml version="1.0" encoding="UTF-8"?>\n<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" {NS}>'
            '<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>'
            '<cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>'
            f'<cbc:ID>{number}</cbc:ID><cbc:IssueDate>2026-12-01</cbc:IssueDate><cbc:DueDate>2027-01-15</cbc:DueDate>'
            f'<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>{extra_head}<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>'
            f'{extra_body}'
            f'<cac:AccountingSupplierParty>{SUPPLIER}</cac:AccountingSupplierParty><cac:AccountingCustomerParty>{customer}</cac:AccountingCustomerParty>'
            '<cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>'
            f'<cbc:PaymentID>{ogm("0909337554")}</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>BE68539007547034</cbc:ID>'
            '<cbc:Name>Atelier Lumière BV</cbc:Name><cac:FinancialInstitutionBranch><cbc:ID>GEBABEBB</cbc:ID></cac:FinancialInstitutionBranch>'
            '</cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentTerms><cbc:Note>Payment within 45 days.</cbc:Note></cac:PaymentTerms>'
            f'{t.get("allowance_xml", "")}'
            f'<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">{tax_total:.2f}</cbc:TaxAmount>{subtotals}</cac:TaxTotal>'
            f'<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">{t["lines"]:.2f}</cbc:LineExtensionAmount>'
            f'<cbc:TaxExclusiveAmount currencyID="EUR">{t["excl"]:.2f}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">{t["incl"]:.2f}</cbc:TaxInclusiveAmount>'
            f'{allow}<cbc:PayableAmount currencyID="EUR">{t["incl"]:.2f}</cbc:PayableAmount></cac:LegalMonetaryTotal>'
            f'{lines_xml}</Invoice>\n')


def make(out_dir=None):
    out = out_dir or tempfile.mkdtemp(prefix="einvoices-")
    pdf = base64.b64encode(open(os.path.join(HERE, "fixtures", "sample.pdf"), "rb").read()).decode()
    L = lambda *a, **k: line("InvoiceLine", "InvoicedQuantity", *a, **k)
    lines = (L(1, 12, "HUR", 1020, "Website redesign", 85, "S", 21, desc="Design and build of the new website", code="WEB-01")
             + L(2, 1, "ANN", 240, "Hosting 2027", 240, "S", 21) + L(3, 500, "C62", 200, "Printed brochure A5", 0.40, "S", 6))
    head = "<cbc:Note>Thank you for your business, Elif. Questions: Ionuț.</cbc:Note>"
    body = ('<cbc:BuyerReference>PO-7781</cbc:BuyerReference><cac:InvoicePeriod><cbc:StartDate>2026-11-01</cbc:StartDate><cbc:EndDate>2026-11-30</cbc:EndDate></cac:InvoicePeriod>'
            '<cac:OrderReference><cbc:ID>ORD-5531</cbc:ID></cac:OrderReference>'
            '<cac:AdditionalDocumentReference><cbc:ID>INV-2026-0042</cbc:ID><cbc:DocumentDescription>Invoice as PDF</cbc:DocumentDescription>'
            f'<cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="INV-2026-0042.pdf">{pdf}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>'
            '</cac:AdditionalDocumentReference>')
    allowance = ('<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Loyalty discount</cbc:AllowanceChargeReason>'
                 f'<cbc:Amount currencyID="EUR">50.00</cbc:Amount><cac:TaxCategory>{tax("S", 21)}</cac:TaxCategory></cac:AllowanceCharge>')
    files = {}
    files["invoice-be.xml"] = invoice("INV-2026-0042", lines, subtotal(1210, 254.10, "S", 21) + subtotal(200, 12, "S", 6), 266.10,
                                      {"lines": 1460, "excl": 1410, "incl": 1676.10, "allow": 50, "allowance_xml": allowance}, head, body)
    many = "".join(L(i, i % 7 + 1, "HUR", (i % 7 + 1) * 50, f"Work package {i}: analysis, design and review", 50, "S", 21) for i in range(1, 61))
    base = sum((i % 7 + 1) * 50 for i in range(1, 61))
    files["invoice-long.xml"] = invoice("INV-2026-0099", many, subtotal(base, round(base * 0.21, 2), "S", 21), round(base * 0.21, 2),
                                        {"lines": base, "excl": base, "incl": round(base * 1.21, 2)})
    dutch = party("NL123456789B01", "Grachtenhuis Media", "Herengracht 182", "1016 BR", "Amsterdam", "NL", "NL123456789B01", "Grachtenhuis Media B.V.", "")
    files["reverse-charge.xml"] = invoice("INV-2026-0100", L(1, 10, "HUR", 900, "Consulting", 90, "AE", 0),
                                          subtotal(900, 0, "AE", 0, "Reverse charge"), 0, {"lines": 900, "excl": 900, "incl": 900}, customer=dutch)
    C = lambda *a, **k: line("CreditNoteLine", "CreditedQuantity", *a, **k)
    files["creditnote-be.xml"] = (
        f'<?xml version="1.0" encoding="UTF-8"?>\n<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2" {NS}>'
        '<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>'
        '<cbc:ID>CN-2026-0007</cbc:ID><cbc:IssueDate>2026-12-05</cbc:IssueDate><cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>'
        '<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>'
        '<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>INV-2026-0042</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>'
        f'<cac:AccountingSupplierParty>{SUPPLIER}</cac:AccountingSupplierParty><cac:AccountingCustomerParty>{CUSTOMER}</cac:AccountingCustomerParty>'
        f'<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">17.85</cbc:TaxAmount>{subtotal(85, 17.85, "S", 21)}</cac:TaxTotal>'
        '<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">85.00</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">85.00</cbc:TaxExclusiveAmount>'
        '<cbc:TaxInclusiveAmount currencyID="EUR">102.85</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">102.85</cbc:PayableAmount></cac:LegalMonetaryTotal>'
        f'{C(1, 1, "HUR", 85, "One hour charged twice", 85, "S", 21)}</CreditNote>\n')
    files["cii.xml"] = ('<?xml version="1.0" encoding="UTF-8"?>\n<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100">'
                        '<rsm:ExchangedDocument/></rsm:CrossIndustryInvoice>\n')
    files["note.xml"] = '<?xml version="1.0"?>\n<note><to>Tove</to><body>No invoice here</body></note>\n'
    for name, text in files.items():
        with open(os.path.join(out, name), "w", encoding="utf-8") as f:
            f.write(text)
    return out


if __name__ == "__main__":
    print(make(*os.sys.argv[1:2]))
