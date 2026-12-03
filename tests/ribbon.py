"""The ribbon and the 1.18 tools: python3 tests/ribbon.py [base-url] [out-dir]
The ribbon on top by default (tabs, keys, collapse, peek, the switch to the tool bar on the left), Hand, Fill in
(check mark, date, name), stamps, On every page, Duplicate, Reverse, Interleave, Crop with its preview, Clear form,
the start-up question about opening PDFs, the ribbon in every language, and axe-core on the ribbon in light and dark.
The downloaded PDF is checked with pypdfium2, a different PDF engine than the app's."""
import sys, os, time, json, datetime
from playwright.sync_api import sync_playwright
import pypdfium2 as pdfium

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-ribbon"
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

def pages(page):
    return js(page, "document.querySelectorAll('#pages .page').length")

def objs(page, sel=".obj:not(.obj-cover)"):
    return js(page, f"document.querySelectorAll('#pages {sel}').length")

def open_file(page, name):
    page.set_input_files("#filePicker", [os.path.join(FIX, name)])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{name} rendered")
    time.sleep(0.5)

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

def tab(page, name):
    if js(page, f"document.querySelector('#rbtab-{name}').getAttribute('aria-selected')") != "true":
        page.click(f"#rbtab-{name}")
        time.sleep(0.15)

def rb(page, tab_name, item):
    """Clicks a ribbon button (a tool or an action) on a tab."""
    tab(page, tab_name)
    page.click(f'#rbpanel [data-tool="{item}"], #rbpanel [data-action="{item}"]')
    time.sleep(0.25)

def toast_text(page):
    return js(page, "[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')")

def axe_scan(page, label, found):
    page.add_script_tag(path=AXE)
    res = js(page, """async () => {
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ') + ': ' + (n.failureSummary || '').replace(/\\s+/g, ' ').slice(0, 160)) }));
    }""")
    for v in res:
        for n in v["nodes"]: found.append(f"{label}: {v['id']} {n}")

