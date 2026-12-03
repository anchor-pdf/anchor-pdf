"""Making a fillable form (1.19): python3 tests/formfields.py [base-url] [out-dir]
Text field, check box, radio buttons, dropdown list, date field and signature field: placing them, names, the
Field properties panel, undo, Try the form (filling them in), and the saved file read with pypdfium2."""
import sys, os, time, ctypes
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
import pypdfium2.raw as raw

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-formfields"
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

def pt(page, i, x, y):
    code = f"(() => {{ const l = document.querySelectorAll('.page')[{i}].querySelector('.pg-layer'); const b = l.getBoundingClientRect(); return [b.left, b.top, b.width / parseFloat(l.style.width)]; }})()"
    r = js(page, code)
    sy = r[1] + y * r[2]
    v = js(page, "(() => { const b = document.querySelector('#viewer').getBoundingClientRect(); return [b.top, b.bottom]; })()")
    if sy < v[0] + 40 or sy > v[1] - 40:
        js(page, f"document.querySelector('#viewer').scrollTop += {sy - (v[0] + v[1]) / 2}")
        time.sleep(0.3)
        r = js(page, code)
    return r[0] + x * r[2], r[1] + y * r[2]

def place(page, action, x, y):
    page.click(f'#rbpanel [data-action="{action}"]')
    time.sleep(0.15)
    page.mouse.click(*pt(page, 0, x, y))
    time.sleep(0.35)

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

def wstr(fn, *args):
    n = fn(*args, None, 0)
    if n <= 2: return ""
    buf = ctypes.create_string_buffer(n)
    fn(*args, ctypes.cast(buf, ctypes.POINTER(raw.FPDF_WCHAR)), n)
    return buf.raw[: n - 2].decode("utf-16-le")

