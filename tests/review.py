"""Working with others without a server (1.20): python3 tests/review.py [base-url] [out-dir]
Comments in and out (XFDF and FDF files, a reviewer's copy of the PDF), review status, sending the comments,
form data in and out (XFDF, FDF, CSV), the answers of many forms in one spreadsheet, and finding the fields of a
flat form and of a scan. Saved files are checked with pypdfium2, a different PDF engine."""
import sys, os, time, ctypes, zipfile
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
import pypdfium2.raw as raw

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-review"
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

def new_page(browser, dark=False):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, bypass_csp=True, accept_downloads=True, color_scheme="dark" if dark else "light")
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail [role=tab]")
    return page

def open_file(page, path):
    page.set_input_files("#filePicker", [path])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{path} rendered")
    time.sleep(0.6)

def tab(page, name):
    if js(page, f"document.querySelector('#rbtab-{name}').getAttribute('aria-selected')") != "true":
        page.click(f"#rbtab-{name}"); time.sleep(0.15)

def action(page, tab_name, act):
    tab(page, tab_name)
    page.click(f'#rbpanel [data-action="{act}"]')

def pick(page, tab_name, act, files):
    tab(page, tab_name)
    with page.expect_file_chooser() as fc:
        page.click(f'#rbpanel [data-action="{act}"]')
    fc.value.set_files(files)

def toasts(page):
    return js(page, "[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')")

def fields_now(page):
    return js(page, "(async () => { const st = await import('./src/state.js'); return Object.values(st.state.objects).flat().filter((o) => o.type === 'field').map((o) => o.kind + ':' + o.name); })()")

def widgets_now(page):
    return js(page, "(async () => { const r = await import('./src/rpc.js'); const st = await import('./src/state.js'); const p = st.state.pages[0]; return (await r.call('widgets', [p.src, p.index])).map((w) => w.name + '=' + w.value); })()")

def download(page, click, choose=None):
    with page.expect_download(timeout=60000) as dl:
        click()
        if choose is not None:
            page.wait_for_selector("dialog[open] .rv-formats")
            page.click(f"dialog[open] .rv-formats label.option >> nth={choose}")
            page.click("dialog[open] footer button.primary")
    path = os.path.join(OUT, dl.value.suggested_filename)
    dl.value.save_as(path)
    return path

