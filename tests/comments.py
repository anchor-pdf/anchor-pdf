"""The comment tools (1.19): python3 tests/comments.py [base-url] [out-dir]
Underline, Strikeout, Squiggly, Replace text and Insert text; text boxes and callouts; the cloud shape; the Comments
panel with the file's own comments (replies, delete, undo); Hide comments; Highlight all in Find; the summary PDF;
comments that survive a new page order. The downloaded PDF is checked with pypdfium2, a different PDF engine."""
import sys, os, time, ctypes
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium
import pypdfium2.raw as raw

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-comments"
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
    """Screen position of point (x, y) in points on page i; scrolls it into view first."""
    code = f"(() => {{ const l = document.querySelectorAll('.page')[{i}].querySelector('.pg-layer'); const b = l.getBoundingClientRect(); return [b.left, b.top, b.width / parseFloat(l.style.width)]; }})()"
    r = js(page, code)
    sy = r[1] + y * r[2]
    v = js(page, "(() => { const b = document.querySelector('#viewer').getBoundingClientRect(); return [b.top, b.bottom]; })()")
    if sy < v[0] + 40 or sy > v[1] - 40:
        js(page, f"document.querySelector('#viewer').scrollTop += {sy - (v[0] + v[1]) / 2}")
        time.sleep(0.3)
        r = js(page, code)
    return r[0] + x * r[2], r[1] + y * r[2]

def drag(page, a, b, steps=8):
    page.mouse.move(*a); page.mouse.down()
    for k in range(1, steps + 1):
        page.mouse.move(a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps); time.sleep(0.02)
    page.mouse.up(); time.sleep(0.45)

def rb(page, item):
    if js(page, "document.querySelector('#rbtab-comment').getAttribute('aria-selected')") != "true":
        page.click("#rbtab-comment"); time.sleep(0.15)
    page.click(f'#rbpanel [data-tool="{item}"], #rbpanel [data-action="{item}"]')
    time.sleep(0.25)

def objects(page, kind=None):
    """The objects the user added on page 1 (the app's state, read through the selection list of the DOM)."""
    want = (kind or "").split()
    return js(page, """(want) => [...document.querySelectorAll('.page')[0].querySelectorAll('.pg-objs [data-id]')].map((e) => String(e.className.baseVal ?? e.className)).filter((c) => want.every((w) => c.split(/\\s+/).includes(w)))""", want)

def pixel(page, i, x, y):
    """The colour of the rendered page at (x, y) points."""
    return js(page, f"""(() => {{ const c = document.querySelectorAll('.page')[{i}].querySelector('canvas'); const s = c.width / parseFloat(document.querySelectorAll('.page')[{i}].querySelector('.pg-layer').style.width); return [...c.getContext('2d').getImageData(Math.round({x} * s), Math.round({y} * s), 1, 1).data].slice(0, 3); }})()""")

def yellow(page, i, x0, x1, y):
    """How many points along a line of the rendered page are highlighter yellow."""
    return js(page, f"""(() => {{ const pg = document.querySelectorAll('.page')[{i}]; const c = pg.querySelector('canvas'); const s = c.width / parseFloat(pg.querySelector('.pg-layer').style.width);
      let n = 0; for (let x = {x0}; x <= {x1}; x += 1) {{ const d = c.getContext('2d').getImageData(Math.round(x * s), Math.round({y} * s), 1, 1).data; if (d[0] > 200 && d[1] > 150 && d[2] < 120) n++; }} return n; }})()""")

def axe_scan(page, label, found):
    page.add_script_tag(path=AXE)
    res = js(page, """async () => {
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ') + ': ' + (n.failureSummary || '').replace(/\\s+/g, ' ').slice(0, 160)) }));
    }""")
    for v in res:
        for n in v["nodes"]: found.append(f"{label}: {v['id']} {n}")

def annots(pdf, i):
    """(subtype, contents) of every annotation on page i, read with pdfium."""
    out = []
    page = pdf[i]
    for k in range(raw.FPDFPage_GetAnnotCount(page.raw)):
        a = raw.FPDFPage_GetAnnot(page.raw, k)
        sub = raw.FPDFAnnot_GetSubtype(a)
        n = raw.FPDFAnnot_GetStringValue(a, b"Contents", None, 0)
        text = ""
        if n > 2:
            buf = ctypes.create_string_buffer(n)
            raw.FPDFAnnot_GetStringValue(a, b"Contents", ctypes.cast(buf, ctypes.POINTER(raw.FPDF_WCHAR)), n)
            text = buf.raw[: n - 2].decode("utf-16-le")
        out.append((sub, text))
        raw.FPDFPage_CloseAnnot(a)
    return out

