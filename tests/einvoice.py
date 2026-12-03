"""E-invoice test: python3 tests/einvoice.py [base-url] [out-dir]
Opens the example e-invoices from make_einvoices.py and checks the PDF Anchor PDF makes of them:
what it says (numbers, dates, money, VAT, the structured communication, Turkish and Romanian letters),
that it is tagged PDF/UA-1 and PDF/A-3b with the original XML inside, byte for byte, that the supplier's
own PDF inside the e-invoice opens in a tab, the credit note, reverse charge, a 60-line invoice over several
pages, plain messages for files it cannot read, Dutch, and that it still works offline once used."""
import io, os, sys, time
import pikepdf
from pypdf import PdfReader
from playwright.sync_api import sync_playwright
from make_einvoices import make
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-shots"
os.makedirs(OUT, exist_ok=True)
D = make()
errors, failures = [], []
HARMLESS = ("Failed to load resource: net::ERR_INTERNET_DISCONNECTED",)


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)


def wait_until(fn, timeout=90, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn(): return True
        time.sleep(0.2)
    raise TimeoutError("timeout waiting for " + msg)


def tabs(page): return page.evaluate("document.querySelectorAll('#docName .doctab').length")
def rendered(page): return page.evaluate("document.querySelectorAll('.page > canvas[data-rendered]').length")
def toasts(page): return page.evaluate("[...document.querySelectorAll('#toasts > *')].map(t => t.textContent).join(' | ')")


def open_xml(page, name, before=None):
    before = tabs(page) if before is None else before
    page.set_input_files("#filePicker", [os.path.join(D, name)])
    wait_until(lambda: tabs(page) == before + 1 and rendered(page) > 0, msg=f"{name} as a PDF")
    time.sleep(0.5)


def download(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    out = os.path.join(OUT, name)
    dl.value.save_as(out)
    return out


def text_of(path):
    return "\n".join(p.extract_text() or "" for p in PdfReader(path).pages)


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.on("console", lambda m: m.type in ("error", "warning") and not any(h in m.text for h in HARMLESS) and errors.append(f"{m.type}: {m.text}"))
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE); page.wait_for_selector(".task")

    # ---- the way in: a task on the start screen and a search result
    check(page.evaluate("[...document.querySelectorAll('.task strong')].some(s => s.textContent === 'E-invoice to PDF')"), "the start screen offers E-invoice to PDF")
    page.keyboard.press("Control+k"); page.wait_for_selector(".cmd-input"); page.fill(".cmd-input", "peppol"); time.sleep(0.3)
    first = page.evaluate("document.querySelector('.cmd-list [role=option], .cmd-item')?.textContent || ''")
    check("E-invoice to PDF" in first, f"search for 'peppol' finds it ({first[:40]})")
    page.keyboard.press("Escape")

    # ---- the Belgian invoice
    t0 = time.time()
    open_xml(page, "invoice-be.xml", before=0)
    check(True, f"invoice-be.xml became a PDF in {time.time() - t0:.1f} s (first time: the engine loads)")
    name = page.evaluate("document.querySelector('#docName .doctab.active .dt-name').textContent")
    check(name == "Invoice INV-2026-0042 Atelier Lumière", f"the tab is named after the invoice ({name})")
    bar = page.inner_text("#noticebar") if page.is_visible("#noticebar") else ""
    check("Made from the e-invoice invoice-be.xml" in bar and "Open INV-2026-0042.pdf" in bar, f"the notice says where it came from and offers the supplier's PDF ({bar[:90]})")
    page.screenshot(path=os.path.join(OUT, "einvoice-be.png"))
    out = download(page, "einvoice-be.pdf")
    txt = text_of(out)
    for want in ("Invoice", "INV-2026-0042", "1 December 2026", "15 January 2027", "€1,676.10", "€254.10", "€12.00", "-€50.00", "Loyalty discount",
                 "+++090/9337/55493+++", "BE 0123.456.749", "BE 0987.654.394", "BE68 5390 0754 7034", "GEBABEBB", "12 h", "1 year", "500",
                 "Elif", "Ionuț", "ORD-5531", "PO-7781", "Amount to pay", "Structured communication", "Thank you for your business"):
        if want not in txt: check(False, f"the PDF shows {want!r}")
    check(all(w in txt for w in ("€1,676.10", "+++090/9337/55493+++", "Elif", "Ionuț", "1 year")), "the PDF shows the amounts, dates, VAT, references and names (24 values)")
    pdf = pikepdf.open(out)
    xmp = pdf.open_metadata()
    att = {k: v.get_file().read_bytes() for k, v in pdf.attachments.items()}
    original = open(os.path.join(D, "invoice-be.xml"), "rb").read()
    check(att.get("invoice-be.xml") == original, f"the original XML is inside, byte for byte ({list(att)})")
    check(xmp.get("pdfaid:part") == "3" and xmp.get("pdfaid:conformance") == "B" and xmp.get("pdfuaid:part") == "1",
          f"it declares PDF/A-3b and PDF/UA-1 ({xmp.get('pdfaid:part')}{xmp.get('pdfaid:conformance')}, UA {xmp.get('pdfuaid:part')})")
    check("/StructTreeRoot" in pdf.Root and str(pdf.Root.get("/Lang")) == "en" and bool(pdf.Root.MarkInfo.Marked), "it is tagged, with its language, for screen readers")
    check("Invoice INV-2026-0042" in str(xmp.get("dc:title")), f"its title is the invoice ({xmp.get('dc:title')})")

    # ---- the supplier's own PDF, inside the e-invoice
    page.click("#noticebar button:has-text('Open INV-2026-0042.pdf')")
    wait_until(lambda: tabs(page) == 2 and page.evaluate("document.querySelector('#docName .doctab.active .dt-name').textContent") == "INV-2026-0042", msg="attached PDF")
    wait_until(lambda: page.evaluate("document.querySelectorAll('#pages .page').length") == 3, msg="its 3 pages")
    check(True, "the supplier's PDF opens in its own tab (3 pages)")

    # ---- credit note, reverse charge, a long invoice
    open_xml(page, "creditnote-be.xml")
    t = text_of(download(page, "einvoice-cn.pdf"))
    check(all(w in t for w in ("Credit note", "CN-2026-0007", "Corrects invoice", "INV-2026-0042", "Amount to be refunded", "€102.85")), "a credit note says what it corrects and what is refunded")
    open_xml(page, "reverse-charge.xml")
    t = text_of(download(page, "einvoice-rc.pdf"))
    check("Reverse charge" in t and "Grachtenhuis Media" in t and "NL" in t, "reverse charge to a Dutch company is named as such")
    open_xml(page, "invoice-long.xml")
    p = download(page, "einvoice-long.pdf")
    r = PdfReader(p)
    check(len(r.pages) >= 2 and "Description" in (r.pages[1].extract_text() or "") and "Work package 60" in text_of(p),
          f"60 lines run over {len(r.pages)} pages, with the table header repeated")

    # ---- files it cannot read: a plain message, no empty tab
    n = tabs(page)
    page.set_input_files("#filePicker", [os.path.join(D, "cii.xml")]); time.sleep(1.5)
    check("CII e-invoice" in toasts(page) and tabs(page) == n, "a CII e-invoice gets a plain message")
    page.set_input_files("#filePicker", [os.path.join(D, "note.xml")]); time.sleep(1.5)
    check("not an e-invoice" in toasts(page) and tabs(page) == n, "XML that is no e-invoice gets a plain message")

    # ---- offline, once used: the engine and font come from the cache
    page.reload(); page.wait_for_selector(".task")
    wait_until(lambda: page.evaluate("Boolean(navigator.serviceWorker.controller)"), msg="service worker")
    ctx.set_offline(True)
    page.reload(); page.wait_for_selector(".task")
    open_xml(page, "creditnote-be.xml", before=0)
    check(True, "offline, an e-invoice still becomes a PDF")
    ctx.set_offline(False)

    # ---- Dutch
    nl = ctx.new_page()
    nl.on("pageerror", lambda e: errors.append(f"nl pageerror: {e}"))
    nl.add_init_script("localStorage.setItem('anchor-pdf:lang', 'nl')")
    nl.goto(BASE); nl.wait_for_selector(".task")
    open_xml(nl, "invoice-be.xml", before=0)
    t = text_of(download(nl, "einvoice-nl.pdf"))
    check(all(w in t for w in ("Factuur", "Te betalen", "1.676,10", "Gestructureerde mededeling", "1 jaar", "Btw-nummer", "1 december 2026")),
          "in Dutch: Factuur, Te betalen, € 1.676,10, 1 jaar, 1 december 2026")
    nl_pdf = pikepdf.open(os.path.join(OUT, "einvoice-nl.pdf"))  # kept in a variable: objects of a closed PDF read as None
    nl_lang = str(nl_pdf.Root.get("/Lang"))
    check(nl_lang == "nl", f"the Dutch PDF is tagged as Dutch ({nl_lang})")
    browser.close()

print("\n".join(errors) or "no console errors or warnings")
print("\nall passed" if not failures and not errors else f"\n{len(failures)} FAILED")
sys.exit(1 if failures or errors else 0)