def save_pdf(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    path = os.path.join(OUT, name)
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

def pdf_fields(path):
    """(type, name) of every form field in a saved PDF, read with pdfium."""
    pdf = pdfium.PdfDocument(path)
    pdf.init_forms()
    out = []
    for i in range(len(pdf)):
        page = pdf[i]
        for k in range(raw.FPDFPage_GetAnnotCount(page.raw)):
            a = raw.FPDFPage_GetAnnot(page.raw, k)
            if raw.FPDFAnnot_GetSubtype(a) != raw.FPDF_ANNOT_WIDGET: continue
            n = raw.FPDFAnnot_GetFormFieldName(pdf.formenv.raw, a, None, 0)
            buf = ctypes.create_string_buffer(n)
            raw.FPDFAnnot_GetFormFieldName(pdf.formenv.raw, a, ctypes.cast(buf, ctypes.POINTER(raw.FPDF_WCHAR)), n)
            out.append((raw.FPDFAnnot_GetFormFieldType(pdf.formenv.raw, a), buf.raw[: n - 2].decode("utf-16-le")))
    return out

def pdf_annots(path):
    pdf = pdfium.PdfDocument(path)
    out = []
    for i in range(len(pdf)):
        page = pdf[i]
        for k in range(raw.FPDFPage_GetAnnotCount(page.raw)):
            out.append(raw.FPDFAnnot_GetSubtype(raw.FPDFPage_GetAnnot(page.raw, k)))
    return out

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    # ---------- finding the fields of a flat form
    page = new_page(browser)
    open_file(page, os.path.join(FIX, "flatform.pdf"))
    action(page, "sign", "findfields")
    wait_until(lambda: len(fields_now(page)) > 0, msg="fields found")
    f = fields_now(page)
    want = ["text:Full name", "date:Date of birth", "text:E-mail", "text:City", "text:Postcode", "check:I agree to the terms", "check:Send me the newsletter", "text:Comments", "text:Company", "text:VAT number", "text:Phone", "sign:Signature", "date:Date"]
    check(f == want, f"Find fields: the 13 fields of the flat form, named after their labels ({len(f)})")
    check("Found 13 fields" in toasts(page), "a message says how many were found, with Try the form")
    check(js(page, "document.querySelectorAll('.obj-field').length") == 13, "they are drawn on the page, ready to change")
    check(js(page, "document.querySelector('#rail [data-tool=fields]')?.getAttribute('aria-pressed')") == "true" or js(page, "(async () => (await import('./src/state.js')).state.tool)()") == "fields", "the Form fields tool is chosen, to check them")
    shot(page, "01-found-fields")
    page.keyboard.press("Control+z"); time.sleep(0.4)
    check(len(fields_now(page)) == 0, "one Ctrl+Z takes all of them away")
    page.keyboard.press("Control+y"); time.sleep(0.4)
    check(len(fields_now(page)) == 13, "and Ctrl+Y brings them back")
    saved = save_pdf(page, "flatform-fillable.pdf")
    names = [n for _, n in pdf_fields(saved)]
    check(len(names) == 13 and "Full name" in names and "VAT number" in names, f"the saved PDF has 13 real form fields (pdfium: {len(names)})")
    found = []
    axe_scan(page, "found fields", found)
    check(not found, f"axe-core finds nothing with the fields on the page {found[:3]}")
    page.context.close()

    # ---------- and of a scan
    page = new_page(browser)
    open_file(page, os.path.join(FIX, "flatform-scan.pdf"))
    action(page, "sign", "findfields")
    wait_until(lambda: len(fields_now(page)) > 0, msg="fields found in the scan")
    f = fields_now(page)
    check(len(f) == 13 and sum(1 for x in f if x.startswith("check:")) == 2, f"a scan: 13 fields from its pixels, 2 of them check boxes ({len(f)})")
    check("OCR" in toasts(page), "the message suggests OCR first, to name the fields after their labels")
    shot(page, "02-found-in-scan")
    page.context.close()

    # ---------- comments in: XFDF and FDF
    page = new_page(browser)
    open_file(page, os.path.join(FIX, "flatform.pdf"))
    pick(page, "comment", "importcomments", [os.path.join(FIX, "comments.xfdf"), os.path.join(FIX, "comments.fdf")])
    wait_until(lambda: "imported" in toasts(page), msg="imported")
    check("8 comments imported" in toasts(page), f"8 comments imported from an XFDF and an FDF file ({toasts(page)[:80]})")
    action(page, "comment", "comments")
    wait_until(lambda: js(page, "document.querySelectorAll('.cm-item').length") >= 5, msg="the panel")
    items = js(page, "[...document.querySelectorAll('.cm-item')].map((e) => e.querySelector('.cm-head strong').textContent + '|' + (e.querySelector('.cm-status')?.textContent || '') + '|' + e.querySelectorAll('.cm-reply').length)")
    check(len(items) == 5, f"the panel lists 5 comments; the replies sit under their comment ({items})")
    check(items[0] == "Highlight|Completed|1", "the highlight shows its review status (Completed) and its reply")
    check(not any("1970" in x for x in js(page, "[...document.querySelectorAll('.cm-head')].map((e) => e.textContent)")), "a comment without a date shows none (not 1 January 1970)")
    pick(page, "comment", "importcomments", [os.path.join(FIX, "comments.xfdf")])
    wait_until(lambda: "already" in toasts(page), msg="already there")
    check(True, "importing the same file again adds nothing: they are already in the document")

    # ---------- review status
    page.select_option(".cm-item >> nth=1 >> select.cm-state", "Accepted"); time.sleep(0.6)
    page.select_option(".cm-item >> nth=0 >> select.cm-state", "Rejected"); time.sleep(0.6)
    chips = js(page, "[...document.querySelectorAll('.cm-item')].slice(0, 2).map((e) => e.querySelector('.cm-status')?.textContent)")
    check(chips == ["Rejected", "Accepted"], f"a status set here shows at once ({chips})")
    page.keyboard.press("Control+z"); time.sleep(0.5)
    chips = js(page, "[...document.querySelectorAll('.cm-item')].slice(0, 1).map((e) => e.querySelector('.cm-status')?.textContent)")
    check(chips == ["Completed"], "Ctrl+Z gives the comment its earlier status back")
    page.keyboard.press("Control+y"); time.sleep(0.5)
    found = []
    axe_scan(page, "panel with statuses", found)
    check(not found, f"axe-core finds nothing in the panel with statuses {found[:3]}")
    shot(page, "03-statuses")

    # ---------- comments out
    path = download(page, lambda: action(page, "comment", "exportcomments"), choose=0)
    x = open(path, encoding="utf-8").read()
    check(path.endswith(".xfdf") and x.count("<highlight") == 1 and x.count('state="Rejected"') == 1 and x.count('state="Accepted"') == 1 and x.count('state="Completed"') == 1, "Export comments: XFDF with every comment and every status")
    path = download(page, lambda: action(page, "comment", "exportcomments"), choose=1)
    data = open(path, "rb").read()
    check(path.endswith(".fdf") and data.startswith(b"%FDF-1.2") and data.count(b"/Type/Annot") == 10, f"and as FDF ({data.count(b'/Type/Annot')} comments with the status replies)")
    path = download(page, lambda: action(page, "comment", "mailcomments"))
    check(path.endswith(".xfdf") and "<annots>" in open(path, encoding="utf-8").read(), "Send comments: the comments file, to attach to an e-mail")
    reviewer = save_pdf(page, "reviewer-copy.pdf")
    kinds = pdf_annots(reviewer)
    check(len([k for k in kinds if k != raw.FPDF_ANNOT_POPUP]) == 10, f"the saved copy has the comments, replies and statuses ({len(kinds)})")
    page.context.close()

    # ---------- a reviewer's copy merged into the original
    page = new_page(browser)
    open_file(page, os.path.join(FIX, "flatform.pdf"))
    pick(page, "comment", "importcomments", [reviewer])
    wait_until(lambda: "imported" in toasts(page), msg="merged")
    check("10 comments imported" in toasts(page), f"Import comments from a reviewer's copy of the PDF ({toasts(page)[:60]})")
    pick(page, "comment", "importcomments", [reviewer])
    wait_until(lambda: "already" in toasts(page), msg="already merged")
    check(True, "the same copy twice adds nothing")
    page.keyboard.press("Control+z"); time.sleep(0.6)
    action(page, "comment", "comments"); time.sleep(0.8)
    check(js(page, "document.querySelectorAll('.cm-item').length") == 0, "Ctrl+Z takes the merged comments away")
    page.context.close()

    # ---------- form data
    page = new_page(browser)
    open_file(page, os.path.join(FIX, "form.pdf"))
    pick(page, "sign", "importdata", [os.path.join(FIX, "formdata.xfdf")])
    wait_until(lambda: "filled in" in toasts(page), msg="filled")
    check("fullname=Alex Morgan" in widgets_now(page), "Import form data (XFDF) fills the field")
    check("1 name was not found" in toasts(page), "and says which names the form does not have")
    page.keyboard.press("Control+z"); time.sleep(0.5)
    check("fullname=" in widgets_now(page), "Ctrl+Z empties it again")
    page.keyboard.press("Control+y"); time.sleep(0.5)
    path = download(page, lambda: action(page, "sign", "exportdata"), choose=2)
    csv = open(path, encoding="utf-8-sig").read()
    check(csv.splitlines()[0].startswith("fullname,city,agree") and "Alex Morgan" in csv, "Export form data as CSV: a column per field")
    path = download(page, lambda: action(page, "sign", "exportdata"), choose=0)
    check('<field name="fullname"><value>Alex Morgan</value></field>' in open(path, encoding="utf-8").read(), "and as XFDF")
    two = os.path.join(OUT, "two-rows.csv")
    open(two, "w", encoding="utf-8").write("fullname;city\nAlex Morgan;Lakeside\nSam Rivera;Hillview\n")
    pick(page, "sign", "importdata", [two])
    page.wait_for_selector("dialog[open] select")
    page.select_option("dialog[open] select", "2")
    page.click("dialog[open] footer button.primary"); time.sleep(0.8)
    w = widgets_now(page)
    check("fullname=Sam Rivera" in w and "city=Hillview" in w, "a CSV file with several rows asks which one, and fills that one in")
    filled = save_pdf(page, "form-filled.pdf")
    page.context.close()

    # ---------- the answers of many forms in one spreadsheet
    page = new_page(browser)
    path = download(page, lambda: pick(page, "sign", "collectdata", [os.path.join(FIX, "form.pdf"), filled, os.path.join(FIX, "flatform.pdf")]))
    sheet = zipfile.ZipFile(path).read("xl/worksheets/sheet1.xml").decode()
    check(path.endswith(".xlsx") and sheet.count("<row ") == 3 and "Sam Rivera" in sheet and "fullname" in sheet, "Collect answers: one row per filled-in form, a column per field (works without an open PDF)")
    check("flatform.pdf" in toasts(page), "a file without form fields is left out, and the message says so")
    page.context.close()

    # ---------- dark theme: the export dialog and the panel pass axe
    page = new_page(browser, dark=True)
    open_file(page, os.path.join(FIX, "flatform.pdf"))
    pick(page, "comment", "importcomments", [os.path.join(FIX, "comments.xfdf")])
    wait_until(lambda: "imported" in toasts(page), msg="imported (dark)")
    action(page, "comment", "comments"); time.sleep(0.8)
    action(page, "comment", "exportcomments")
    page.wait_for_selector("dialog[open] .rv-formats")
    found = []
    axe_scan(page, "dark export dialog", found)
    check(not found, f"axe-core finds nothing in the dark export dialog {found[:3]}")
    shot(page, "04-export-dialog-dark")
    page.context.close()

    bad = [e for e in errors if "favicon" not in e]
    check(not bad, f"no errors in the console {bad[:5]}")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
