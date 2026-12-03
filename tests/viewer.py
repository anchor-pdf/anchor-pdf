"""Viewer test: python3 tests/viewer.py [base-url] [out-dir]
Checks that Anchor PDF works as a PDF viewer with every tool on screen: the start screen,
tools before a file is open, bookmarks, links, two pages, fit page, full screen reading,
page tools in the sidebar, printing, Open replacing the file, the drop zones, properties
and the side panel that keeps the page in view."""
import sys, os, time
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

def wait_until(fn, timeout=30, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn(): return True
        time.sleep(0.15)
    raise TimeoutError("timeout waiting for " + msg)

def js(page, code):
    return page.evaluate(code)

def pages(page):
    return js(page, "document.querySelectorAll('#pages .page').length")

def current(page):
    return int(js(page, "document.querySelector('#statusbar input').value")) - 1

def open_file(page, name):
    page.set_input_files("#filePicker", [os.path.join(FIX, name)])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{name} rendered")
    time.sleep(0.4)

def drop(page, name, x_frac):
    """Drops a fixture file on the window at x_frac of its width, as File Explorer would."""
    data = list(open(os.path.join(FIX, name), "rb").read())
    page.evaluate("""([bytes, name, xf]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
      const x = Math.round(window.innerWidth * xf), y = Math.round(window.innerHeight / 2);
      for (const type of ["dragenter", "dragover", "drop"]) {
        const target = document.elementFromPoint(x, y) || document.body;
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      }
    }""", [data, name, x_frac])

with sync_playwright() as p:
    browser = p.firefox.launch() if os.environ.get("BROWSER") == "firefox" else p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") and not harmless(m.text) else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE)
    page.wait_for_selector(".task")

    # ---- start screen: a viewer with its tools, waiting for a file
    check(page.is_visible("#rail") and page.is_visible("#welcome") and not page.is_visible("#statusbar"), "start screen shows the tool rail next to the open area")
    with page.expect_file_chooser() as fc:
        page.click('#rail button[data-tool="numbers"]')
    fc.value.set_files(os.path.join(FIX, "nav.pdf"))
    wait_until(lambda: pages(page) == 4, msg="nav.pdf opened")
    wait_until(lambda: page.is_visible("#sidepanel"), msg="page numbers panel after opening")
    check(page.inner_text("#sidepanel h2") == "Page numbers", "a tool clicked before opening asks for a file, then opens itself")
    check(js(page, "!document.querySelector('dialog[open]')") and page.is_visible("#viewer"), "the tool's settings sit beside the page, not over it")
    panel_left = js(page, "document.querySelector('#sidepanel').getBoundingClientRect().left")
    viewer_right = js(page, "document.querySelector('#viewer').getBoundingClientRect().right")
    check(viewer_right <= panel_left + 1, f"page area ends where the panel starts ({viewer_right:.0f} <= {panel_left:.0f})")
    page.keyboard.press("Escape")
    wait_until(lambda: not page.is_visible("#sidepanel"), msg="panel closed by Escape")
    check(True, "Escape closes the side panel")

    # ---- bookmarks
    wait_until(lambda: page.is_visible("#tabBookmarks"), msg="bookmarks tab")
    page.click("#tabBookmarks")
    items = js(page, "[...document.querySelectorAll('#outline .ol-item')].map(b => b.textContent)")
    check(items == ["Introduction", "Chapter 1", "Chapter 2", "Section 2.1"], f"bookmarks listed: {items}")
    page.click("#outline .ol-item:text-is('Chapter 2')")
    wait_until(lambda: current(page) == 2, msg="jump to chapter 2")
    check(True, "clicking a bookmark goes to its page (page 3)")
    page.click("#outline .ol-item:text-is('Section 2.1')")
    wait_until(lambda: current(page) == 3, msg="jump to section 2.1")
    check(True, "nested bookmark goes to page 4")
    page.screenshot(path=os.path.join(OUT, "viewer-bookmarks.png"))
    page.click("#tabPages")

    # ---- links
    page.click("#thumbs .thumb:nth-child(1)")
    wait_until(lambda: current(page) == 0, msg="back to page 1")
    wait_until(lambda: js(page, "document.querySelectorAll('.page:first-child .pg-link').length") == 2, msg="links drawn")
    ext = js(page, "(() => { const a = [...document.querySelectorAll('.page:first-child .pg-link')].find(a => a.target === '_blank'); return a && [a.href, a.rel]; })()")
    check(ext and ext[0] == "https://example.com/" and "noopener" in ext[1], f"web link opens in a new tab, safely: {ext}")
    page.click(".page:first-child .pg-link:not([target])")
    wait_until(lambda: current(page) == 2, msg="internal link followed")
    check(True, "a link inside the PDF jumps to its page (page 3)")

    # ---- two pages side by side, and Page Down moving by two
    page.click("#btnSpread")
    time.sleep(0.5)
    tops = js(page, "[...document.querySelectorAll('#pages .page')].slice(0, 2).map(p => Math.round(p.getBoundingClientRect().top))")
    check(js(page, "document.querySelector('#pages').classList.contains('spread')") and tops[0] == tops[1], f"two pages side by side (tops {tops})")
    js(page, "document.querySelector('#viewer').focus()")
    page.keyboard.press("Home"); time.sleep(0.4)
    page.keyboard.press("PageDown"); time.sleep(0.5)
    check(current(page) == 2, f"Page Down moves one pair of pages (now page {current(page) + 1})")
    page.click("#btnSpread"); time.sleep(0.4)
    check(not js(page, "document.querySelector('#pages').classList.contains('spread')"), "back to one page at a time")

    # ---- zoom: fit the whole page
    page.click("#statusbar .zoom-btn")
    page.click("#menu button:has-text('Fit the whole page')")
    time.sleep(0.5)
    fits = js(page, "(() => { const v = document.querySelector('#viewer').getBoundingClientRect(); const pg = document.querySelectorAll('#pages .page')[0].getBoundingClientRect(); return pg.height <= v.height && pg.width <= v.width; })()")
    check(fits, "Fit the whole page shows a full page in the window")

    # ---- full screen reading
    page.click("#btnReading")
    time.sleep(0.6)
    check(js(page, "document.querySelector('#app').classList.contains('reading')") and not page.is_visible("#rail") and page.is_visible("#readingBar"), "full screen reading hides the tools")
    page.keyboard.press("Home"); time.sleep(0.3)
    page.keyboard.press("ArrowRight"); time.sleep(0.5)
    check(current(page) == 1 and "2 / 4" in page.inner_text("#rdPage"), f"arrow key turns the page ({page.inner_text('#rdPage')})")
    page.screenshot(path=os.path.join(OUT, "viewer-reading.png"))
    page.keyboard.press("Escape"); time.sleep(0.5)
    check(not js(page, "document.querySelector('#app').classList.contains('reading')") and page.is_visible("#rail"), "Escape leaves full screen")

    # ---- page tools in the sidebar
    page.hover("#thumbs .thumb:nth-child(1)")
    page.click("#thumbs .thumb:nth-child(1) .thumb-tools button[aria-label^='Rotate right']")
    wait_until(lambda: js(page, "(() => { const p = document.querySelector('#pages .page'); return p.offsetWidth > p.offsetHeight; })()"), msg="page 1 landscape")
    check(True, "rotate button on a thumbnail turns that page")
    page.click("#thumbs .thumb:nth-child(2)", button="right")
    page.click("#menu button:has-text('Insert a blank page after')")
    wait_until(lambda: pages(page) == 5, msg="blank page inserted")
    check(js(page, "document.querySelectorAll('#thumbs .thumb').length") == 5, "right-click menu inserts a blank page")
    page.hover("#thumbs .thumb:nth-child(3)")
    page.click("#thumbs .thumb:nth-child(3) .thumb-tools button[aria-label^='Delete']")
    wait_until(lambda: pages(page) == 4, msg="blank page deleted")
    check(True, "delete button on a thumbnail removes that page")
    # drag the last thumbnail to the top
    before = js(page, "[...document.querySelectorAll('#pages .page')].map(p => p.dataset.key)")
    a = js(page, "(() => { const r = document.querySelectorAll('#thumbs .thumb')[3].getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")
    b = js(page, "(() => { const r = document.querySelectorAll('#thumbs .thumb')[0].getBoundingClientRect(); return [r.left + r.width / 2, r.top + 8]; })()")
    page.mouse.move(*a); page.mouse.down()
    for k in range(1, 16):
        page.mouse.move(a[0], a[1] + (b[1] - a[1]) * k / 15); time.sleep(0.02)
    page.mouse.up(); time.sleep(0.6)
    order = lambda: js(page, "[...document.querySelectorAll('#pages .page')].map(p => p.dataset.key)")
    after = order()
    check(after == [before[3]] + before[:3], "dragging the last thumbnail to the top moves that page first")
    js(page, "document.querySelector('#viewer').focus()")
    page.keyboard.press("Control+z"); time.sleep(0.4)
    check(order() == before, "undo puts the page back")
    page.keyboard.press("Control+y"); time.sleep(0.4)
    check(order() == after, "redo moves it again")

    # ---- printing: the pages that would go to the printer
    js(page, "window.print = () => { window.dispatchEvent(new Event('beforeprint')); window.__printed = document.querySelectorAll('#printArea img').length; }")
    page.click("#btnPrint")
    wait_until(lambda: js(page, "window.__printed || 0") > 0, timeout=60, msg="print prepared")
    check(js(page, "window.__printed") == 4, f"print prepares one image per page ({js(page, 'window.__printed')})")
    if os.environ.get("BROWSER") != "firefox":  # page.pdf() exists only in Chrome
        pdf_path = os.path.join(OUT, "printed.pdf")
        page.pdf(path=pdf_path, prefer_css_page_size=True)
        doc = pdfium.PdfDocument(pdf_path)
        sizes = [tuple(round(v) for v in doc[i].get_size()) for i in range(len(doc))]
        check(len(doc) == 4, f"printout has 4 pages ({len(doc)})")
        wide = js(page, "[...document.querySelectorAll('#pages .page')].map(p => p.offsetWidth > p.offsetHeight)")
        check([w > h for w, h in sizes] == wide and all(max(w, h) in (841, 842) and min(w, h) == 595 for w, h in sizes), f"each printed page has its own paper size and orientation: {sizes}")
        img = doc[2].render(scale=0.5).to_pil().convert("L")
        dark = sum(img.histogram()[:100])
        check(dark > 200, f"printed page shows the page content ({dark} dark pixels)")
    js(page, "window.dispatchEvent(new Event('afterprint'))")
    wait_until(lambda: js(page, "!document.querySelector('#printArea')"), msg="print area removed")
    check(True, "print images are removed after printing")

    # ---- properties
    page.click("#btnMenu")
    page.click("#menu button:has-text('Document properties')")
    page.wait_for_selector("#sidepanel dl")
    props = page.inner_text("#sidepanel dl")
    check("Navigation test" in props and "Anchor PDF tests" in props and "PDF 1." in props, "properties show title, author and PDF version")
    page.click("#sidepanel header button[aria-label='Close panel']")

    # ---- Open puts the other file in its own tab; the changed document waits untouched in its tab
    with page.expect_file_chooser() as fc:
        page.click("#btnOpen")
    fc.value.set_files(os.path.join(FIX, "sample.pdf"))
    wait_until(lambda: pages(page) == 3 and js(page, "document.querySelectorAll('#docName .doctab').length") == 2, msg="sample.pdf in a second tab")
    check(js(page, "document.querySelector('#docName .doctab.active .dt-name').textContent") == "sample", "Open shows the new file in a new tab (named without .pdf)")
    check(js(page, "Boolean(document.querySelector('#docName .doctab:not(.active) .dt-dirty'))"), "the first tab shows it has changes not saved yet")
    page.click("#docName .doctab:not(.active)")
    wait_until(lambda: pages(page) == 4, msg="back to nav.pdf")
    check(js(page, "!document.querySelector('#btnUndo').disabled"), "switching back keeps that document's own undo history")
    page.keyboard.press("Control+Tab")
    wait_until(lambda: pages(page) == 3, msg="Ctrl+Tab to sample.pdf")
    check(True, "Ctrl+Tab goes to the next tab")
    check(js(page, "document.querySelector('#btnUndo').disabled"), "the other document has its own (empty) undo history")
    page.hover("#docName .doctab.active")
    page.click("#docName .doctab.active .dt-close")
    wait_until(lambda: pages(page) == 4 and js(page, "document.querySelectorAll('#docName .doctab').length") == 1, msg="tab closed")
    check(True, "closing an unchanged tab shows the other document again")

    # ---- drop zones: right half adds, left half opens in a new tab
    drop(page, "second.pdf", 0.8)
    wait_until(lambda: pages(page) == 6, msg="dropped file added")
    check(True, "dropping on the right adds the pages (4 + 2)")
    drop(page, "nav.pdf", 0.2)
    wait_until(lambda: pages(page) == 4 and js(page, "document.querySelectorAll('#docName .doctab').length") == 2, msg="dropped file opened in a tab")
    check(True, "dropping on the left opens the file in a new tab")
    page.click("#docName .doctab:not(.active)")
    wait_until(lambda: pages(page) == 6, msg="first tab again")
    page.hover("#docName .doctab.active")
    page.click("#docName .doctab.active .dt-close")
    page.wait_for_selector("dialog[open]")
    check("Close without saving" in page.inner_text("dialog[open] h2"), "closing a tab with changes asks first")
    page.click("dialog[open] footer button.primary")
    wait_until(lambda: pages(page) == 4 and js(page, "document.querySelectorAll('#docName .doctab').length") == 1, msg="changed tab closed")

    # ---- Save writes straight back into the opened file (as in Edge or Chrome with a real file)
    data = list(open(os.path.join(FIX, "nav.pdf"), "rb").read())
    page.evaluate("""async (bytes) => {
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle("saved.pdf", { create: true });
      const w = await fh.createWritable(); await w.write(new Uint8Array(bytes)); await w.close();
      window.__fh = fh;
      await window.__anchorTest.openHandles([fh]);
    }""", data)
    wait_until(lambda: pages(page) == 4 and "saved" in page.inner_text("#docName"), msg="opened with its file handle")
    check(page.inner_text("#btnDownload").strip() == "Save", "a file opened with its handle gets a Save button, not Download")
    page.hover("#thumbs .thumb:nth-child(1)")
    page.click("#thumbs .thumb:nth-child(1) .thumb-tools button[aria-label^='Rotate right']")
    time.sleep(0.6)
    js(page, "document.querySelector('#viewer').focus()")
    page.keyboard.press("Control+s")
    wait_until(lambda: "Saved saved.pdf" in page.inner_text("#toasts"), msg="saved toast")
    saved = bytes(page.evaluate("async () => [...new Uint8Array(await (await window.__fh.getFile()).arrayBuffer())]"))
    out = os.path.join(OUT, "saved-in-place.pdf")
    open(out, "wb").write(saved)
    d = pdfium.PdfDocument(out)
    check(len(d) == 4 and d[0].get_rotation() == 90 and d[1].get_rotation() == 0, f"Ctrl+S wrote the change into the same file (page 1 rotation {d[0].get_rotation()})")
    page.click("#btnDownload")
    wait_until(lambda: "Saved saved.pdf" in page.inner_text("#toasts"), msg="second save")
    check(not page.is_visible("dialog[open]"), "the Save button saves at once, without a dialog")
    page.keyboard.press("Control+Shift+s")
    page.wait_for_selector("dialog[open]")
    labels = js(page, "[...document.querySelectorAll('dialog[open] footer button')].map(b => b.textContent.trim())")
    check("Download a copy" in labels and "Save" in labels, f"Ctrl+Shift+S offers a copy: {labels}")
    page.click("dialog[open] footer button.ghost:has-text('Cancel')")

    # ---- help panel for using it as the PDF viewer
    page.click("#btnMenu")
    page.click("#menu button:has-text('Use it as your PDF viewer')")
    page.wait_for_selector("#sidepanel .help")
    check("Open with" in page.inner_text("#sidepanel .help"), "help explains how to make it the default PDF app")
    page.screenshot(path=os.path.join(OUT, "viewer-help.png"))

    # ---- wide or narrow tool bar, remembered
    wctx = browser.new_context(viewport={"width": 1500, "height": 1000}, bypass_csp=os.environ.get("CSP") != "1")
    wctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    if os.environ.get("BROWSER") != "firefox":  # layout-shift timing is a Chromium feature
        wctx.add_init_script("window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });")
    wp = wctx.new_page()
    wp.goto(BASE); wp.wait_for_selector(".task")
    if os.environ.get("BROWSER") != "firefox":
        time.sleep(1)
        cls = js(wp, "window.__cls")
        check(cls < 0.05, f"the start screen does not jump while it loads (layout shift {cls:.3f}, was 0.361 in 1.9.0)")
    wide = js(wp, "document.querySelector('#rail').getBoundingClientRect().width")
    check(js(wp, "document.documentElement.dataset.railWide") == "1" and "Page numbers" in wp.inner_text("#rail"), "the tool bar starts wide, with the names next to the icons")
    wp.click("#rail .rail-toggle")
    time.sleep(0.3)
    narrow = js(wp, "document.querySelector('#rail').getBoundingClientRect().width")
    check(wide > narrow + 60, f"the Narrow button puts the names under the icons ({wide:.0f} -> {narrow:.0f} px)")
    wp.reload(); wp.wait_for_selector(".task")
    check(js(wp, "!document.documentElement.dataset.railWide"), "the narrow tool bar is remembered after a reload")
    wp.click("#btnMenu")
    wp.click("#menu button:has-text('Wide tool bar')")
    time.sleep(0.3)
    check(js(wp, "document.documentElement.dataset.railWide") == "1", "the menu switches it back to wide")
    check(js(wp, "document.querySelector('#rail').scrollHeight <= document.querySelector('#rail').clientHeight"), "every tool fits without scrolling at 1500 x 1000")
    wp.set_viewport_size({"width": 1000, "height": 800}); time.sleep(0.4)
    check(js(wp, "!document.documentElement.dataset.railWide") and js(wp, "document.querySelector('#rail .rail-toggle').hidden"), "a window narrower than 1100 px gets the narrow bar, without the switch")
    wp.set_viewport_size({"width": 1500, "height": 1000}); time.sleep(0.4)
    check(js(wp, "document.documentElement.dataset.railWide") == "1", "and the wide bar comes back when the window grows")
    wctx.close()

    # ---- light or dark theme, remembered; automatic follows the device
    tctx = browser.new_context(viewport={"width": 1500, "height": 1000}, color_scheme="dark", bypass_csp=os.environ.get("CSP") != "1")
    tctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    tp = tctx.new_page()
    tp.goto(BASE); tp.wait_for_selector(".task")
    bg = lambda: js(tp, "getComputedStyle(document.body).backgroundColor")
    dark_bg = bg()
    tp.click("#btnTheme"); time.sleep(0.2)
    light_bg = bg()
    check(js(tp, "document.documentElement.dataset.theme") == "light" and light_bg != dark_bg, f"the theme button switches to light ({dark_bg} -> {light_bg})")
    tp.reload(); tp.wait_for_selector(".task")
    check(bg() == light_bg and js(tp, "document.querySelector('#btnTheme').title") == "Dark theme", "the light theme is remembered after a reload, before the app script runs")
    tp.click("#btnLook")
    tp.wait_for_selector(".appearance")
    check(True, "the palette button in the top bar opens Appearance")
    tp.click(".appearance input[value='auto']"); time.sleep(0.2)
    check(js(tp, "!document.documentElement.dataset.theme") and bg() == dark_bg, "Automatic follows the device again (dark here)")
    tp.click(".swatch[data-accent='purple']"); time.sleep(0.2)
    check("6d28d9" in js(tp, "getComputedStyle(document.documentElement).getPropertyValue('--brand')") and js(tp, "document.querySelector('meta[name=theme-color]').content") == "#6d28d9", "a colour preset changes the buttons and the title bar colour")
    tp.reload(); tp.wait_for_selector(".task")
    check(js(tp, "document.documentElement.dataset.accent") == "purple", "the colour is remembered")
    tctx.close()

    # ---- "Nothing leaves your device": the live check, from the start screen and while working
    pctx = browser.new_context(viewport={"width": 1500, "height": 1000}, bypass_csp=os.environ.get("CSP") != "1")
    pctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    pp = pctx.new_page()
    pp.goto(BASE); pp.wait_for_selector(".task")
    pp.click("#welcomeProof"); pp.wait_for_selector(".privacy-proof .proof strong")
    nums = lambda: js(pp, "[...document.querySelectorAll('.privacy-proof .proof strong')].map((s) => Number(s.textContent))")
    first = nums()
    check(first[0] > 10 and first[1] == 0, f"start screen: {first[0]} files from the app's own address, 0 anywhere else")
    check(js(pp, "document.querySelectorAll('.privacy-proof .proof .good').length") == 1, "the zero is shown as good news")
    pp.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    pp.wait_for_selector(".page > canvas[data-rendered]")
    pp.click(".statusbar .privacy"); time.sleep(0.3)
    if not js(pp, "!!document.querySelector('.privacy-proof')"): pp.click(".statusbar .privacy")
    pp.wait_for_selector(".privacy-proof .proof strong")
    time.sleep(2.2)
    own_page = js(pp, "performance.getEntriesByType('resource').length")
    check(nums()[0] >= first[0] and nums()[0] > own_page + 1, f"with a PDF open: {nums()[0]} own files, the PDF engine's own downloads included ({own_page} by the page)")
    check(nums()[1] == 0, "still 0 connections anywhere else")
    if os.environ.get("CSP") == "1":
        js(pp, "fetch('https://example.com/').catch(() => {})")
        wait_until(lambda: nums()[2] >= 1, timeout=10, msg="blocked attempt counted")
        check(nums()[1] == 0, "a request to another server is blocked by the browser and counted as blocked, not as a connection")
    pctx.close()

    # ---- command bar (Ctrl+K), dark pages
    cctx = browser.new_context(viewport={"width": 1500, "height": 1000}, bypass_csp=os.environ.get("CSP") != "1")
    cctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    cp = cctx.new_page()
    cp.goto(BASE); cp.wait_for_selector(".task")
    cp.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    cp.wait_for_selector(".page > canvas[data-rendered]")
    cp.keyboard.press("Control+k"); cp.wait_for_selector(".cmd-input")
    cp.keyboard.type("shrink"); time.sleep(0.2)
    check(cp.inner_text(".cmd-list li.on") == "Compress", "Ctrl+K: typing a word from other apps (shrink) finds Compress")
    cp.fill(".cmd-input", "page 3"); time.sleep(0.2)
    check(cp.inner_text(".cmd-list li.on") == "Go to page 3", "typing a page number offers to go there")
    cp.fill(".cmd-input", "lorem ipsum"); time.sleep(0.2)
    check(cp.inner_text(".cmd-list li.on").startswith("Find “lorem ipsum”"), "words that are not a tool offer to find them in the document")
    cp.keyboard.press("Enter")
    wait_until(lambda: js(cp, "document.querySelector('#findInput').value") == "lorem ipsum" and "of" in cp.inner_text("#findCount"), timeout=20, msg="find from command bar")
    check(True, "and Enter runs that search")
    cp.keyboard.press("Escape")
    cp.click("#btnCommands"); cp.wait_for_selector(".cmd-input")
    cp.fill(".cmd-input", "unlock"); cp.keyboard.press("Enter")
    cp.wait_for_selector("#sidepanel h2:has-text('Password')", timeout=10000)
    check(True, "the search box in the top bar opens the same bar; 'unlock' opens Password")
    cp.keyboard.press("Control+k"); cp.fill(".cmd-input", "dark pages"); cp.keyboard.press("Enter")
    wait_until(lambda: js(cp, "(() => { const c = document.querySelector('.page > canvas[data-rendered]'); if (!c) return false; const d = c.getContext('2d').getImageData(4, 4, 1, 1).data; return d[0] < 60 && d[1] < 60 && d[2] < 60; })()"), timeout=20, msg="dark page")
    check(js(cp, "document.documentElement.dataset.night") == "1", "dark pages: the paper turns dark")
    cctx.close()

    # ---- recent files. Runs in a normal browser profile: Playwright's default private-window profile
    # crashes this Chrome build when it reads a stored file reference back (normal profiles are fine).
    if os.environ.get("BROWSER") != "firefox":
        import tempfile
        rctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path="/usr/bin/google-chrome", args=["--no-sandbox"], headless=True,
                                                    viewport={"width": 1366, "height": 860}, bypass_csp=os.environ.get("CSP") != "1")
        rp = rctx.new_page()
        rp.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        rp.goto(BASE); rp.wait_for_selector(".task")
        check(rp.is_hidden("#recent"), "no recent files on a first visit")
        rp.evaluate("""async (bytes) => {
          const root = await navigator.storage.getDirectory();
          const fh = await root.getFileHandle("recent-test.pdf", { create: true });
          const w = await fh.createWritable(); await w.write(new Uint8Array(bytes)); await w.close();
          await window.__anchorTest.openHandles([fh]);
        }""", list(open(os.path.join(FIX, "nav.pdf"), "rb").read()))
        wait_until(lambda: pages(rp) == 4, msg="recent-test.pdf open")
        time.sleep(1.0)
        rp.hover("#docName .doctab.active")
        rp.click("#docName .doctab.active .dt-close")
        wait_until(lambda: rp.is_visible("#recent .recent-open"), msg="recent list")
        check("recent-test.pdf" in rp.inner_text("#recent") and "4 pages" in rp.inner_text("#recent"), "the start screen lists the file just closed, with its page count")
        check(rp.evaluate("Boolean(document.querySelector('#recent .recent-thumb img'))"), "the entry shows a small picture of the first page")
        rp.click("#recent .recent-open")
        wait_until(lambda: pages(rp) == 4 and "recent-test" in rp.inner_text("#docName"), msg="reopened from the list")
        check(rp.inner_text("#btnDownload").strip() == "Save", "a file reopened from the list can be saved in place again")
        rp.click("#btnMenu")
        wait_until(lambda: rp.is_visible("#menu button:has-text('recent-test.pdf')"), timeout=5, msg="recent file in the menu")
        check(True, "the menu lists recent files too")
        rp.keyboard.press("Escape")
        rctx.close()

    if errors:
        print("console errors:"); [print("  ", e) for e in errors]
    else:
        print("no console errors or warnings")
    browser.close()

print("\nALL PASSED" if not failures and not errors else f"\n{len(failures)} FAILED, {len(errors)} console problems")
sys.exit(1 if failures or errors else 0)
