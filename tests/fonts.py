"""Edit text keeps the document's look: python3 tests/fonts.py [base-url] [out-dir]

fonts.pdf (made with LibreOffice) embeds subsets of Carlito, DejaVu Serif and Liberation Mono. An edited
line shows and saves in the document's own font when that font has every letter; otherwise in the closest
open font (Carlito for a Calibri-like line), with a notice naming the missing letters. The font list
offers the document's font first, and Italic. Saved files are read back with PDFium (Chrome's engine)."""
import sys, os, time
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
from pypdf import PdfReader
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-fonts"
FIX = os.path.join(os.path.dirname(__file__), "fixtures")
os.makedirs(OUT, exist_ok=True)
errors, failures = [], []
HARMLESS = ("WebAssembly exception handling", "downloadable font:")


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


def pt(page, i, x, y):
    r = page.evaluate(f"(() => {{ const l = document.querySelectorAll('.page')[{i}].querySelector('.pg-layer'); const b = l.getBoundingClientRect(); return [b.left, b.top, b.width / parseFloat(l.style.width)]; }})()")
    return r[0] + x * r[2], r[1] + y * r[2]


def fonts_of(path):
    """Font names (Subtype:BaseFont) on page 1, also inside its forms."""
    names = []
    def walk(res, depth):
        if not res or depth > 3: return
        res = res.get_object()
        for v in (res.get("/Font") or {}).values():
            v = v.get_object()
            names.append(f"{str(v.get('/Subtype'))[1:]}:{str(v.get('/BaseFont'))[1:]}")
        for v in (res.get("/XObject") or {}).values():
            walk(v.get_object().get("/Resources"), depth + 1)
    walk(PdfReader(path).pages[0].get("/Resources"), 0)
    return names


def edit_line(page, x, y, words):
    """Changes a line edited before: a double-click opens it again."""
    page.mouse.move(*pt(page, 0, x, y)); time.sleep(0.3)
    page.mouse.dblclick(*pt(page, 0, x, y))
    page.wait_for_selector(".pg-objs textarea, .pg-layer textarea", timeout=10000)
    page.keyboard.press("Control+A")
    page.keyboard.type(words)
    page.keyboard.press("Escape")
    time.sleep(0.4)


def save(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=120000) as dl:
        page.click("dialog[open] footer button.primary")
    path = os.path.join(OUT, name)
    dl.value.save_as(path)
    return path


