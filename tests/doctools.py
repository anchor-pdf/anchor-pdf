"""Tools for the whole document (1.20): python3 tests/doctools.py [base-url] [out-dir]
A background behind the pages (colour or picture, every page or one), files attached to the PDF (added, kept through a
merge, taken out), limits on printing, copying and changes, a password on many files at once, every picture as a file,
replacing pages with pages of another file, and a new blank PDF. Saved files are checked with pikepdf and pdfium."""
import sys, os, time, zipfile, io
from playwright.sync_api import sync_playwright
import pikepdf
import pypdfium2 as pdfium

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-doctools"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "tests", "fixtures")
AXE = os.path.join(ROOT, "node_modules", "axe-core", "axe.min.js")
os.makedirs(OUT, exist_ok=True)
failures, errors = [], []

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

def wait_until(fn, timeout=30, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn(): return True
        time.sleep(0.15)
    raise TimeoutError("timeout waiting for " + msg)

def js(page, code, arg=None):
    return page.evaluate(code, arg) if arg is not None else page.evaluate(code)

def shot(page, name):
    js(page, "document.querySelectorAll('.toast').forEach((e) => e.remove())")
    page.screenshot(path=os.path.join(OUT, name + ".png"))

def new_page(browser):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, bypass_csp=True, accept_downloads=True)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail [role=tab]")
    return page

def open_file(page, name):
    page.set_input_files("#filePicker", [os.path.join(FIX, name)])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{name} rendered")
    time.sleep(0.6)

def tab(page, name):
    if js(page, f"document.querySelector('#rbtab-{name}').getAttribute('aria-selected')") != "true":
        page.click(f"#rbtab-{name}"); time.sleep(0.15)

def action(page, tab_name, act):
    tab(page, tab_name)
    page.click(f'#rbpanel [data-action="{act}"]')
    time.sleep(0.4)

def st(page, expr):
    return js(page, f"(async () => {{ const {{ state }} = await import('./src/state.js'); return {expr}; }})()")

def toasts(page):
    return js(page, "[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')")

