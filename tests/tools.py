"""Browser tests for the document tools: python3 tests/tools.py [base-url] [out-dir]
Forms, password, compress, convert, split, OCR, images to PDF, phone layout and dark mode."""
import sys, os, time, zipfile, io
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
from pypdf import PdfReader
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-tools"
FIX = os.path.join(os.path.dirname(__file__), "fixtures")
os.makedirs(OUT, exist_ok=True)
errors, failures = [], []
# Known, harmless browser notices: Firefox flags how the MuPDF engine was compiled and checks font files strictly.
HARMLESS = ("WebAssembly exception handling", "downloadable font:")
harmless = lambda text: any(h in text for h in HARMLESS)

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

def wait_until(fn, timeout=60, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if fn(): return True
        except Exception:
            pass
        time.sleep(0.25)
    raise TimeoutError("timeout waiting for " + msg)

def fresh(ctx, files):
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") and not harmless(m.text) else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE)
    page.wait_for_selector(".task")
    if files:
        page.set_input_files("#filePicker", [os.path.join(FIX, f) for f in files])
        wait_until(lambda: page.evaluate("document.querySelectorAll('.page').length") > 0 and page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render")
    return page

def download(page, click, name):
    with page.expect_download(timeout=120000) as dl:
        click()
    path = os.path.join(OUT, name)
    dl.value.save_as(path)
    return path

def rail(page, tool):
    page.click(f'#rail button[data-tool="{tool}"]')

def pt(page, i, x, y):
    """Screen position of point (x, y) in points on page i."""
    r = page.evaluate(f"(() => {{ const l = document.querySelectorAll('.page')[{i}].querySelector('.pg-layer'); const b = l.getBoundingClientRect(); return [b.left, b.top, b.width / parseFloat(l.style.width)]; }})()")
    return r[0] + x * r[2], r[1] + y * r[2]

with sync_playwright() as p:
    browser = p.firefox.launch() if os.environ.get("BROWSER") == "firefox" else p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1366, "height": 860}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon

    # ---------- forms
    page = fresh(ctx, ["form.pdf"])
    wait_until(lambda: page.evaluate("document.querySelectorAll('.field').length") >= 6, msg="form fields")
    page.fill("input.field[aria-label='fullname']", "Elif Şahin")
    page.click("input.field-check[aria-label='agree']")
    page.select_option("select.field", "Nederlands")
    radios = page.query_selector_all("input.field-check.radio")
    radios[1].click()
    page.fill("textarea.field", "First line\nSecond line")
    page.click("input.field[aria-label='city']")  # blur the textarea so the change is sent
    time.sleep(1)
    page.screenshot(path=os.path.join(OUT, "form.png"))
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    path = download(page, lambda: page.click("dialog[open] footer button.primary"), "form-filled.pdf")
    f = PdfReader(path).get_fields()
    vals = {k: v.get("/V") for k, v in f.items()}
    print("  fields:", vals)
    check(vals.get("fullname") == "Elif Şahin", "text field saved with Ş")
    check(str(vals.get("agree")) not in ("None", "/Off"), "checkbox ticked")
    check(vals.get("lang") == "Nederlands", "choice saved")
    check(str(vals.get("gender")) == "/m", "radio button saved")
    check("Second line" in str(vals.get("comments")), "multi-line text saved")
    page.close()

    # ---------- password: set, download, reopen
    page = fresh(ctx, ["sample.pdf"])
    rail(page, "protect")
    page.wait_for_selector("#sidepanel input[type=password]")
    check(page.evaluate("!document.querySelector('dialog[open]')") and page.is_visible("#viewer"), "password settings open beside the page, not over it")
    pw = page.query_selector_all("#sidepanel input[type=password]")
    pw[0].fill("Anchor-2026!"); pw[1].fill("Anchor-2026!")
    page.click("#sidepanel footer button.primary")
    time.sleep(0.3)
    check(page.evaluate("Boolean(document.querySelector('#docName .doctab.active .dt-lock'))"), "the tab shows a lock for a password-protected download")
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    path = download(page, lambda: page.click("dialog[open] footer button.primary"), "protected.pdf")
    r = PdfReader(path)
    check(r.is_encrypted, "downloaded file is encrypted")
    check(r.decrypt("Anchor-2026!") > 0 and len(r.pages) == 3, "password opens it")
    page.close()
    page = fresh(ctx, [])
    page.set_input_files("#filePicker", [path])
    page.wait_for_selector("dialog[open] #pw")
    page.fill("dialog[open] #pw", "wrong")
    page.keyboard.press("Enter")
    page.wait_for_selector("dialog[open] .warn-box", timeout=15000)
    page.fill("dialog[open] #pw", "Anchor-2026!")
    page.keyboard.press("Enter")
    wait_until(lambda: page.evaluate("document.querySelectorAll('.page').length") == 3, msg="protected file opened")
    check(True, "protected file opens in the app after a wrong try")
    # remove the password and save
    rail(page, "protect")
    page.wait_for_selector("#sidepanel footer button.danger")
    page.click("#sidepanel footer button.danger")
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    path = download(page, lambda: page.click("dialog[open] footer button.primary"), "unlocked.pdf")
    check(not PdfReader(path).is_encrypted, "password removed from the saved copy")
    page.close()

    # ---------- compress
    page = fresh(ctx, ["sample.pdf"])
    rail(page, "compress")
    page.wait_for_selector("#sidepanel .option")
    page.click("#sidepanel footer button.secondary")
    page.wait_for_selector("#sidepanel .result", timeout=60000)
    page.screenshot(path=os.path.join(OUT, "compress.png"))
    path = download(page, lambda: page.click("#sidepanel footer button.primary"), "compressed.pdf")
    size = os.path.getsize(path)
    check(size < 300_000, f"compressed from 818 KB to {size // 1024} KB")
    page.close()

    # ---------- convert: Word, PNG, text
    page = fresh(ctx, ["sample.pdf"])
    for kind, ext in [("docx", "docx"), ("png", "zip"), ("txt", "txt")]:
        rail(page, "convert")
        page.wait_for_selector("#sidepanel .option")
        page.check(f"#sidepanel input[value='{kind}']")
        path = download(page, lambda: page.click("#sidepanel footer button.primary"), f"converted.{ext}")
        if ext == "docx":
            z = zipfile.ZipFile(path); check("word/document.xml" in z.namelist() and "Şahin" in z.read("word/document.xml").decode(), "Word file with the text")
        elif ext == "zip":
            z = zipfile.ZipFile(path); names = z.namelist(); check(len(names) == 3 and names[0].endswith(".png"), f"3 PNG pages in a zip: {names}")
        else:
            t = open(path, encoding="utf-8").read(); check("Şcoală" in t or "Școală" in t, "text export keeps Romanian letters")
        time.sleep(0.5)
    page.close()

    # ---------- split every page
    page = fresh(ctx, ["sample.pdf"])
    rail(page, "pages")
    page.wait_for_selector(".org-bar")
    page.click(".org-bar button:has-text('Split')")
    page.wait_for_selector("#sidepanel .option")
    path = download(page, lambda: page.click("#sidepanel footer button.primary"), "split.zip")
    z = zipfile.ZipFile(path)
    check(len(z.namelist()) == 3, f"split gives 3 files: {z.namelist()}")
    page.close()

    # ---------- images to PDF
    page = fresh(ctx, ["photo.jpg", "photo_small.png"])
    check(page.evaluate("document.querySelectorAll('.page').length") == 2, "two images became two pages")
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    path = download(page, lambda: page.click("dialog[open] footer button.primary"), "images.pdf")
    d = pdfium.PdfDocument(path)
    w, h = d[0].get_size()
    check(len(d) == 2 and round(w) == 842 and round(h) == 595, f"A4 landscape pages ({w:.0f}x{h:.0f})")
    page.close()

    # ---------- OCR
    page = fresh(ctx, ["scan.pdf"])
    rail(page, "ocr")
    page.wait_for_selector("#sidepanel .langs", timeout=30000)
    t0 = time.time()
    page.click("#sidepanel footer button.primary")
    wait_until(lambda: page.evaluate("document.querySelector('#busy').hidden"), timeout=180, msg="OCR done")
    print(f"  OCR took {time.time() - t0:.1f} s")
    page.keyboard.press("Control+f")
    page.fill("#findInput", "lighthouse")
    time.sleep(1.5)
    check(page.inner_text("#findCount").startswith("1 of"), "after OCR the scan is searchable: " + page.inner_text("#findCount"))
    page.click("#findClose")
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    path = download(page, lambda: page.click("dialog[open] footer button.primary"), "scan-ocr.pdf")
    t = pdfium.PdfDocument(path)[0].get_textpage().get_text_range()
    print("  OCR text:", t.replace("\r\n", " | ")[:300])
    check("lighthouse" in t and "robot" in t, "downloaded scan has the recognised text")
    page.close()

    # ---------- a photo of light-blue paper: scan notice, OCR from the notice, Edit text in the paper's colour
    page = fresh(ctx, ["photo.pdf"])
    wait_until(lambda: page.is_visible("#noticebar"), timeout=20, msg="scan notice")
    check("scan or photo" in page.inner_text("#noticebar"), "a photo of paper shows the scanned-PDF notice")
    rail(page, "edittext")
    wait_until(lambda: "Read the text" in page.inner_text("#toasts"), timeout=10, msg="OCR offer")
    check(True, "Edit text on a picture page offers to read the text first")
    page.click("#noticebar button.primary")
    page.wait_for_selector("#sidepanel .langs", timeout=30000)
    for code in ("eng", "nld"):
        if not page.is_checked(f"#sidepanel .langs input[value='{code}']"): page.check(f"#sidepanel .langs input[value='{code}']")
    page.click("#sidepanel footer button.primary")
    wait_until(lambda: page.evaluate("document.querySelector('#busy').hidden"), timeout=180, msg="photo OCR done")
    wait_until(lambda: page.is_hidden("#noticebar"), timeout=10, msg="notice hides after OCR")
    check(True, "the notice goes away once the text is read")
    rail(page, "select"); rail(page, "edittext"); time.sleep(0.5)
    page.mouse.move(*pt(page, 0, 160, 203)); time.sleep(0.4)
    page.mouse.click(*pt(page, 0, 160, 203))
    page.wait_for_selector(".pg-objs textarea, .pg-layer textarea", timeout=10000)
    page.keyboard.press("Control+A")
    page.keyboard.type("Graag onderzoek van Elif Sahin.")
    page.keyboard.press("Escape")
    time.sleep(0.4)
    fill = page.evaluate("getComputedStyle(document.querySelector('.obj-cover')).backgroundColor")
    rgbv = [int(x) for x in fill[fill.index("(") + 1:fill.index(")")].split(",")[:3]]
    check(rgbv[2] > rgbv[0] + 30, f"the edited line is covered in the paper's light blue, not white ({fill})")
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    path = download(page, lambda: page.click("dialog[open] footer button.primary"), "photo-edited.pdf")
    pdoc = pdfium.PdfDocument(path)
    t = pdoc[0].get_textpage().get_text_range()
    check("Elif Sahin" in t and "Jan Peeters" not in t, "the downloaded photo page has the new line instead of the old one")
    bmp = pdoc[0].render(scale=150 / 72).to_pil().convert("RGB")
    # right part of the old line (the new text is shorter): only paper there now, no dark ink
    box = bmp.crop((int(325 * 150 / 72), int(196 * 150 / 72), int(400 * 150 / 72), int(207 * 150 / 72)))
    dark = sum(1 for p in box.getdata() if sum(p) < 300)
    avg = [sum(c) / (box.width * box.height) for c in zip(*box.getdata())]
    check(dark == 0 and avg[2] > avg[0] + 30, f"old words are painted over in the paper colour (dark pixels {dark}, colour {[round(a) for a in avg]})")
    page.close()

    # ---------- PDF to Excel and PowerPoint
    page = fresh(ctx, ["statement.pdf"])
    rail(page, "convert")
    page.wait_for_selector("#sidepanel input[value='xlsx']")
    page.check("#sidepanel input[value='xlsx']")
    path = download(page, lambda: page.click("#sidepanel footer button.primary"), "statement.xlsx")
    import openpyxl, datetime
    ws = openpyxl.load_workbook(path).active
    found = {(r, c): ws.cell(r, c).value for r in range(1, ws.max_row + 1) for c in range(1, ws.max_column + 1)}
    dates = [v for v in found.values() if isinstance(v, datetime.datetime)]
    nums = [v for v in found.values() if isinstance(v, (int, float))]
    check(ws.max_column == 5 and len(dates) == 8, f"Excel: 5 columns and 8 real dates ({ws.max_column} columns, {len(dates)} dates)")
    check(3250 in nums and 86.45 in nums and 3103.85 in nums, "Excel: amounts like 3.250,00 and 86,45 are numbers")
    rail(page, "convert")
    page.wait_for_selector("#sidepanel input[value='pptx']")
    page.check("#sidepanel input[value='pptx']")
    path = download(page, lambda: page.click("#sidepanel footer button.primary"), "statement.pptx")
    from pptx import Presentation
    prs = Presentation(path)
    texts = [sh.text_frame.text for sh in prs.slides[0].shapes if sh.has_text_frame]
    check(len(prs.slides) == 2 and "Salary November" in texts, f"PowerPoint: 2 slides with editable text ({len(prs.slides)} slides, {len(texts)} text boxes)")
    page.close()

    # ---------- compare two versions
    page = fresh(ctx, ["compare-old.pdf"])
    with page.expect_file_chooser() as fc:
        page.click("#btnOpen")
    fc.value.set_files(os.path.join(FIX, "compare-new.pdf"))
    wait_until(lambda: page.evaluate("document.querySelectorAll('#docName .doctab').length") == 2, msg="second tab")
    rail(page, "compare")
    page.wait_for_selector("#cmpOlder")
    check(page.evaluate("document.querySelector('#cmpOlder').selectedOptions[0].textContent") == "compare-old.pdf", "Compare proposes the other tab as the older version")
    page.click("#sidepanel footer button.primary")
    wait_until(lambda: page.is_visible("#comparer .cmp-head"), timeout=30, msg="comparison")
    summary = page.inner_text("#comparer .cmp-sum")
    check(summary.startswith("6 differences"), "Compare finds the 6 differences: " + summary)
    check(page.evaluate("document.querySelectorAll('#sidepanel .cmp-item').length") == 6, "the list shows every difference")
    added = page.inner_text("#sidepanel .cmp-item.added")
    check("The rent is indexed every year in January." in added, "an added sentence is shown whole")
    page.click("#comparer .cmp-nav button[aria-label='Next difference']")
    check(page.inner_text("#comparer .cmp-count") == "2 of 6", "Next goes to the second difference")
    wait_until(lambda: page.evaluate("document.querySelectorAll('#comparer .cmp-page canvas[width]').length") > 0, msg="compare pages drawn")
    page.screenshot(path=os.path.join(OUT, "compare.png"))
    page.keyboard.press("Escape")
    wait_until(lambda: page.is_hidden("#comparer") and page.evaluate("document.querySelector('#app').dataset.view") == "edit", msg="compare closed")
    check(True, "Esc closes the comparison and shows the document again")
    page.close()

    # ---------- Safe to send: hidden data, personal details, a clean copy
    page = fresh(ctx, ["leaky.pdf"])
    check(all(page.query_selector(f'#rail button[data-tool="{t}"]') for t in ("hiddentext", "hiddeninfo", "personal")), "the privacy checks have their own tools: Hidden text, Hidden info, Personal data")
    rail(page, "personal")
    page.wait_for_selector(".safe h3", timeout=60000)
    check(page.inner_text("#sidepanel h2") == "Personal data" and page.inner_text(".safe h3").startswith("PERSONAL") or page.inner_text(".safe h3").lower().startswith("personal"), "Personal data opens with the personal details first")
    rail(page, "hiddentext")
    page.wait_for_selector("#sidepanel h2:has-text('Text hidden under boxes')", timeout=20000)
    page.wait_for_selector(".safe h3", timeout=60000)
    panel = page.inner_text("#sidepanel")
    check("Hidden under boxes" in panel and "4250 EUR per month" in panel and "Old price 900 EUR" in panel, "Safe to send finds text hidden under boxes")
    check("Jan Peeters" in panel and "GPS location" in panel and "notes.txt" in panel and "1 script" in panel and "earlier version" in panel, "it finds the author, a photo's GPS, the attachment, the script and an earlier version")
    check("Bank account numbers (IBAN) (1)" in panel and "National ID numbers (1)" in panel and "Phone numbers (1)" in panel, "it lists personal details on the pages")
    page.click("#sidepanel details.safe-more summary")
    more = page.inner_text("#sidepanel details.safe-more")
    check("Page 1" in more and "Apple iPhone 15" in more and "GPS position: 48.85833, 2.29444" in more, f"Show the details lists each photo's page, camera and GPS position ({more[:120]!r})")
    page.click("#sidepanel button:has-text('Black out the ticked ones')")
    wait_until(lambda: page.inner_text("#sidepanel").count("blacked out") >= 2, timeout=20, msg="blacked out")
    check(True, "ticked personal details are blacked out (IBAN and national number start ticked)")
    path = download(page, lambda: page.click("#sidepanel button:has-text('Save a clean copy')"), "leaky-clean-ui.pdf")
    wait_until(lambda: "nothing hidden left" in page.inner_text("#sidepanel"), timeout=60, msg="clean copy check")
    check(True, "the panel checks the clean copy again: nothing hidden left")
    r = PdfReader(path)
    t = "".join(pg.extract_text() or "" for pg in r.pages)
    check("0961" not in t and "85.07.30" not in t and "4250" not in t and "Old price" not in t and "New price 950 EUR" in t, "the clean copy lost the hidden and blacked-out words, and kept the visible text")
    meta = r.metadata or {}
    check("/Author" not in meta and "/OpenAction" not in r.trailer["/Root"] and not r.attachments, "no author, no script and no attachment in the clean copy")
    page.close()

    # ---------- phone layout and dark mode
    mob = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, bypass_csp=True)
    mob.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = mob.new_page()
    page.goto(BASE); page.wait_for_selector(".task")
    page.screenshot(path=os.path.join(OUT, "phone-welcome.png"))
    page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="phone render")
    time.sleep(1)
    page.screenshot(path=os.path.join(OUT, "phone-edit.png"))
    sw = page.evaluate("document.documentElement.scrollWidth")
    check(sw <= 392, f"no sideways scrolling on a phone (width {sw})")
    mob.close()
    dark = browser.new_context(viewport={"width": 1280, "height": 800}, color_scheme="dark", bypass_csp=True)
    dark.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = dark.new_page()
    page.goto(BASE); page.wait_for_selector(".task")
    page.screenshot(path=os.path.join(OUT, "dark-welcome.png"))
    page.set_input_files("#filePicker", [os.path.join(FIX, "form.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="dark render")
    time.sleep(1)
    page.screenshot(path=os.path.join(OUT, "dark-edit.png"))
    dark.close()

    print("\n".join(errors) or "no console errors or warnings")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