with sync_playwright() as p:
    browser = p.firefox.launch() if os.environ.get("BROWSER") == "firefox" else p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1366, "height": 860}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") and not any(h in m.text for h in HARMLESS) else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE)
    page.wait_for_selector(".task")
    page.set_input_files("#filePicker", [os.path.join(FIX, "fonts.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render")
    page.click('#rail button[data-tool="edittext"]')
    time.sleep(0.5)

    # ---------- a Calibri-like line, new words whose letters the document's font has
    page.mouse.move(*pt(page, 0, 120, 38)); time.sleep(0.3)
    page.mouse.click(*pt(page, 0, 120, 38))
    page.wait_for_selector(".pg-objs textarea, .pg-layer textarea", timeout=10000)
    fam = page.evaluate("getComputedStyle(document.querySelector('textarea.obj-text')).fontFamily")
    check("AnchorCarlito" in fam, f"while typing, the line shows in Carlito, the open twin of the document's font ({fam})")
    page.keyboard.press("Control+A")
    page.keyboard.type("Invoice 2025 for Sample Company, total 1 534.50")
    page.keyboard.press("Escape")
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('img.obj-own'))"), timeout=15, msg="own-font picture")
    shown = page.evaluate("(() => { const i = document.querySelector('img.obj-own'); const t = document.querySelector('.obj-text.own-font'); return { w: i.naturalWidth, css: getComputedStyle(t).color }; })()")
    check(shown["w"] > 200 and shown["css"] in ("rgba(0, 0, 0, 0)", "transparent"), f"after typing, the line shows as drawn in the document's own font ({shown})")
    page.screenshot(path=os.path.join(OUT, "own-font.png"), clip={"x": pt(page, 0, 40, 20)[0], "y": pt(page, 0, 40, 20)[1], "width": 520, "height": 140})
    # the font list offers the document's font first, chosen
    opts = page.evaluate("[...document.querySelectorAll('#ctxbar select[aria-label=\"Font\"] option')].map((o) => [o.value, o.textContent, o.selected])")
    check(opts and opts[0][0] == "__own" and opts[0][2] and "Carlito" in opts[0][1], f"the font list starts with the document's font, chosen ({opts[0] if opts else None})")
    check(any(o[0] == "gelasio" for o in opts) and any(o[0] == "selawik" for o in opts) and len(opts) >= 19, f"the font list has the open twins ({len(opts)} entries)")
    check(page.is_visible("#ctxbar button[aria-label='Italic']"), "an Italic button sits next to Bold")
    path = save(page, "own-font.pdf")
    names = fonts_of(path)
    pd = pdfium.PdfDocument(path)
    txt = pd[0].get_textpage().get_text_range()
    check("Invoice 2025 for Sample Company, total 1 534.50" in txt and "2024" not in txt, "the saved file reads the new words (PDFium)")
    check(any(n.startswith("Type0:") and n.endswith("Carlito-Regular") for n in names) and not any(n.lower().endswith("+carlito") for n in names), f"the saved line uses the document's own font, not the open twin ({names})")
    img = pd[0].render(scale=2).to_pil().convert("L")
    ink = sum(1 for v in img.crop((110, 56, 640, 92)).getdata() if v < 128)
    check(ink > 800, f"PDFium draws the new words ({ink} dark pixels)")

    # ---------- letters the document's font lacks: the open twin, and a notice that names them
    edit_line(page, 120, 38, "Quarterly invoice")
    wait_until(lambda: "lacks these letters" in page.inner_text("#toasts"), timeout=15, msg="missing-letters notice")
    note = page.inner_text("#toasts")
    check("Q" in note and "Carlito" in note, f"the notice names the missing letters and the font used ({note.strip()[:120]})")
    check(not page.evaluate("Boolean(document.querySelector('img.obj-own'))"), "no picture: the line shows in the open twin")
    path = save(page, "twin-font.pdf")
    names = fonts_of(path)
    check(any(n.lower().endswith("carlito") and "+" in n for n in names) and not any(n.startswith("Type0:") and n.endswith("Carlito-Regular") for n in names), f"the saved line uses the open twin Carlito ({names})")
    check("Quarterly invoice" in pdfium.PdfDocument(path)[0].get_textpage().get_text_range(), "the saved file reads the new words")

    # ---------- picking another font and italic
    page.click('#rail button[data-tool="select"]')
    page.mouse.click(*pt(page, 0, 80, 38))
    page.wait_for_selector("#ctxbar select[aria-label='Font']", timeout=5000)
    page.select_option("#ctxbar select[aria-label='Font']", "roboto")
    time.sleep(0.4)
    page.click("#ctxbar button[aria-label='Italic']")
    time.sleep(0.6)
    style = page.evaluate("(() => { const t = document.querySelector('.obj-text'); const s = getComputedStyle(t); return [s.fontFamily, s.fontStyle]; })()")
    check("AnchorRobotoItalic" in style[0], f"Roboto italic is used once picked ({style})")
    path = save(page, "roboto-italic.pdf")
    names = fonts_of(path)
    check(any("roboto-italic" in n.lower() for n in names), f"the saved file uses Roboto Italic ({names})")

    # ---------- an unknown serif font gets a serif twin by letter widths
    page.click('#rail button[data-tool="edittext"]')
    time.sleep(0.4)
    page.mouse.move(*pt(page, 0, 100, 66)); time.sleep(0.3)
    page.mouse.click(*pt(page, 0, 100, 66))
    page.wait_for_selector("textarea.obj-text", timeout=10000)
    fam = page.evaluate("getComputedStyle(document.querySelector('textarea.obj-text')).fontFamily")
    check(any(k in fam for k in ("AnchorSerif", "AnchorCaladea", "AnchorGelasio", "AnchorPagella", "AnchorBonum", "AnchorSchola", "AnchorGaramond")), f"DejaVu Serif gets a serif twin, not a sans serif ({fam})")
    page.keyboard.press("Escape")

    check(not errors, f"no console errors {errors[:3] if errors else ''}")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