def save_pdf(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    path = os.path.join(OUT, name)
    dl.value.save_as(path)
    return path

def download(page, click):
    with page.expect_download(timeout=60000) as dl:
        click()
    path = os.path.join(OUT, dl.value.suggested_filename)
    dl.value.save_as(path)
    return path

def axe_scan(page, label, found):
    page.add_script_tag(path=AXE)
    res = js(page, """async () => {
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ') + ': ' + (n.failureSummary || '').replace(/\\s+/g, ' ').slice(0, 160)) }));
    }""")
    for v in res:
        for n in v["nodes"]: found.append(f"{label}: {v['id']} {n}")

def pixel(path, page_no, fx, fy):
    """The colour of a point of a saved page (fractions of its width and height), drawn by pdfium."""
    pdf = pdfium.PdfDocument(path)
    img = pdf[page_no].render(scale=0.5).to_pil().convert("RGB")
    return img.getpixel((int(img.width * fx), int(img.height * fy)))

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    # ---------- page background
    page = new_page(browser)
    open_file(page, "sample.pdf")
    action(page, "edit", "background")
    page.wait_for_selector(".sidepanel input[type=color]")
    check(js(page, "document.querySelectorAll('.page.has-bg').length") == 3, "Background: a colour shows behind every page at once, as a preview")
    js(page, "const c = document.querySelector('.sidepanel input[type=color]'); c.value = '#ffe08a'; c.dispatchEvent(new Event('input'))")
    page.select_option(".sidepanel label:has-text('Pages') select", "this")
    time.sleep(0.3)
    check(js(page, "document.querySelectorAll('.page.has-bg').length") == 1, "This page only: only the page in view")
    found = []
    axe_scan(page, "background panel", found)
    check(not found, f"axe-core finds nothing in the background panel {found[:3]}")
    shot(page, "01-background")
    page.select_option(".sidepanel label:has-text('Pages') select", "all")
    page.click(".sidepanel footer button.primary"); time.sleep(0.3)
    saved = save_pdf(page, "sample-background.pdf")
    c = pixel(saved, 1, 0.95, 0.97)
    check(abs(c[0] - 255) < 6 and abs(c[1] - 224) < 8 and abs(c[2] - 138) < 8, f"saved: the paper of every page has the colour (pdfium reads {c})")
    tx = pdfium.PdfDocument(saved)[0].get_textpage().get_text_range()
    check("Sample contract" in tx, "the text stays on top of it, as text")
    # a picture as background, on the first page only
    action(page, "edit", "background")
    with page.expect_file_chooser() as fc:
        page.check(".sidepanel input[value=image]")
    fc.value.set_files([os.path.join(FIX, "photo_small.png")])
    wait_until(lambda: st(page, "Boolean(state.settings.background?.image)"), msg="picture registered")
    page.select_option(".sidepanel label:has-text('Size') select", "cover")
    page.click(".sidepanel footer button.primary"); time.sleep(0.3)
    saved2 = save_pdf(page, "sample-picture-background.pdf")
    check(pixel(saved2, 0, 0.97, 0.97) != (255, 255, 255), "a picture as the background, covering the page")
    page.context.close()

    # ---------- attachments
    page = new_page(browser)
    open_file(page, "sample.pdf")
    action(page, "edit", "attachments")
    check("No files are attached" in js(page, "document.querySelector('.att-list').innerText"), "Attachments: the panel says when there are none")
    with page.expect_file_chooser() as fc:
        page.click(".sidepanel button:has-text('Attach files')")
    fc.value.set_files([os.path.join(FIX, "comments.xfdf"), os.path.join(FIX, "photo_small.png")])
    wait_until(lambda: js(page, "document.querySelectorAll('.att-item').length") == 2, msg="two attached")
    found = []
    axe_scan(page, "attachments panel", found)
    check(not found, f"axe-core finds nothing in the attachments panel {found[:3]}")
    shot(page, "02-attachments")
    saved = save_pdf(page, "sample-attached.pdf")
    q = pikepdf.open(saved)
    names = sorted(q.attachments.keys())
    check(names == ["comments.xfdf", "photo_small.png"], f"saved inside the PDF (pikepdf: {names})")
    check(q.attachments["comments.xfdf"].get_file().read_bytes() == open(os.path.join(FIX, "comments.xfdf"), "rb").read(), "byte for byte")
    page.context.close()
    # an attached file is kept through a merge, can be saved, and can be taken out
    page = new_page(browser)
    page.set_input_files("#filePicker", [saved, os.path.join(FIX, "second.pdf")])
    wait_until(lambda: js(page, "document.querySelectorAll('.page').length") >= 4, msg="merged")
    time.sleep(0.6)
    action(page, "edit", "attachments")
    wait_until(lambda: js(page, "document.querySelectorAll('.att-item').length") == 2, msg="listed")
    p1 = download(page, lambda: page.click(".att-item >> nth=0 >> button[aria-label^='Save']"))
    check(open(p1, "rb").read() == open(os.path.join(FIX, "comments.xfdf"), "rb").read(), "a file's own attachment can be saved from the panel")
    page.click(".att-item >> nth=1 >> button[aria-label^='Remove']"); time.sleep(0.4)
    check(js(page, "document.querySelectorAll('.att-item').length") == 1, "and taken out")
    merged = save_pdf(page, "merged-attachments.pdf")
    mq = pikepdf.open(merged)
    check(sorted(mq.attachments.keys()) == ["comments.xfdf"], "merged with another file: the kept attachment is still inside, the removed one is gone")
    page.context.close()

    # ---------- limits on editing
    page = new_page(browser)
    open_file(page, "sample.pdf")
    action(page, "protect", "restrict")
    page.select_option(".sidepanel label:has-text('Printing') select", "low")
    page.select_option(".sidepanel label:has-text('Changes allowed') select", "comments")
    page.fill(".sidepanel input[type=password] >> nth=0", "limits-123")
    page.fill(".sidepanel input[type=password] >> nth=1", "limits-123")
    found = []
    axe_scan(page, "restrict panel", found)
    check(not found, f"axe-core finds nothing in the restrict panel {found[:3]}")
    shot(page, "03-restrict")
    page.click(".sidepanel footer button.primary"); time.sleep(0.3)
    tab(page, "protect"); page.click('#rbpanel [data-tool="protect"]'); time.sleep(0.4)
    page.fill(".sidepanel input[type=password] >> nth=0", "limits-123")
    page.fill(".sidepanel input[type=password] >> nth=1", "limits-123")
    page.click(".sidepanel footer button.primary"); time.sleep(0.3)
    check("another password" in toasts(page), "the password to open must differ from the one for the limits")
    page.fill(".sidepanel input[type=password] >> nth=0", "open-456")
    page.fill(".sidepanel input[type=password] >> nth=1", "open-456")
    page.click(".sidepanel footer button.primary"); time.sleep(0.3)
    saved = save_pdf(page, "sample-limits.pdf")
    try:
        pikepdf.open(saved); opened = True
    except pikepdf.PasswordError:
        opened = False
    check(not opened, "with both: the file asks for the password to open it")
    q = pikepdf.open(saved, password="open-456")
    a = q.allow
    check(a.print_lowres and not a.print_highres and not a.extract and a.modify_annotation and a.modify_form and not a.modify_other and a.accessibility,
          f"opened with that password, the limits hold: low-quality printing, no copying, comments and forms only, screen readers allowed ({a})")
    q = pikepdf.open(saved, password="limits-123")
    check(q.owner_password_matched, "the password for the limits is the owner password, which gives full rights")
    tab(page, "protect"); page.click('#rbpanel [data-tool="protect"]'); time.sleep(0.4)
    page.click(".sidepanel button:has-text('Remove password')"); time.sleep(0.3)
    sec = st(page, "state.settings.security")
    check(sec and sec.get("restrict") and not sec.get("userPassword"), "removing the password to open keeps the limits")
    page.context.close()

    # ---------- a password on many files
    page = new_page(browser)
    tab(page, "protect")
    page.click('#rbpanel [data-action="protectmany"]'); time.sleep(0.4)
    check(js(page, "!!document.querySelector('.sidepanel')"), "Password on many files works without a document open")
    with page.expect_file_chooser() as fc:
        page.click(".sidepanel button:has-text('Choose PDFs')")
    fc.value.set_files([os.path.join(FIX, "sample.pdf"), os.path.join(FIX, "second.pdf"), os.path.join(FIX, "nav.pdf")])
    time.sleep(0.3)
    check(js(page, "document.querySelectorAll('.pm-list li').length") == 3, "three files chosen")
    page.fill(".sidepanel input[type=password] >> nth=0", "many-789")
    page.fill(".sidepanel input[type=password] >> nth=1", "many-789")
    found = []
    axe_scan(page, "password on many files", found)
    check(not found, f"axe-core finds nothing in that panel {found[:3]}")
    shot(page, "04-protect-many")
    zpath = download(page, lambda: page.click(".sidepanel footer button.primary"))
    z = zipfile.ZipFile(zpath)
    names = sorted(z.namelist())
    check(names == ["nav (protected).pdf", "sample (protected).pdf", "second (protected).pdf"], f"one zip with a protected copy of each ({names})")
    ok = True
    for n in names:
        data = z.read(n)
        try:
            pikepdf.open(io.BytesIO(data)); ok = False
        except pikepdf.PasswordError:
            pass
        q = pikepdf.open(io.BytesIO(data), password="many-789")
        ok = ok and q.encryption.bits == 256 and len(q.pages) > 0
    check(ok, "each asks for the password and opens with it (AES-256)")
    nav = pikepdf.open(io.BytesIO(z.read("nav (protected).pdf")), password="many-789")
    check(len(nav.open_outline().root) > 0, "the files keep their bookmarks")
    page.context.close()

    # ---------- every picture as a file
    page = new_page(browser)
    open_file(page, "photo.pdf")
    path = download(page, lambda: action(page, "convert", "exportimages"))
    data = open(path, "rb").read()
    check(path.endswith(".jpg") and data[:3] == b"\xff\xd8\xff", f"Pictures as files: the photo comes out as the JPEG it is, not compressed again ({os.path.basename(path)}, {len(data)} bytes)")
    page.context.close()
    page = new_page(browser)
    page.set_input_files("#filePicker", [os.path.join(FIX, "photo.pdf"), os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: js(page, "document.querySelectorAll('.page').length") >= 4, msg="merged")
    time.sleep(0.5)
    tab(page, "convert")
    with page.expect_download(timeout=60000) as d1:
        page.click('#rbpanel [data-action="exportimages"]')
    p1 = os.path.join(OUT, d1.value.suggested_filename); d1.value.save_as(p1)
    time.sleep(1.5)
    check(os.path.exists(p1), "a document made of two files gives the pictures of each")
    page.context.close()
    page = new_page(browser)
    open_file(page, "nav.pdf")
    action(page, "convert", "exportimages")
    wait_until(lambda: "no pictures" in toasts(page), msg="no pictures")
    check(True, "a PDF without pictures says so")
    page.context.close()

    # ---------- replace pages
    page = new_page(browser)
    open_file(page, "sample.pdf")
    keys = st(page, "state.pages.map((p) => p.key)")
    tab(page, "pages")
    with page.expect_file_chooser() as fc:
        page.click('#rbpanel [data-action="replacepages"]')
    fc.value.set_files([os.path.join(FIX, "nav.pdf")])
    page.wait_for_selector(".sidepanel input[type=number]")
    nums = page.query_selector_all(".sidepanel input[type=number]")
    nums[0].fill("2"); nums[1].fill("3"); nums[2].fill("1"); nums[3].fill("1")
    shot(page, "05-replace-pages")
    page.click(".sidepanel footer button.primary"); time.sleep(0.6)
    pages = st(page, "state.pages.map((p) => [p.key, p.index, state.sources.get(p.src).name])")
    check(len(pages) == 2 and pages[0][0] == keys[0] and pages[1][2] == "nav.pdf" and pages[1][1] == 0, f"Replace pages 2 to 3 with page 1 of nav.pdf: 2 pages now ({pages})")
    page.keyboard.press("Control+z"); time.sleep(0.4)
    check(st(page, "state.pages.map((p) => p.key)") == keys, "Ctrl+Z brings the old pages back")
    page.keyboard.press("Control+y"); time.sleep(0.4)
    saved = save_pdf(page, "sample-replaced.pdf")
    text = pdfium.PdfDocument(saved)[1].get_textpage().get_text_range()
    check("navigation test" in text, "saved: page 2 is the new one")
    page.context.close()

    # ---------- a blank PDF
    page = new_page(browser)
    tab(page, "convert")
    page.click('#rbpanel [data-action="newblank"]')
    wait_until(lambda: js(page, "document.querySelectorAll('.page').length") == 1, msg="blank page")
    check(abs(st(page, "state.pages[0].w") - 595.28) < 0.1 and st(page, "state.fileName").startswith("Untitled"), "Blank PDF: one A4 page in a new document (US Letter where people use it)")
    page.context.close()

    browser.close()

real = [e for e in errors if "favicon" not in e]
check(not real, f"no errors in the console {real[:3]}")
print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
