"""Interaction tests: python3 tests/interactions.py [base-url] [out-dir]
Style changes, moving, resizing, undo, comments, find-and-redact, rotating a page with edits,
and a 300-page document for speed."""
import sys, os, time
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-inter"
FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(OUT, exist_ok=True)
errors, failures = [], []
# Known, harmless browser notices: Firefox flags how the MuPDF engine was compiled and checks font files strictly.
HARMLESS = ("WebAssembly exception handling", "downloadable font:")
harmless = lambda text: any(h in text for h in HARMLESS)
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "smoke.py")).read().split("with sync_playwright() as p:")[0].split("BASE = ")[0])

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
        time.sleep(0.2)
    raise TimeoutError("timeout waiting for " + msg)

def pt(page, i, x, y):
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

def download(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=120000) as dl:
        page.click("dialog[open] footer button.primary")
    path = os.path.join(OUT, name)
    dl.value.save_as(path)
    time.sleep(0.4)
    return path

# a 300-page document
big = os.path.join(OUT, "big.pdf")
c = canvas.Canvas(big, pagesize=A4)
for i in range(300):
    c.setFont("Helvetica", 18); c.drawString(72, 760, f"Page {i + 1} of the big test document")
    c.setFont("Helvetica", 10)
    for k in range(40): c.drawString(72, 720 - k * 15, f"Row {k + 1}: some text to search, number {i * 40 + k}.")
    c.showPage()
c.save()

with sync_playwright() as p:
    browser = p.firefox.launch() if os.environ.get("BROWSER") == "firefox" else p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True, bypass_csp=True)
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") and not harmless(m.text) else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE)
    page.wait_for_selector(".task")
    page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render")

    # text, then change size and colour from the context bar
    tool(page, "text")
    page.mouse.click(*pt(page, 0, 80, 520)); time.sleep(0.3)
    page.keyboard.type("Big red text")
    page.keyboard.press("Escape"); time.sleep(0.3)
    tool(page, "select")
    page.click(".obj-text"); time.sleep(0.3)
    check("Text" in page.inner_text("#ctxbar"), "selecting text shows its options")
    page.fill("#ctxbar input[type=number]", "24"); page.keyboard.press("Enter"); time.sleep(0.2)
    page.click("#ctxbar .swatch[data-color='#d32f2f']"); time.sleep(0.3)
    fs = page.evaluate("getComputedStyle(document.querySelector('.obj-text')).fontSize")
    check(fs == "24px", f"font size changed to 24 ({fs})")
    # move it by dragging
    box = page.query_selector(".obj-text").bounding_box()
    drag(page, (box["x"] + 10, box["y"] + 10), (box["x"] + 110, box["y"] + 60))
    time.sleep(0.3)
    nb = page.query_selector(".obj-text").bounding_box()
    check(nb["x"] - box["x"] > 80, "text moved by dragging")
    # undo the move, redo it
    page.keyboard.press("Escape")
    page.keyboard.press("Control+z"); time.sleep(0.3)
    ub = page.query_selector(".obj-text").bounding_box()
    check(abs(ub["x"] - box["x"]) < 3, "undo puts it back")
    page.keyboard.press("Control+Shift+z"); time.sleep(0.3)

    # rectangle, then resize with a corner handle
    tool(page, "shapes")
    drag(page, pt(page, 0, 100, 600), pt(page, 0, 200, 650)); time.sleep(0.3)
    b0 = page.query_selector(".obj-box").bounding_box()
    h = page.query_selector(".hd.se").bounding_box()
    drag(page, (h["x"] + h["width"] / 2, h["y"] + h["height"] / 2), (h["x"] + 100, h["y"] + 40)); time.sleep(0.3)
    b1 = page.query_selector(".obj-box").bounding_box()
    check(b1["width"] > b0["width"] + 60, "rectangle resized with the corner handle")
    page.keyboard.press("Delete"); time.sleep(0.3)
    check(page.evaluate("document.querySelectorAll('.obj-box').length") == 0, "Delete key removes the selected item")
    page.keyboard.press("Control+z"); time.sleep(0.3)
    check(page.evaluate("document.querySelectorAll('.obj-box').length") == 1, "undo brings it back")

    # comment
    tool(page, "note")
    page.mouse.click(*pt(page, 0, 520, 100)); time.sleep(0.4)
    page.fill(".note-pop textarea", "Please check this: Şahin")
    page.click(".note-pop button.primary"); time.sleep(0.3)
    check(page.evaluate("document.querySelectorAll('.obj-note').length") == 1, "comment added")

    # find and redact every "Lorem"
    tool(page, "redact")
    page.click("#ctxbar button.secondary")
    page.fill("#findInput", "Lorem")
    time.sleep(1.2)
    page.click("#findRedact")
    page.click("dialog[open] footer button.primary"); time.sleep(0.5)
    n_red = page.evaluate("document.querySelectorAll('.obj-redact').length")
    check(n_red >= 72, f"find-and-redact marked {n_red} matches")

    # rotate page 1 (which has edits) to the right
    page.click('#rail button[data-tool="pages"]')
    page.wait_for_selector(".card")
    page.hover(".card:nth-child(1)"); page.click('.card:nth-child(1) button[title="Rotate right"]'); time.sleep(0.8)
    page.click(".org-bar button.primary"); time.sleep(0.8)
    page.evaluate("document.querySelector('#viewer').scrollTop = 0"); time.sleep(0.8)
    page.screenshot(path=os.path.join(OUT, "rotated-with-edits.png"))
    path = download(page, "interactions.pdf")
    pdf = pdfium.PdfDocument(path)
    t1 = pdf[0].get_textpage().get_text_range()
    check("Lorem" not in t1 and "Lorem" not in pdf[1].get_textpage().get_text_range(), "every Lorem removed from the file")
    check("Big red text" in t1, "styled text kept after rotating the page")
    check(pdf[0].get_rotation() == 90, "page 1 saved rotated")
    r = PdfReader(path)
    annots = [a.get_object() for a in (r.pages[0].get("/Annots") or [])]
    notes = [a for a in annots if a.get("/Subtype") == "/Text"]
    check(len(notes) == 1 and "Şahin" in str(notes[0].get("/Contents")), "comment saved as a real PDF comment")
    pdf[0].render(scale=1).to_pil().save(os.path.join(OUT, "interactions-p1.png"))
    page.close()

    # 300 pages: open time, scrolling, search, download
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE); page.wait_for_selector(".task")
    t0 = time.time()
    page.set_input_files("#filePicker", [big])
    wait_until(lambda: page.evaluate("document.querySelectorAll('.page').length") == 300 and page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="big render")
    t_open = time.time() - t0
    check(t_open < 15, f"300-page file open and first page shown in {t_open:.1f} s")
    page.evaluate("document.querySelector('#viewer').scrollTop = document.querySelector('#viewer').scrollHeight / 2"); time.sleep(1.5)
    shown = page.evaluate("document.querySelectorAll('.page > canvas[data-rendered]').length")
    check(shown < 40, f"only nearby pages are kept rendered ({shown} of 300)")
    t0 = time.time()
    page.keyboard.press("Control+f"); page.fill("#findInput", "number 11999")
    wait_until(lambda: page.inner_text("#findCount").startswith("1 of"), msg="search big")
    check(True, f"search across 300 pages in {time.time() - t0:.1f} s")
    page.click("#findClose")
    t0 = time.time()
    path = download(page, "big-out.pdf")
    check(len(PdfReader(path).pages) == 300, f"300 pages saved in {time.time() - t0:.1f} s")
    page.close()

    print("\n".join(errors) or "no console errors or warnings")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
