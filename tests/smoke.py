"""Browser end-to-end test: python3 tests/smoke.py [base-url] [out-dir]
Opens Anchor PDF in Chrome, uses the main tools like a person would, downloads the result
and checks the downloaded PDF with pypdfium2 (a different PDF engine than the app's)."""
import sys, os, time, json
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-shots"
FIX = os.path.join(os.path.dirname(__file__), "fixtures")
os.makedirs(OUT, exist_ok=True)
errors, failures = [], []
# Known, harmless browser notices: Firefox flags how the MuPDF engine was compiled and checks font files strictly.
HARMLESS = ("WebAssembly exception handling", "downloadable font:")
harmless = lambda text: any(h in text for h in HARMLESS)

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

def shot(page, name):
    page.screenshot(path=os.path.join(OUT, name + ".png"))

def rendered(page, n):
    return page.evaluate(f"(() => {{ const c = [...document.querySelectorAll('.page > canvas')].slice(0, {n}); return c.length >= {n} && c.every(x => x.dataset.rendered); }})()")

def wait_until(fn, timeout=30, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn(): return True
        time.sleep(0.2)
    raise TimeoutError("timeout waiting for " + msg)

def pt(page, i, x, y):
    """Screen position of point (x, y) in points on page i; scrolls it into view first."""
    js = f"(() => {{ const l = document.querySelectorAll('.page')[{i}].querySelector('.pg-layer'); const b = l.getBoundingClientRect(); return [b.left, b.top, b.width / parseFloat(l.style.width)]; }})()"
    r = page.evaluate(js)
    sy = r[1] + y * r[2]
    v = page.evaluate("(() => { const b = document.querySelector('#viewer').getBoundingClientRect(); return [b.top, b.bottom]; })()")
    if sy < v[0] + 40 or sy > v[1] - 40:
        page.evaluate(f"document.querySelector('#viewer').scrollTop += {sy - (v[0] + v[1]) / 2}")
        time.sleep(0.3)
        r = page.evaluate(js)
    return r[0] + x * r[2], r[1] + y * r[2]

def drag(page, a, b, steps=12):
    page.mouse.move(*a); page.mouse.down()
    for k in range(1, steps + 1):
        page.mouse.move(a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps)
        time.sleep(0.02)
    page.mouse.up()

def tool(page, name):
    page.click(f'#rail button[data-tool="{name}"]')

def scroll_to(page, i):
    page.evaluate(f"document.querySelectorAll('.page')[{i}].scrollIntoView({{block: 'start'}})")
    time.sleep(0.4)

with sync_playwright() as p:
    browser = p.firefox.launch() if os.environ.get("BROWSER") == "firefox" else p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") and not harmless(m.text) else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE)
    page.wait_for_selector(".task")
    shot(page, "01-welcome")

    # ---- example file from the start page
    page.click("#btnExample")
    wait_until(lambda: rendered(page, 1), msg="example file rendered")
    check(page.evaluate("document.querySelectorAll('.page').length") == 2, "example file opens with 2 pages")
    wait_until(lambda: page.evaluate("document.querySelectorAll('.page .field').length") >= 4, msg="example form fields")
    check(page.evaluate("document.querySelectorAll('.page .field').length") >= 4, "example form fields are fillable")
    page.reload()
    page.wait_for_selector(".task")

    # ---- open
    page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: rendered(page, 1), msg="first page")
    check(page.evaluate("document.querySelectorAll('.page').length") == 3, "opened sample.pdf with 3 pages")
    check("sample" in page.inner_text("#docName") and page.get_attribute("#docName .doctab.active", "title").startswith("sample.pdf"), "file name shown (the tab leaves out .pdf, its tooltip has the full name)")

    # ---- add text with Turkish and Romanian letters
    tool(page, "text")
    page.mouse.click(*pt(page, 0, 320, 560))
    time.sleep(0.3)
    page.keyboard.type("Hello Elif Şahin, Școală Țară")
    page.keyboard.press("Escape")
    time.sleep(0.3)
    check(page.evaluate("document.querySelectorAll('.obj-text').length") == 1, "text box created")

    # ---- draw
    tool(page, "draw")
    drag(page, pt(page, 0, 360, 620), pt(page, 0, 480, 660))
    # ---- shape
    tool(page, "shapes")
    drag(page, pt(page, 0, 340, 690), pt(page, 0, 520, 740))
    # ---- highlight across "The quick brown fox" (baseline at y 166)
    tool(page, "highlight")
    drag(page, pt(page, 0, 74, 162), pt(page, 0, 245, 162))
    time.sleep(0.4)
    check(page.evaluate("document.querySelectorAll('.obj-hl').length") >= 1, "highlight created from text selection")
    # ---- select the IBAN line and redact it via the popover
    tool(page, "select")
    drag(page, pt(page, 0, 74, 126), pt(page, 0, 380, 126))
    time.sleep(0.6)
    page.click(".popover button.danger")
    time.sleep(0.3)
    check(page.evaluate("document.querySelectorAll('.obj-redact').length") >= 1, "text marked for redaction")
    look = page.evaluate("(() => { const s = getComputedStyle(document.querySelector('.obj-redact')); return s.backgroundColor + ' ' + s.opacity; })()")
    check(look == "rgb(0, 0, 0) 1", f"redaction shows solid black on screen ({look})")
    tool(page, "redact")
    drag(page, pt(page, 0, 300, 300), pt(page, 0, 420, 330))
    time.sleep(0.3)
    look = page.evaluate("(() => { const els = document.querySelectorAll('.obj-redact'); const s = getComputedStyle(els[els.length - 1]); return s.backgroundColor + ' ' + s.opacity; })()")
    check(look == "rgb(0, 0, 0) 1", f"a newly drawn redaction box is solid black ({look})")
    tool(page, "select")
    page.mouse.click(*pt(page, 0, 360, 315)); time.sleep(0.3)
    check(page.evaluate("document.querySelectorAll('.obj-redact.sel').length") == 1, "a selected redaction turns see-through to check what is under it")
    page.keyboard.press("Delete"); time.sleep(0.2)
    page.keyboard.press("Escape")
    shot(page, "02-edits")

    # ---- edit an existing line (line 6, baseline at 842-604=238)
    tool(page, "edittext")
    page.mouse.move(*pt(page, 0, 120, 270)); time.sleep(0.3)
    page.mouse.click(*pt(page, 0, 120, 270))
    time.sleep(0.6)
    page.keyboard.press("Control+A")
    page.keyboard.type("Line 6 was changed in the browser")
    page.keyboard.press("Escape")
    time.sleep(0.3)
    check(page.evaluate("document.querySelectorAll('.obj-cover').length") == 1, "edit-text created a cover")

    # ---- signature (typed)
    tool(page, "sign")
    page.wait_for_selector("#sidepanel .tabs")
    page.click("#sidepanel .tabs button:nth-child(2)")
    page.fill("#sidepanel input[placeholder='Your name']", "Jan Peeters")
    time.sleep(0.6)
    page.click("#sidepanel footer button.primary")
    time.sleep(0.4)
    page.mouse.move(*pt(page, 0, 420, 795)); time.sleep(0.2)
    page.mouse.click(*pt(page, 0, 430, 800))
    time.sleep(0.5)
    check(page.evaluate("document.querySelectorAll('.obj-image').length") == 1, "signature placed")

    # ---- page numbers
    page.click('#rail button[data-tool="numbers"]')
    page.wait_for_selector("#sidepanel select")
    page.select_option("#sidepanel select", "Page {n} of {total}")
    page.click("#sidepanel footer button.primary")
    # ---- watermark
    page.click('#rail button[data-tool="watermark"]')
    page.wait_for_selector("#sidepanel textarea")
    page.fill("#sidepanel textarea", "DRAFT")
    page.click("#sidepanel footer button.primary")
    time.sleep(0.4)
    check(page.evaluate("document.querySelectorAll('.preview-pn').length") >= 1 and page.evaluate("document.querySelectorAll('.preview-wm').length") >= 1, "page number and watermark previews visible")
    scroll_to(page, 0)
    shot(page, "03-preview")

    # ---- find
    page.keyboard.press("Control+f")
    page.fill("#findInput", "Lorem ipsum")
    time.sleep(1.5)
    check(" of " in page.inner_text("#findCount"), "search finds matches: " + page.inner_text("#findCount"))
    page.click("#findClose")

    # ---- organize: rotate page 3, delete page 2, add second.pdf
    page.click('#rail button[data-tool="pages"]')
    page.wait_for_selector(".card")
    time.sleep(0.8)
    page.hover(".card:nth-child(3)"); page.click('.card:nth-child(3) button[title="Rotate right"]')
    time.sleep(0.8)
    page.hover(".card:nth-child(2)"); page.click('.card:nth-child(2) button[title="Delete page"]')
    time.sleep(0.5)
    page.set_input_files("#filePicker", [os.path.join(FIX, "second.pdf")])
    wait_until(lambda: page.evaluate("document.querySelectorAll('.card').length") == 4, msg="4 cards")
    time.sleep(1)
    c = page.query_selector_all(".card")
    a = c[3].bounding_box(); b = c[0].bounding_box()
    drag(page, (a["x"] + a["width"] / 2, a["y"] + 60), (b["x"] + 10, b["y"] + 60), steps=20)
    time.sleep(0.6)
    order = page.evaluate("[...document.querySelectorAll('.card small')].map(s => s.textContent)")
    print("  order:", order)
    check("second.pdf" in order[0], "drag-and-drop moved the page to the front")
    shot(page, "04-organize")
    page.click(".org-bar button.primary")  # Done
    time.sleep(0.8)

    # ---- undo / redo of the reorder
    page.keyboard.press("Control+z"); time.sleep(0.4)
    page.keyboard.press("Control+Shift+z"); time.sleep(0.4)

    # ---- download
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    out = os.path.join(OUT, "download.pdf")
    dl.value.save_as(out)
    time.sleep(0.5)
    shot(page, "05-after-download")

    # ---- verify the file with a different engine
    pdf = pdfium.PdfDocument(out)
    n = len(pdf)
    check(n == 4, f"downloaded PDF has {n} pages (expected 4)")
    texts = [pdf[i].get_textpage().get_text_range() for i in range(n)]
    allt = "\n".join(texts)
    check("Second document, page 2" in texts[0], "first page is second.pdf page 2")
    check("Hello Elif Şahin, Școală Țară" in texts[1], "added text with Ş and Ț is real text")
    check("BE71" not in texts[1], "redacted IBAN removed from page with edits")
    check("Line 6 was changed in the browser" in texts[1] and "Line 6: Lorem" not in texts[1], "edited line replaced")
    check("Page 1 of 4" in texts[0] and "Page 4 of 4" in texts[3], "page numbers on every page")
    check("DRAFT" in allt, "watermark present")
    check(pdf[2].get_rotation() == 180, f"page 3 turned once more: rotation {pdf[2].get_rotation()} (was 90)")
    for i in range(n):
        pdf[i].render(scale=1).to_pil().save(os.path.join(OUT, f"out-p{i+1}.png"))

    print("\n".join(errors) or "no console errors or warnings")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