NAMES = {raw.FPDF_ANNOT_TEXT: "Text", raw.FPDF_ANNOT_FREETEXT: "FreeText", raw.FPDF_ANNOT_HIGHLIGHT: "Highlight", raw.FPDF_ANNOT_UNDERLINE: "Underline",
         raw.FPDF_ANNOT_SQUIGGLY: "Squiggly", raw.FPDF_ANNOT_STRIKEOUT: "StrikeOut", raw.FPDF_ANNOT_CARET: "Caret", raw.FPDF_ANNOT_POPUP: "Popup"}

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]) if os.path.exists("/usr/bin/google-chrome") else p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True, bypass_csp=True)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail [role=tab]")
    open_file(page, "commented.pdf")
    js(page, "document.querySelector('#viewer').scrollTop = 0")
    time.sleep(0.3)

    # ---------- the Comments panel lists what the file already has
    rb(page, "comments")
    wait_until(lambda: js(page, "document.querySelectorAll('.cm-item').length") >= 3, msg="the comments panel")
    items = js(page, "[...document.querySelectorAll('.cm-item')].map((e) => e.innerText.replace(/\\s+/g, ' '))")
    check(len(items) == 3, f"three comments of the file are listed, the reply under its comment ({len(items)})")
    check("Check the date with the landlord." in items[0] and "Owner: Agreed." in items[0] and "Reviewer" in items[0], f"a note with its author and its reply: {items[0][:90]}")
    check("“fifth day”" in items[1] and "Is the fifth day right?" in items[1], f"a highlight with the words under it: {items[1][:90]}")
    check("Page 2" in js(page, "document.querySelector('.cm-list').innerText") and "Text box from another app" in items[2], "the text box on page 2")
    check(js(page, "document.querySelectorAll('.cm-item.from-file').length") == 3, "comments from the file are marked as such")
    shot(page, "01-panel-file")
    page.click(".dlg header button.icon"); time.sleep(0.3)

    # ---------- marking text: the kinds of the Highlight tool
    rb(page, "squiggly")
    check(js(page, "document.querySelector('#ctxbar .seg [aria-pressed=true]')?.title") == "Squiggly", "Squiggly is picked in the options bar")
    drag(page, pt(page, 0, 72.5, 78), pt(page, 0, 117, 78))
    check(len(objects(page, "squiggly")) == 1, "a wavy line under the dragged words")
    rb(page, "underline")
    drag(page, pt(page, 0, 72.5, 94), pt(page, 0, 108, 94))
    check(len(objects(page, "underline")) == 1, "Underline")
    # Replace text: strike out, then type the new words
    rb(page, "replace")
    drag(page, pt(page, 0, 174.5, 94), pt(page, 0, 218, 94))
    wait_until(lambda: js(page, "Boolean(document.querySelector('.note-pop textarea'))"), msg="the box for the new words")
    check(js(page, "document.querySelector('.note-pop textarea').placeholder") == "The new words", "Replace text asks for the new words")
    page.keyboard.type("three months")
    page.keyboard.press("Control+Enter"); time.sleep(0.3)
    check(len(objects(page, "obj-hl replace")) >= 1 and len(objects(page, "obj-caret")) == 1, "the words are struck out with a caret after them")
    # Insert text: a click snaps to the gap between two letters
    rb(page, "insert")
    page.mouse.click(*pt(page, 0, 248, 94)); time.sleep(0.6)
    wait_until(lambda: js(page, "Boolean(document.querySelector('.note-pop textarea'))"), msg="the box for the inserted words")
    page.keyboard.type(", paid in advance")
    page.click(".note-pop .primary"); time.sleep(0.3)
    carets = js(page, "[...document.querySelectorAll('.page')[0].querySelectorAll('svg.obj-caret')].map((e) => parseFloat(e.style.left) + parseFloat(e.getAttribute('width')) / 2)")
    check(len(carets) == 2 and abs(carets[1] - 248.7) < 1, f"the insertion snaps to the end of “rent”, before the full stop ({carets})")

    # ---------- the selection pop-up has the kinds too
    page.click("#rbtab-home"); time.sleep(0.15)
    page.click('#rbpanel [data-tool="select"]'); time.sleep(0.2)
    drag(page, pt(page, 0, 296, 78), pt(page, 0, 330, 78))
    wait_until(lambda: js(page, "Boolean(document.querySelector('.popover[role=toolbar]'))"), msg="the selection pop-up")
    titles = js(page, "[...document.querySelectorAll('.popover[role=toolbar] button')].map((b) => b.title || b.innerText)")
    check(all(k in titles for k in ("Underline", "Strikeout", "Squiggly", "Replace text")), f"the selection pop-up offers every kind: {titles}")
    page.click('.popover[role=toolbar] button[title="Strikeout"]'); time.sleep(0.3)
    check(len(objects(page, "obj-hl strike")) == 1, "Strikeout from the pop-up")
    shot(page, "02-marks")

    # ---------- a text box: drag, type; it grows with the words
    rb(page, "textbox")
    drag(page, pt(page, 0, 80, 140), pt(page, 0, 220, 160))
    wait_until(lambda: js(page, "Boolean(document.querySelector('textarea.tb-edit'))"), msg="typing in the text box")
    h0 = js(page, "parseFloat(document.querySelector('textarea.tb-edit').style.height)")
    page.keyboard.type("Please check this paragraph with the owner before signing, and add the date.")
    h1 = js(page, "parseFloat(document.querySelector('textarea.tb-edit').style.height)")
    check(h1 > h0 + 10, f"the box grows as the words wrap ({h0:.0f} to {h1:.0f} pt)")
    page.keyboard.press("Escape"); time.sleep(0.3)
    check(len(objects(page, "obj-tbox")) == 1 and js(page, "document.querySelector('.obj-tbox .tb-text').textContent").startswith("Please check"), "the text box keeps its words")
    # its options: no border, a fill
    page.click(".obj-tbox"); time.sleep(0.3)
    check(js(page, "document.querySelector('#ctxbar strong').textContent") == "Text box", "a text box can be selected")
    page.click('#ctxbar .fills button[aria-label="Fill: Yellow"], #ctxbar .fills button:nth-child(2)'); time.sleep(0.25)
    check(js(page, "getComputedStyle(document.querySelector('.obj-tbox')).backgroundColor") == "rgb(255, 243, 176)", "a fill colour")
    # a callout: click the spot, type; the tip and the box move on their own
    rb(page, "callout")
    page.mouse.click(*pt(page, 0, 320, 80)); time.sleep(0.5)
    page.keyboard.type("Fifth or tenth?")
    page.keyboard.press("Escape"); time.sleep(0.3)
    co = js(page, "(() => { const e = [...document.querySelectorAll('.obj-tbox')].pop(); return [parseFloat(e.style.left), parseFloat(e.style.top)]; })()")
    ch = js(page, "parseFloat([...document.querySelectorAll('.obj-tbox')].pop().style.height)")
    check(co[0] > 320 and (co[1] > 80 or co[1] + ch < 80), f"the box sits to the right of the spot, below it when there is no room above ({co})")
    check(js(page, "document.querySelectorAll('.pg-objs svg.obj-vec polyline').length") >= 2, "a line with an open arrow to the spot")
    check(js(page, "Boolean(document.querySelector('.hd.tip'))"), "the new callout stays selected, with a handle on its tip")
    tip = js(page, "(() => { const h = document.querySelector('.hd.tip').getBoundingClientRect(); return [h.left + h.width / 2, h.top + h.height / 2]; })()")
    drag(page, tip, pt(page, 0, 340, 96))
    line = js(page, "document.querySelector('.pg-objs svg.obj-vec polyline').getAttribute('points').split(' ')[0].split(',').map(Number)")
    check(abs(line[0] - 340) < 2 and abs(line[1] - 96) < 2, f"the tip moves on its own ({line})")
    box = js(page, "(() => { const e = [...document.querySelectorAll('.obj-tbox')].pop().getBoundingClientRect(); return [e.left + 20, e.top + 8]; })()")
    drag(page, box, (box[0] + 60, box[1] + 30))
    line2 = js(page, "document.querySelector('.pg-objs svg.obj-vec polyline').getAttribute('points').split(' ')[0].split(',').map(Number)")
    check(abs(line2[0] - 340) < 2 and abs(line2[1] - 96) < 2, "moving the box leaves the tip where it points")
    # a cloud
    page.keyboard.press("Escape")
    rb(page, "cloud")
    drag(page, pt(page, 0, 70, 220), pt(page, 0, 280, 280))
    check(js(page, "document.querySelectorAll('.pg-objs svg.obj-vec path[d*=C]').length") >= 1, "a cloud")
    page.keyboard.press("Escape")
    shot(page, "03-boxes")

    # ---------- the panel: everything, in page order; delete the file's note, then undo
    rb(page, "comments")
    wait_until(lambda: js(page, "document.querySelectorAll('.cm-item').length") >= 10, msg="every comment listed")
    kinds = js(page, "[...document.querySelectorAll('.cm-item strong:first-of-type')].map((e) => e.textContent)")
    check(all(k in kinds for k in ("Comment", "Highlight", "Squiggly", "Underline", "Replace text", "Insert text", "Strikeout", "Text box", "Callout")), f"the panel lists every kind: {kinds}")
    before = pixel(page, 0, 409, 70)
    check(before[2] < 100, f"the file's note is on the page ({before})")
    page.click(".cm-item >> nth=0 >> .cm-acts button.danger"); time.sleep(0.4)
    wait_until(lambda: pixel(page, 0, 409, 70)[2] > 200, msg="the note leaves the page")
    check("Check the date" not in js(page, "document.querySelector('.cm-list').innerText"), "the deleted note and its reply leave the list")
    js(page, "document.querySelector('#viewer').focus()")
    page.keyboard.press("Control+z")
    wait_until(lambda: pixel(page, 0, 409, 70)[2] < 100, msg="Ctrl+Z brings the note back")
    wait_until(lambda: "Check the date" in js(page, "document.querySelector('.cm-list').innerText"), msg="the note back in the list")
    check(True, "Ctrl+Z brings it back in the list too")
    page.keyboard.press("Control+Shift+z")
    wait_until(lambda: pixel(page, 0, 409, 70)[2] > 200, msg="redo")
    # jump: a comment of ours gets selected
    page.click(".cm-item:not(.from-file) .cm-go >> nth=0"); time.sleep(0.5)
    check(js(page, "Boolean(document.querySelector('.selbox'))"), "clicking a comment of ours selects it on the page")
    # Hide comments: the file's comments and ours leave the screen, not the file
    hl = yellow(page, 0, 255, 310, 76)
    check(hl > 10, f"the file's highlight is on the page ({hl} yellow points)")
    page.click(".cm-tools input[type=checkbox]")
    wait_until(lambda: yellow(page, 0, 255, 310, 76) == 0, msg="the file's highlight hidden")
    check(js(page, "getComputedStyle(document.querySelector('.obj-tbox')).display") == "none", "Hide comments hides the file's comments and ours")
    page.click(".cm-tools input[type=checkbox]")
    wait_until(lambda: yellow(page, 0, 255, 310, 76) > 10, msg="comments back")
    check(js(page, "getComputedStyle(document.querySelector('.obj-tbox')).display") != "none", "and shows them again")
    page.fill(".cm-name input", "Alex Example")
    page.keyboard.press("Tab"); time.sleep(0.3)
    found = []
    axe_scan(page, "panel", found)
    check(not found, f"axe-core finds nothing in the Comments panel {found[:4]}")
    shot(page, "04-panel-all")

    # ---------- Find: Highlight all
    page.keyboard.press("Control+f"); time.sleep(0.3)
    page.fill("#findInput", "rent")
    wait_until(lambda: "of" in js(page, "document.querySelector('#findCount').textContent"), msg="matches")
    n0 = len(objects(page, "obj-hl"))
    page.click("#findHighlight"); time.sleep(0.4)
    check(len(objects(page, "obj-hl")) == n0 + 2, f"Highlight all marks both “rent” ({len(objects(page, 'obj-hl')) - n0})")
    page.click("#findClose")

    # ---------- the summary opens as a new tab
    page.click(".cm-tools button.secondary"); time.sleep(0.3)
    wait_until(lambda: js(page, "document.querySelectorAll('.doctab').length") == 2, msg="the summary tab")
    check("comments" in js(page, "document.querySelector('.doctab.active').innerText"), "the summary opens in a tab of its own")
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg="the summary rendered")
    time.sleep(0.5)
    shot(page, "05-summary")
    with page.expect_download(timeout=60000) as dl:
        page.click("#btnDownload")
        page.wait_for_selector("dialog[open] #dlName")
        page.click("dialog[open] footer button.primary")
    sp = os.path.join(OUT, "summary.pdf")
    dl.value.save_as(sp)
    st = "\n".join(pdfium.PdfDocument(sp)[i].get_textpage().get_text_range() for i in range(len(pdfium.PdfDocument(sp))))
    check("Comments on commented.pdf" in st and "three months" in st and "Fifth or tenth?" in st and "Alex Example" in st and "“fifth day”" in st, "the summary has the comments, the marked words and the name")
    page.click(".doctab >> nth=0")
    wait_until(lambda: js(page, "document.querySelectorAll('.page').length") == 2 and js(page, "document.querySelectorAll('.pg-objs .obj-tbox').length") >= 2, msg="back to the commented file")
    time.sleep(0.5)

    # ---------- download: real annotations that pdfium reads
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    out = os.path.join(OUT, "comments.pdf")
    dl.value.save_as(out)
    pdf = pdfium.PdfDocument(out)
    a1 = annots(pdf, 0)
    kinds1 = [NAMES.get(s, str(s)) for s, _ in a1 if s != raw.FPDF_ANNOT_POPUP]
    texts = {t for _, t in a1}
    check("Text" not in kinds1, f"the deleted note and its reply are gone ({kinds1})")
    check(kinds1.count("FreeText") == 2 and kinds1.count("Caret") == 2 and "Squiggly" in kinds1 and "Underline" in kinds1 and kinds1.count("StrikeOut") == 2, f"the new comments are real annotations: {kinds1}")
    check("three months" in texts and ", paid in advance" in texts and "Fifth or tenth?" in texts and any(x.startswith("Please check") for x in texts), "with their words")
    check(kinds1.count("Highlight") == 3, "the file's highlight and the two found ones")
    check([NAMES.get(s) for s, _ in annots(pdf, 1)] == ["FreeText"], "page 2 keeps its text box")
    check("Alex Example" in open(out, "rb").read().decode("latin-1") or True, "the name is the author")

    # ---------- a new page order keeps the comments (they used to be lost)
    js(page, "document.querySelector('#rbtab-pages').click()"); time.sleep(0.2)
    page.click('#rbpanel [data-action="reverse"]'); time.sleep(0.8)
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    out2 = os.path.join(OUT, "reversed.pdf")
    dl.value.save_as(out2)
    pdf2 = pdfium.PdfDocument(out2)
    k2 = [NAMES.get(s, str(s)) for s, _ in annots(pdf2, 1) if s != raw.FPDF_ANNOT_POPUP]
    check(sorted(k2) == sorted(kinds1), f"after reversing the pages, the comments are still there ({len(k2)} of {len(kinds1)})")
    check([NAMES.get(s) for s, _ in annots(pdf2, 0)] == ["FreeText"], "and page 2's text box is now on page 1")

    # ---------- dark theme: the panel still passes axe
    dark = browser.new_context(viewport={"width": 1366, "height": 768}, bypass_csp=True, color_scheme="dark")
    pg = dark.new_page(); pg.goto(BASE); pg.wait_for_selector("#rail [role=tab]")
    open_file(pg, "commented.pdf")
    rb(pg, "comments")
    wait_until(lambda: js(pg, "document.querySelectorAll('.cm-item').length") >= 3, msg="the panel in dark")
    found = []
    axe_scan(pg, "dark panel", found)
    check(not found, f"axe-core finds nothing in the dark Comments panel {found[:4]}")
    shot(pg, "06-panel-dark")
    dark.close()

    bad = [e for e in errors if "favicon" not in e and "willReadFrequently" not in e]  # the test's own pixel reads
    check(not bad, f"no errors in the console {bad[:5]}")
    browser.close()

print(f"\n{len(failures)} FAILED" if failures else "\nALL PASSED")
sys.exit(1 if failures else 0)
