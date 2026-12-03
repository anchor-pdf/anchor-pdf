"""Header & footer, Bates numbering and page labels (1.19): python3 tests/headerfooter.py [base-url] [out-dir]
Words in six places with the page number, the number of pages, the date, the file name and a Bates number; the
preview on the pages; page labels (i, ii, then 1, 2); page numbers in Dutch. The download is checked with pypdfium2."""
import sys, os, time, ctypes, datetime
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
import pypdfium2.raw as raw

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-headerfooter"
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
    page.screenshot(path=os.path.join(OUT, name + ".png"))

def open_file(page, name):
    page.set_input_files("#filePicker", [os.path.join(FIX, name)])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{name} rendered")
    time.sleep(0.6)

def axe_scan(page, label, found):
    page.add_script_tag(path=AXE)
    res = js(page, """async () => {
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ') + ': ' + (n.failureSummary || '').replace(/\\s+/g, ' ').slice(0, 160)) }));
    }""")
    for v in res:
        for n in v["nodes"]: found.append(f"{label}: {v['id']} {n}")

def download(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    out = os.path.join(OUT, name)
    dl.value.save_as(out)
    return out

def label(pdf, i):
    n = raw.FPDF_GetPageLabel(pdf.raw, i, None, 0)
    if n <= 2: return ""
    buf = ctypes.create_string_buffer(n)
    raw.FPDF_GetPageLabel(pdf.raw, i, buf, n)
    return buf.raw[: n - 2].decode("utf-16-le")

def slot_text(page, i, slot):
    return js(page, f"document.querySelectorAll('.page')[{i}].querySelector('.preview-pn[data-slot=\"{slot}\"]')?.textContent || ''")

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]) if os.path.exists("/usr/bin/google-chrome") else p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True, bypass_csp=True)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail [role=tab]")
    open_file(page, "nav.pdf")

    # ---------- Bates numbering: a Bates number bottom right, then a header and a footer around it
    page.click("#rbtab-pages"); time.sleep(0.15)
    page.click('#rbpanel [data-action="bates"]')
    wait_until(lambda: js(page, "Boolean(document.querySelector('#sidepanel .hf-grid'))"), msg="the header and footer panel")
    check(js(page, "document.querySelector('#sidepanel h2').textContent") == "Header & footer", "Bates numbering opens Header & footer")
    check(js(page, "document.querySelectorAll('.hf-grid input')[5].value") == "{bates}", "with the Bates number bottom right")
    page.fill(".hf-bates input >> nth=0", "ACME")
    check("ACME000001" in js(page, "document.querySelector('.hf-bates').innerText"), "the example shows the first number")
    page.click(".hf-grid input >> nth=1")
    page.click(".hf-tokens button >> text=File name")
    page.keyboard.type(" – ")
    page.click(".hf-tokens button >> text=Date")
    page.fill(".hf-grid input >> nth=3", "Page {n} of {total}")
    time.sleep(0.4)
    today = js(page, "new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date())")
    check(slot_text(page, 0, "top-center") == f"nav – {today}", f"the header shows the file name and the date ({slot_text(page, 0, 'top-center')})")
    check(slot_text(page, 1, "bottom-right") == "ACME000002" and slot_text(page, 1, "bottom-left") == "Page 2 of 4", "page 2 shows ACME000002 and Page 2 of 4")
    found = []
    axe_scan(page, "header and footer", found)
    check(not found, f"axe-core finds nothing in the Header & footer panel {found[:4]}")
    shot(page, "01-header-footer")
    # numbering from page 2
    page.fill("#sidepanel .row input[type=number] >> nth=-1", "2")
    time.sleep(0.4)
    check(slot_text(page, 0, "bottom-right") == "" and slot_text(page, 1, "bottom-right") == "ACME000001", "first numbered page 2: page 1 stays clean, page 2 gets the first number")
    page.fill("#sidepanel .row input[type=number] >> nth=-1", "1")
    page.click("#sidepanel footer button.primary"); time.sleep(0.3)
    check(js(page, "document.querySelector('#sidepanel')?.hidden") in (True, None), "the panel closes")

    # ---------- page labels
    js(page, "document.querySelector('#viewer').scrollTop = 0"); time.sleep(0.2)
    page.click('#rbpanel [data-action="labels"]')
    wait_until(lambda: js(page, "Boolean(document.querySelector('#sidepanel .pl-list'))"), msg="the page labels panel")
    page.select_option(".pl-row select >> nth=0", "r")
    page.click("#sidepanel .options > button.secondary")
    time.sleep(0.2)
    page.fill(".pl-row >> nth=1 >> input[type=number] >> nth=0", "3")
    time.sleep(0.2)
    shown = js(page, "document.querySelector('.pl-shown').textContent")
    check("1: i · 2: ii · 3: 1 · 4: 2" in shown, f"the panel shows what readers will show ({shown})")
    found = []
    axe_scan(page, "page labels", found)
    check(not found, f"axe-core finds nothing in the Page labels panel {found[:4]}")
    shot(page, "02-labels")
    page.click("#sidepanel footer button.primary"); time.sleep(0.3)

    # ---------- the file
    out = download(page, "headerfooter.pdf")
    pdf = pdfium.PdfDocument(out)
    texts = [pdf[i].get_textpage().get_text_range() for i in range(len(pdf))]
    check(all(f"ACME00000{i + 1}" in texts[i] for i in range(4)), "every page has its Bates number")
    check("Page 3 of 4" in texts[2] and f"nav – {today}" in texts[0], "the footer and the header are in the file as text")
    labels = [label(pdf, i) for i in range(len(pdf))]
    check(labels == ["i", "ii", "1", "2"], f"page labels in the file: {labels}")
    w, hh = pdf[0].get_size()
    tp = pdf[1].get_textpage()
    n = tp.count_chars()
    idx = texts[1].find("ACME")
    box = tp.get_charbox(idx) if idx >= 0 else (0, 0, 0, 0)
    check(box[0] > w - 120 and box[1] < 40, f"the Bates number sits bottom right ({box[0]:.0f}, {box[1]:.0f})")
    ctx.close()

    # ---------- Dutch: the page numbers read Pagina 1 van 4
    nl = browser.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True, bypass_csp=True)
    nl.add_init_script("localStorage.setItem('anchor-pdf:lang', 'nl')")
    pg = nl.new_page(); pg.goto(BASE); pg.wait_for_selector("#rail [role=tab]")
    open_file(pg, "nav.pdf")
    pg.click("#rbtab-pages"); time.sleep(0.15)
    pg.click('#rbpanel [data-tool="numbers"]')
    pg.wait_for_selector("#sidepanel select")
    check(js(pg, "document.querySelector('#sidepanel h2').textContent") == "Paginanummers", "the panel is in Dutch")
    check("Onder midden" in js(pg, "document.querySelector('#sidepanel .seg[role=radiogroup]:not(.wide)').innerText"), "the positions are in Dutch")
    pg.select_option("#sidepanel select", "Pagina {n} van {total}")
    time.sleep(0.3)
    check(slot_text(pg, 0, "bottom-center") == "Pagina 1 van 4", "the preview reads Pagina 1 van 4")
    pg.click("#sidepanel footer button.primary"); time.sleep(0.3)
    out2 = download(pg, "nl.pdf")
    t2 = pdfium.PdfDocument(out2)[3].get_textpage().get_text_range()
    check("Pagina 4 van 4" in t2, "the file reads Pagina 4 van 4")
    nl.close()

    bad = [e for e in errors if "favicon" not in e]
    check(not bad, f"no errors in the console {bad[:5]}")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