def fields(path):
    """(type, name, value, checked, flags) of every form field on page 1, read with pdfium."""
    pdf = pdfium.PdfDocument(path)
    pdf.init_forms()
    form = pdf.formenv.raw
    page = pdf[0]
    out = []
    for k in range(raw.FPDFPage_GetAnnotCount(page.raw)):
        a = raw.FPDFPage_GetAnnot(page.raw, k)
        if raw.FPDFAnnot_GetSubtype(a) == raw.FPDF_ANNOT_WIDGET:
            kind = raw.FPDFAnnot_GetFormFieldType(form, a)
            opts = []
            if kind == raw.FPDF_FORMFIELD_COMBOBOX:
                for i in range(raw.FPDFAnnot_GetOptionCount(form, a)):
                    n = raw.FPDFAnnot_GetOptionLabel(form, a, i, None, 0)
                    buf = ctypes.create_string_buffer(n)
                    raw.FPDFAnnot_GetOptionLabel(form, a, i, ctypes.cast(buf, ctypes.POINTER(raw.FPDF_WCHAR)), n)
                    opts.append(buf.raw[: n - 2].decode("utf-16-le"))
            out.append((kind, wstr(raw.FPDFAnnot_GetFormFieldName, form, a), wstr(raw.FPDFAnnot_GetFormFieldValue, form, a),
                        bool(raw.FPDFAnnot_IsChecked(form, a)), raw.FPDFAnnot_GetFormFieldFlags(form, a), opts))
        raw.FPDFPage_CloseAnnot(a)
    return out

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]) if os.path.exists("/usr/bin/google-chrome") else p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True, bypass_csp=True)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail [role=tab]")
    open_file(page, "sample.pdf")
    page.click("#rbtab-sign"); time.sleep(0.2)

    # ---------- placing every kind
    place(page, "ftext", 100, 300)
    check(js(page, "document.querySelector('#ctxbar strong').textContent") == "Text field", "a text field is placed and selected")
    name = js(page, "document.querySelector('#ctxbar input[type=text]').value")
    check(name == "Text1", f"it gets a name of its own ({name})")
    page.fill("#ctxbar input[type=text]", "full_name")
    page.keyboard.press("Enter"); time.sleep(0.3)
    check(js(page, "document.querySelector('.obj-field .f-name').textContent") == "full_name", "renaming shows on the page")
    place(page, "fcheck", 100, 340)
    place(page, "fradio", 100, 370)
    place(page, "fradio", 160, 370)
    radios = js(page, "[...document.querySelectorAll('.obj-field.f-radio')].map((e) => e.title)")
    check(len(radios) == 2 and radios[0].endswith("Group1 = Choice1") and radios[1].endswith("Group1 = Choice2"), f"two radio buttons in one group, each with its own value {radios}")
    place(page, "fchoice", 100, 400)
    place(page, "fdate", 300, 400)
    place(page, "fsign", 100, 450)
    check(js(page, "document.querySelectorAll('.obj-field').length") == 7, "seven fields on the page")
    js(page, "document.querySelector('#viewer').focus()")
    page.keyboard.press("Control+z"); time.sleep(0.3)
    check(js(page, "document.querySelectorAll('.obj-field').length") == 6, "Ctrl+Z takes the last one away")
    page.keyboard.press("Control+Shift+z"); time.sleep(0.3)
    check(js(page, "document.querySelectorAll('.obj-field').length") == 7, "Ctrl+Shift+Z puts it back")
    shot(page, "01-fields")

    # ---------- Field properties
    page.click(".obj-field.f-choice"); time.sleep(0.3)
    page.click("#ctxbar button.secondary"); time.sleep(0.4)
    check(js(page, "document.querySelector('#sidepanel h2').textContent") == "Dropdown list", "the properties panel of the dropdown list")
    page.fill("#sidepanel textarea", "Belgium\nTürkiye\nRomania")
    page.keyboard.press("Tab"); time.sleep(0.2)
    page.click("#sidepanel label.check >> text=Required"); time.sleep(0.2)
    found = []
    axe_scan(page, "field properties", found)
    check(not found, f"axe-core finds nothing in Field properties {found[:4]}")
    shot(page, "02-properties")
    page.click(".obj-field.f-text"); time.sleep(0.3)
    page.click("#ctxbar button.secondary"); time.sleep(0.4)
    page.fill("#sidepanel input[placeholder]", "Your full name")
    page.keyboard.press("Tab"); time.sleep(0.2)

    # ---------- the saved file: real form fields
    out = download(page, "form.pdf")
    f = fields(out)
    types = sorted(x[0] for x in f)
    check(types == sorted([raw.FPDF_FORMFIELD_TEXTFIELD, raw.FPDF_FORMFIELD_CHECKBOX, raw.FPDF_FORMFIELD_RADIOBUTTON, raw.FPDF_FORMFIELD_RADIOBUTTON, raw.FPDF_FORMFIELD_COMBOBOX, raw.FPDF_FORMFIELD_TEXTFIELD, raw.FPDF_FORMFIELD_SIGNATURE]), f"pdfium reads seven form fields of the right kinds ({types})")
    names = {x[1] for x in f}
    check({"full_name", "Check1", "Group1", "Dropdown1", "Date1", "Signature1"} <= names, f"with their names {sorted(names)}")
    combo = next(x for x in f if x[1] == "Dropdown1")
    check(combo[4] & 2, "the dropdown list is required")
    check(combo[5] == ["Belgium", "Türkiye", "Romania"], f"its choices {combo[5]}")
    raw_bytes = open(out, "rb").read()
    check(b"AFDate_FormatEx" in raw_bytes and b"Your full name" in raw_bytes, "the date field checks dates and the text field has its description")

    # ---------- Try the form: a new tab where the fields can be filled in
    page.click('#rbpanel [data-tool="fields"]'); time.sleep(0.3)
    page.click('#ctxbar button.secondary >> text=Try the form'); time.sleep(0.5)
    wait_until(lambda: js(page, "document.querySelectorAll('.doctab').length") == 2, msg="the form tab")
    wait_until(lambda: js(page, "document.querySelectorAll('.pg-forms .field').length") >= 6, msg="fillable fields (all but the signature field)")
    check(js(page, "document.querySelector('.pg-forms .field').getAttribute('aria-label')") == "Your full name", "screen readers hear the field's description")
    shot(page, "03-try")
    inp = ".pg-forms input.field[type=text] >> nth=0"
    page.fill(inp, "Alex Example")
    page.keyboard.press("Tab"); time.sleep(0.4)
    out2 = download(page, "filled.pdf")
    f2 = fields(out2)
    check(any(x[1] == "full_name" and x[2] == "Alex Example" for x in f2), "a field made here is filled in and saved")
    ctx.close()

    bad = [e for e in errors if "favicon" not in e]
    check(not bad, f"no errors in the console {bad[:5]}")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