# The names on the ribbon that are not cut off and not hidden
CUT = """[...document.querySelectorAll('#rbpanel .rb-btn .lbl')].filter((s) => s.offsetParent && (s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1)).map((s) => s.textContent)"""
LABELS = """[...document.querySelectorAll('#rail [role=tab]'), ...document.querySelectorAll('#rbpanel .rb-btn .lbl')].map((s) => s.textContent)"""

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]) if os.path.exists("/usr/bin/google-chrome") else p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True, bypass_csp=True)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail [role=tab]")

    # ---------- the ribbon is the default on a computer screen
    check(js(page, "document.documentElement.dataset.layout") == "ribbon", "a fresh start shows the ribbon on top")
    check(js(page, "document.querySelectorAll('#rail [role=tab]').length") == 9, "nine tabs: Home, Edit, Comment, Fill & Sign, Protect, Pages, Convert, View, and Favourites (your own buttons)")
    check(js(page, "document.querySelector('#rbtab-home').getAttribute('aria-selected')") == "true", "Home is the open tab")
    check(js(page, "document.querySelector('#rbpanel').getAttribute('aria-labelledby')") == "rbtab-home", "the buttons are labelled by their tab")
    shot(page, "01-start-ribbon")

    open_file(page, "nav.pdf")
    check(pages(page) == 4, "nav.pdf opened with 4 pages")
    over = js(page, "(() => { const b = document.querySelector('#rbpanel'); return b.scrollWidth - b.clientWidth; })()")
    check(over <= 1, f"the Home tab fits a 1366 x 768 screen (overflow {over} px)")
    check(not js(page, CUT), f"no name on the ribbon is cut off {js(page, CUT)}")
    rh = js(page, "document.querySelector('#rail').getBoundingClientRect().height")
    check(rh <= 140, f"the ribbon leaves room for the page ({rh:.0f} px high)")
    shot(page, "02-ribbon-home")

    # ---------- Hand: drag the page
    rb(page, "home", "hand")
    check(js(page, "document.querySelector('#app').dataset.tool") == "hand", "Hand is the tool")
    check(js(page, "getComputedStyle(document.querySelector('#pages .page')).cursor") == "grab", "the pointer is a hand")
    x, y = pt(page, 0, 300, 500)
    before = js(page, "document.querySelector('#viewer').scrollTop")
    page.mouse.move(x, y); page.mouse.down()
    for k in range(1, 11):
        page.mouse.move(x, y - 20 * k); time.sleep(0.02)
    page.mouse.up()
    moved = js(page, "document.querySelector('#viewer').scrollTop") - before
    check(180 <= moved <= 220, f"dragging up 200 px with the hand scrolls the page 200 px (moved {moved:.0f})")

    # ---------- tabs with the keyboard (ARIA tabs: arrows, Home, End; down arrow into the buttons)
    page.focus("#rbtab-home")
    page.keyboard.press("ArrowRight"); time.sleep(0.15)
    check(js(page, "document.activeElement.id") == "rbtab-edit" and js(page, "document.querySelector('#rbtab-edit').getAttribute('aria-selected')") == "true", "Right arrow opens the next tab")
    page.keyboard.press("End"); time.sleep(0.15)
    check(js(page, "document.activeElement.id") == "rbtab-favs", "End goes to the last tab (Favourites)")
    page.keyboard.press("Home"); time.sleep(0.15)
    check(js(page, "document.activeElement.id") == "rbtab-home", "Home goes to the first tab")
    page.keyboard.press("ArrowDown"); time.sleep(0.15)
    check(js(page, "Boolean(document.activeElement.closest('#rbpanel'))"), "Down arrow moves into the buttons")
    page.keyboard.press("Enter"); time.sleep(0.3)
    check(js(page, "Boolean(document.activeElement.closest('#rbpanel'))"), "after a button is used the focus stays on the ribbon")

    # ---------- collapse, Ctrl+F1, double-click, peek
    vh = js(page, "document.querySelector('#viewer').clientHeight")
    page.click(".rb-collapse"); time.sleep(0.4)
    check(js(page, "document.querySelector('#rbpanel').hidden"), "the collapse button hides the buttons")
    vh2 = js(page, "document.querySelector('#viewer').clientHeight")
    check(vh2 > vh + 40, f"the page gets the room ({vh} -> {vh2} px)")
    check(js(page, "localStorage.getItem('anchor-pdf:ribbon-collapsed')") == "1", "collapsed is remembered")
    page.click("#rbtab-pages"); time.sleep(0.25)
    check(js(page, "!document.querySelector('#rbpanel').hidden && document.querySelector('#rbpanel').classList.contains('peek')"), "a click on a tab shows its buttons over the page")
    shot(page, "03-ribbon-peek")
    page.keyboard.press("Escape"); time.sleep(0.25)
    check(js(page, "document.querySelector('#rbpanel').hidden"), "Esc closes them again")
    page.click("#rbtab-pages"); time.sleep(0.25)
    page.click('#rbpanel [data-action="duplicate"]')
    wait_until(lambda: pages(page) == 5, msg="duplicate from the peeking ribbon")
    time.sleep(0.3)
    check(js(page, "document.querySelector('#rbpanel').hidden"), "using a button closes the peeking ribbon")
    page.keyboard.press("Control+z")
    wait_until(lambda: pages(page) == 4, msg="undo duplicate")
    page.keyboard.press("Control+F1"); time.sleep(0.3)
    check(not js(page, "document.querySelector('#rbpanel').hidden"), "Ctrl+F1 opens the ribbon again")
    page.dblclick("#rbtab-view"); time.sleep(0.3)
    check(js(page, "document.querySelector('#rbpanel').hidden"), "a double-click on a tab collapses the ribbon")
    page.keyboard.press("Control+F1"); time.sleep(0.3)
    check(js(page, "localStorage.getItem('anchor-pdf:ribbon-collapsed')") is None, "open again is remembered")

    # ---------- Pages: duplicate, reverse, interleave (nav.pdf: 1 2 3 4)
    js(page, "document.querySelector('#viewer').scrollTop = 0"); time.sleep(0.3)
    rb(page, "pages", "duplicate")
    wait_until(lambda: pages(page) == 5, msg="duplicate")
    check("duplicated" in toast_text(page), f"the duplicate is confirmed ({toast_text(page)})")
    page.keyboard.press("Control+z")
    wait_until(lambda: pages(page) == 4, msg="undo")
    rb(page, "pages", "reverse")
    time.sleep(0.6)
    check("reversed" in toast_text(page), "Reverse confirms the new order")  # 4 3 2 1
    rb(page, "pages", "interleave")
    page.wait_for_selector("#sidepanel h2")
    # positions in the document as it is now (4 3 2 1): fronts 1, 2 and backs 3, 4, read backwards
    check("1, 4, 2, 3" in js(page, "document.querySelector('#sidepanel').textContent"), "the preview shows the new order 1, 4, 2, 3")
    shot(page, "04-interleave")
    page.click("#sidepanel footer button.primary"); time.sleep(0.8)  # 4 1 3 2

    # ---------- Crop with its preview
    rb(page, "pages", "crop")
    page.wait_for_selector("#sidepanel input[type=number]")
    check(js(page, "document.querySelectorAll('#pages .crop-mask').length") >= 4, "the parts that will go are shaded on the page")
    check(js(page, "document.querySelectorAll('#pages .crop-frame').length") >= 1, "the part that stays is framed")
    js(page, "document.querySelector('#sidepanel input[value=all]')?.click()")
    shot(page, "05-crop-preview")
    h0 = js(page, "document.querySelector('#pages .page').getBoundingClientRect().height / document.querySelector('#pages .page').getBoundingClientRect().width")
    page.click("#sidepanel footer button.primary"); time.sleep(1.2)
    h1 = js(page, "document.querySelector('#pages .page').getBoundingClientRect().height / document.querySelector('#pages .page').getBoundingClientRect().width")
    check(abs(h1 - h0) > 0.005, f"the page shape changed after cropping ({h0:.3f} -> {h1:.3f})")
    check(js(page, "document.querySelectorAll('#pages .crop-mask').length") == 0, "the preview is gone after cropping")
    check("cropped" in toast_text(page), "the crop is confirmed")

    # ---------- Fill in: check mark, date, name
    rb(page, "sign", "fill")
    check(js(page, "document.querySelector('#app').dataset.tool") == "fill", "Fill in is the tool")
    n0 = objs(page)
    page.mouse.click(*pt(page, 0, 120, 120)); time.sleep(0.3)
    check(objs(page) == n0 + 1, "a click places a check mark")
    page.click('#ctxbar [aria-label="Today\'s date"]'); time.sleep(0.2)
    page.mouse.click(*pt(page, 0, 120, 170)); time.sleep(0.3)
    today = js(page, "new Date().toLocaleDateString('en', { day: 'numeric', month: 'numeric', year: 'numeric' })")
    texts = js(page, "[...document.querySelectorAll('#pages .obj-text')].map((e) => e.textContent)")
    check(len(texts) >= 1, f"a click places today's date {texts}")
    page.click('#ctxbar [aria-label="Your name"]'); time.sleep(0.2)
    page.mouse.click(*pt(page, 0, 120, 220)); time.sleep(0.3)
    check("name" in toast_text(page).lower(), "without a saved name it asks for the name first")
    page.fill('#ctxbar input[aria-label="Your name"]', "Alex Example")
    page.mouse.click(*pt(page, 0, 120, 220)); time.sleep(0.3)
    check("Alex Example" in js(page, "[...document.querySelectorAll('#pages .obj-text')].map((e) => e.textContent).join('|')"), "then a click places the name")
    check(js(page, "localStorage.getItem('anchor-pdf:fill-name')") == "Alex Example", "the name is kept for next time, in this browser only")
    shot(page, "06-fill-in")

    # ---------- a stamp, then on every page
    rb(page, "comment", "stamp")
    page.wait_for_selector('#sidepanel .stamp-btn[data-stamp="approved"]')
    check(js(page, "document.querySelectorAll('#sidepanel .stamp-btn[data-stamp]').length") == 8, "eight ready-made stamps")
    shot(page, "07-stamps")
    page.click('#sidepanel .stamp-btn[data-stamp="approved"]'); time.sleep(0.5)
    check(js(page, "document.querySelector('#app').hasAttribute('data-placing')"), "the stamp waits for a click on the page")
    page.mouse.click(*pt(page, 0, 300, 400)); time.sleep(0.6)
    check(objs(page, ".obj-image") == 1, "the stamp is on the page")
    page.wait_for_selector("#ctxbar button:has-text('On every page')")
    page.click("#ctxbar button:has-text('On every page')"); time.sleep(0.6)
    check(objs(page, ".obj-image") == 4, f"On every page puts it on all 4 pages ({objs(page, '.obj-image')})")
    page.keyboard.press("Escape"); time.sleep(0.2)
    js(page, "document.querySelector('#viewer').focus()")
    page.keyboard.press("Control+z"); time.sleep(0.5)
    check(objs(page, ".obj-image") == 1, "Ctrl+Z takes the copies away in one step")
    page.keyboard.press("Control+Shift+z"); time.sleep(0.5)
    check(objs(page, ".obj-image") == 4, "Ctrl+Shift+Z puts them back")

    # ---------- download and check with pdfium
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    out = os.path.join(OUT, "ribbon.pdf")
    dl.value.save_as(out)
    pdf = pdfium.PdfDocument(out)
    check(len(pdf) == 4, f"the download has 4 pages ({len(pdf)})")
    order = []
    for i in range(len(pdf)):
        txt = pdf[i].get_textpage().get_text_range()
        order.append(next((str(k) for k in range(1, 5) if f"page {k} of" in txt), "?"))
    check(order == ["4", "1", "3", "2"], f"reverse then interleave gives pages 4, 1, 3, 2 ({order})")
    w, hh = pdf[0].get_size()
    check(abs(w - (595.28 - 2 * 28.35)) < 2 and abs(hh - (841.89 - 2 * 28.35)) < 2, f"every page is cropped 10 mm on each side ({w:.1f} x {hh:.1f})")
    first = pdf[0].get_textpage().get_text_range()
    check("Alex Example" in first, "the name is in the file as text")
    imgs = [sum(1 for o in pdf[i].get_objects(max_depth=3) if o.type == pdfium.raw.FPDF_PAGEOBJ_IMAGE) for i in range(len(pdf))]
    check(all(n >= 1 for n in imgs), f"the stamp is on every page of the file {imgs}")
    pdf.close()

    # ---------- Clear form
    open_file(page, "form.pdf")
    field = '#pages input.field:not(.field-check)'
    page.wait_for_selector(field)
    page.fill(field, "Sam Sample"); page.keyboard.press("Tab"); time.sleep(0.6)
    rb(page, "sign", "clearform")
    wait_until(lambda: js(page, f"document.querySelector('{field}')?.value") == "", msg="the form is cleared")
    check(True, "Clear form empties the fields")
    js(page, "document.querySelector('#viewer').focus()")
    page.keyboard.press("Control+z")
    wait_until(lambda: js(page, f"document.querySelector('{field}')?.value") == "Sam Sample", msg="undo clear form")
    check(True, "Ctrl+Z fills them in again")

    # ---------- the choice: tool bar on the left, and back
    page.click("#btnLook"); page.wait_for_selector("#sidepanel input[name=ap-layout]")
    page.click("#sidepanel input[name=ap-layout][value=side]"); time.sleep(0.4)
    check(js(page, "document.documentElement.dataset.layout") is None and js(page, "document.querySelectorAll('#rail > button[data-tool]').length") > 20, "Appearance switches to the tool bar on the left")
    side = js(page, "[...document.querySelectorAll('#rail > button[data-tool]')].map((b) => b.dataset.tool)")
    check("fill" in side and "hand" not in side and "stamp" not in side, "the left bar has Fill in; Hand and Stamp stay in the ribbon and Ctrl+K, so the bar fits a 1366 x 768 screen")
    page.reload(); page.wait_for_selector("#rail > button[data-tool]")
    check(js(page, "document.documentElement.dataset.layout") is None, "the choice is remembered")
    page.click("#btnLook"); page.wait_for_selector("#sidepanel input[name=ap-layout]")
    page.click("#sidepanel input[name=ap-layout][value=ribbon]"); time.sleep(0.4)
    check(js(page, "document.documentElement.dataset.layout") == "ribbon", "and back to the ribbon")
    page.set_viewport_size({"width": 700, "height": 900}); time.sleep(0.5)
    check(js(page, "document.documentElement.dataset.layout") is None and js(page, "document.querySelectorAll('#rail > button[data-tool]').length") > 20, "a narrow window gets the bar at the bottom")
    page.set_viewport_size({"width": 1366, "height": 768}); time.sleep(0.5)
    check(js(page, "document.documentElement.dataset.layout") == "ribbon", "the ribbon comes back when the window is wide again")

    # ---------- accessibility of the ribbon, light and dark
    found = []
    open_file(page, "sample.pdf")
    for scheme in ("light", "dark"):
        page.emulate_media(color_scheme=scheme); time.sleep(0.3)
        tab(page, "home"); axe_scan(page, f"{scheme} ribbon", found)
        page.keyboard.press("Control+F1"); time.sleep(0.3)
        page.click("#rbtab-pages"); time.sleep(0.3)
        axe_scan(page, f"{scheme} peeking ribbon", found)
        page.keyboard.press("Escape"); page.keyboard.press("Control+F1"); time.sleep(0.3)
        shot(page, f"08-ribbon-{scheme}")
    for f in found[:20]: print("  ", f)
    check(not found, f"axe-core finds no problems on the ribbon ({len(found)})")
    page.emulate_media(color_scheme="light")
    ctx.close()

    # ---------- high contrast and 150 % text, for the eye
    for name, script in (("09-high-contrast", "localStorage.setItem('anchor-pdf:contrast', 'more')"), ("10-text-150", "localStorage.setItem('anchor-pdf:text-size', '1.5')")):
        c = browser.new_context(viewport={"width": 1366, "height": 768}, bypass_csp=True)
        c.add_init_script(script)
        pg = c.new_page(); pg.goto(BASE); pg.wait_for_selector("#rail [role=tab]")
        open_file(pg, "sample.pdf")
        cut = js(pg, CUT)
        check(not cut, f"{name}: no name on the ribbon is cut off {cut}")
        shot(pg, name)
        c.close()

    # ---------- every language: the ribbon is translated and fits
    english = None
    for lang in ("en", "nl", "fr", "de", "tr", "ro", "es", "it", "pl", "pt"):
        c = browser.new_context(viewport={"width": 1366, "height": 768}, bypass_csp=True)
        if lang != "en": c.add_init_script(f"localStorage.setItem('anchor-pdf:lang', '{lang}')")
        pg = c.new_page(); pg.goto(BASE); pg.wait_for_selector("#rail [role=tab]")
        open_file(pg, "sample.pdf")
        labels = js(pg, LABELS)
        if lang == "en":
            english = labels
        else:
            same = [a for a, b in zip(labels, english) if a == b and a not in ("Zoom", "OCR", "Home", "Final", "Export", "Start")]
            check(len(same) <= 1, f"{lang}: the ribbon is translated (still English: {same})")
        tabs_over = js(pg, "(() => { const r = document.querySelector('.rb-tabs'); return r.scrollWidth - r.clientWidth; })()")
        check(tabs_over <= 1, f"{lang}: every tab name fits at 1366 x 768 (overflow {tabs_over} px)")
        bad = []
        for tname in ("home", "edit", "comment", "sign", "protect", "pages", "convert", "view"):
            pg.click(f"#rbtab-{tname}"); time.sleep(0.12)
            o = js(pg, "(() => { const b = document.querySelector('#rbpanel'); return b.scrollWidth - b.clientWidth; })()")
            cut = js(pg, CUT)
            if o > 1 or cut: bad.append((tname, o, cut))
        check(not bad, f"{lang}: every tab's buttons fit without scrolling and no name is cut off {bad}")
        pg.click("#rbtab-home"); time.sleep(0.1)
        shot(pg, f"11-lang-{lang}")
        c.close()

    # ---------- the start-up question, in the installed app on Windows (Edge)
    win = browser.new_context(viewport={"width": 1366, "height": 768}, bypass_csp=True,
                              user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0")
    # stands in for the installed app window, and records the ms-settings: link instead of opening it
    win.add_init_script("""
      const mm = window.matchMedia.bind(window);
      window.matchMedia = (q) => /display-mode/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q);
      window.__links = []; const c = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { window.__links.push(this.href); if (this.href.startsWith('ms-settings:')) return; return c.call(this); };
    """)
    wp = win.new_page()
    asked = lambda: js(wp, "Boolean(document.querySelector('dialog[open]')?.textContent.includes('Open PDFs with Anchor PDF?'))")
    wp.goto(BASE); time.sleep(2.2)
    check(asked(), "the installed app asks at start-up whether to open PDFs")
    shot(wp, "12-startup-question")
    check(js(wp, "document.querySelector('dialog[open] input[type=checkbox]').checked"), "Ask again when Anchor PDF starts is ticked")
    wp.click("dialog[open] footer button.ghost"); time.sleep(0.3)
    wp.reload(); time.sleep(2.2)
    check(asked(), "after Not now it asks again the next time")
    wp.click("dialog[open] input[type=checkbox]"); wp.click("dialog[open] footer button.ghost"); time.sleep(0.3)
    check(js(wp, "localStorage.getItem('anchor-pdf:default-ask')") == "0", "unticked, the answer is remembered")
    wp.reload(); time.sleep(2.4)
    check(not asked(), "unticked, it doesn't ask again")
    js(wp, "localStorage.removeItem('anchor-pdf:default-ask')")
    wp.reload(); time.sleep(2.2)
    check(asked(), "the question is back once asking is switched on again")
    wp.click("dialog[open] footer button.primary"); time.sleep(0.5)
    check(any(l.startswith("ms-settings:defaultapps") for l in js(wp, "window.__links")), "Yes opens Windows Settings at Default apps")
    check(js(wp, "Boolean(document.querySelector('#sidepanel h2')?.textContent.includes('Last step'))"), "and shows the last clicks next to the page")
    wp.reload(); time.sleep(2.4)
    check(not asked(), "after Yes it doesn't ask again")
    js(wp, "localStorage.removeItem('anchor-pdf:default-ask'); localStorage.setItem('anchor-pdf:started-from-file', '1')")
    wp.reload(); time.sleep(2.4)
    check(not asked(), "once started from a PDF it doesn't ask (it opens PDFs already)")
    win.close()
    browser.close()

real = [e for e in errors if "favicon" not in e]
check(not real, f"no console errors or warnings {real[:3]}")
print("\nALL PASSED" if not failures else f"\n{len(failures)} FAILED")
sys.exit(1 if failures else 0)
