"""Menus test: python3 tests/menus.py [base-url] [out-dir]
The ⋯ menu (recent files as their own group, regular weight, the entries from search that belong
there, Developer tools), the colour palette, Send by e-mail, the search bubble, and "Make Anchor PDF
my PDF app" (Windows only: it opens Windows' own Default apps page and shows the clicks left)."""
import sys, os, time
from playwright.sync_api import sync_playwright
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-shots"
FIX = os.path.join(os.path.dirname(__file__), "fixtures")
os.makedirs(OUT, exist_ok=True)
errors, failures = [], []
# Chrome on Linux has no e-mail program to hand a mailto: link to, and says so.
HARMLESS = ("Failed to launch 'mailto:", "Failed to launch 'ms-settings:", "scheme does not have a registered handler")

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

def wait_until(fn, timeout=40, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn(): return True
        time.sleep(0.15)
    raise TimeoutError("timeout waiting for " + msg)

def menu(page):
    page.click("#btnMenu")
    page.wait_for_selector(".menu")
    return page.evaluate("""[...document.querySelectorAll('.menu button, .menu a.btn, .menu .menu-head')].map(b => ({
        text: b.innerText.trim(), cls: b.className, weight: getComputedStyle(b).fontWeight,
        keys: b.querySelector('kbd')?.innerText || '', note: b.querySelector('.menu-note')?.innerText || '' }))""")

def toasts(page):
    return page.evaluate("[...document.querySelectorAll('#toasts > *')].map(t => t.innerText).join(' | ')")

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.on("console", lambda m: m.type in ("error", "warning") and not any(h in m.text for h in HARMLESS) and errors.append(f"console.{m.type}: {m.text}"))
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE); page.wait_for_selector(".task")
    # two files in the recent list, as if opened earlier through the file picker
    page.evaluate("""() => new Promise((ok, fail) => {
      const req = indexedDB.open('anchor-pdf', 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('recent', { keyPath: 'id' }); req.result.createObjectStore('handles'); };
      req.onsuccess = () => {
        const tx = req.result.transaction(['recent'], 'readwrite');
        tx.objectStore('recent').put({ id: 'r1', name: 'Huurcontract.pdf', size: 1000, pages: 3, thumb: null, opened: Date.now() - 2 * 3600e3 });
        tx.objectStore('recent').put({ id: 'r2', name: 'A very long report name that keeps going and going for testing.pdf', size: 1000, pages: 9, thumb: null, opened: Date.now() - 3 * 86400e3 });
        tx.oncomplete = () => { req.result.close(); ok(); }; tx.onerror = () => fail(tx.error);
      };
      req.onerror = () => fail(req.error);
    })""")

    # ---------- the menu before a file is open
    items = menu(page)
    page.screenshot(path=os.path.join(OUT, "menu-recent.png"))
    heads = [i for i in items if "menu-head" in i["cls"]]
    recent = [i for i in items if "menu-recent" in i["cls"].split()]
    check(len(heads) == 1 and heads[0]["text"].lower() == "recent files", f"recent files sit under their own heading ({[h['text'] for h in heads]})")
    check(len(recent) == 2 and "Huurcontract.pdf" in recent[0]["text"] and recent[0]["note"], f"each recent file shows when it was opened ({recent[0]['note'] if recent else '-'!r})")
    check(all(i["weight"] == "400" for i in items if "menu-head" not in i["cls"]), "menu entries use the regular weight, not bold")
    dev = [i for i in items if i["text"].startswith("Developer tools")]
    check(len(dev) == 1 and dev[0]["keys"] == "F12", f"Developer tools is in the menu with its key ({dev[0]['keys'] if dev else '-'})")
    page.click(".menu button:has-text('Developer tools')")
    wait_until(lambda: "F12 or Ctrl+Shift+I" in toasts(page), timeout=5, msg="devtools toast")
    check(True, "Developer tools explains the key, since a page can't open them")

    # ---------- with a document: the entries that were only in search are in the menu too
    page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render")
    labels = [i["text"] for i in menu(page)]
    page.screenshot(path=os.path.join(OUT, "menu-document.png"))
    page.keyboard.press("Escape")
    for want in ("Images to PDF", "Split into several files", "Send by e-mail…", "Check before you send…", "Find text", "Full screen reading", "Document properties", "Developer tools"):
        check(any(l.startswith(want) for l in labels), f"the menu has {want}")
    check(not any(l.startswith("Signatures") for l in labels), "no Signatures… entry for an unsigned PDF")

    # ---------- Send by e-mail: no share sheet on Linux, so the PDF is downloaded and the mail opens
    check(page.is_visible("#btnEmail") and page.get_attribute("#btnEmail", "aria-label") == "Send by e-mail", "the header has a Send by e-mail button next to Print")
    with page.expect_download() as dl:
        page.click("#btnEmail")
    check(dl.value.suggested_filename == "sample.pdf", f"Send by e-mail gives the PDF to attach ({dl.value.suggested_filename})")
    wait_until(lambda: "Downloads folder" in toasts(page), timeout=10, msg="mail toast")
    check(True, "it says where the PDF is and to attach it to the e-mail that opened")

    # ---------- the colour palette
    page.click('#rail button[data-tool="draw"]')
    page.wait_for_selector("#ctxbar .swatch.more")
    names = page.evaluate("[...document.querySelectorAll('#ctxbar .swatch:not(.more)')].map(s => s.getAttribute('aria-label'))")
    check(names[:3] == ["Black", "Blue", "Red"], f"the quick colours have names for screen readers ({names[:3]})")
    page.click("#ctxbar .swatch.more")
    page.wait_for_selector(".palette-pop .pal-cell")
    cells = page.evaluate("[...document.querySelectorAll('.palette-pop .pal-cell')].map(c => [c.dataset.color, c.getAttribute('aria-label')])")
    page.screenshot(path=os.path.join(OUT, "palette.png"))
    check(len(cells) == 50 and all(n for _, n in cells), f"the palette has 50 named colours ({len(cells)})")
    focused = page.evaluate("document.activeElement.className")
    page.keyboard.press("ArrowDown"); page.keyboard.press("ArrowRight")
    moved = page.evaluate("document.activeElement.getAttribute('aria-label')")
    check("pal-cell" in focused and moved and moved != cells[0][1], f"arrow keys move through the colours ({moved})")
    teal = next(c for c, n in cells if n == "Teal")
    page.click(f".palette-pop .pal-cell[data-color='{teal}']")
    wait_until(lambda: not page.query_selector(".palette-pop"), timeout=5, msg="palette closed")
    pressed = page.evaluate("[...document.querySelectorAll('#ctxbar .swatch[aria-pressed=true]')].map(s => s.dataset.color)")
    check(pressed == [teal], f"the picked colour becomes the current one ({pressed})")
    page.click("#ctxbar .swatch.more")
    page.wait_for_selector(".palette-pop")
    recent_cols = page.evaluate("[...document.querySelectorAll('.palette-pop .pal-recent .pal-cell, .palette-pop [data-recent] .pal-cell')].map(c => c.dataset.color)")
    check(teal in recent_cols, f"it is first among the recent colours next time ({recent_cols[:3]})")
    check(page.query_selector(".palette-pop .pal-other") is not None, "Other colour opens the system colour picker")
    page.keyboard.press("Escape")
    wait_until(lambda: not page.query_selector(".palette-pop"), timeout=5, msg="palette closed by Escape")
    check(True, "Escape closes the palette")

    # ---------- search bubble finds the new entries
    page.keyboard.press("Control+k")
    page.wait_for_selector(".cmd-input")
    for q, want in (("devtools", "Developer tools"), ("mail", "Send by e-mail")):
        page.fill(".cmd-input", q); time.sleep(0.3)
        first = page.evaluate("document.querySelector('.cmd-list .cmd-label')?.innerText || ''")
        check(first == want, f"searching '{q}' finds {want} ({first!r})")
    page.keyboard.press("Escape")

    # ---------- text size: the interface grows, the page keeps its own zoom
    def page_points():  # the page's width at 100% zoom: unchanged if only the interface text grew
        return page.evaluate("""(() => { const p = document.querySelector('#pages .page'); const z = parseFloat(document.querySelector('.zoom-btn, #zoomLabel')?.textContent || '100'); return Math.round(p.getBoundingClientRect().width / (z / 100)); })()""")
    page.click("#btnLook"); page.wait_for_selector("#sidepanel input[name='ap-text']")
    before = page_points()
    rail_before = page.evaluate("parseFloat(getComputedStyle(document.querySelector('#rail button')).fontSize)")
    page.click("#sidepanel input[name='ap-text'][value='1.5']"); time.sleep(0.5)
    scale = page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--text-scale').trim()")
    rail_after = page.evaluate("parseFloat(getComputedStyle(document.querySelector('#rail button')).fontSize)")
    check(scale == "1.5" and abs(rail_after - rail_before * 1.5) < 0.6, f"Largest text makes the tool bar text 150% ({rail_before} to {rail_after} px)")
    # within 1%: the zoom label is rounded to a whole percent
    check(abs(page_points() - before) <= before * 0.01, f"the PDF page keeps its own size ({before} to {page_points()} px at 100%)")
    page.screenshot(path=os.path.join(OUT, "text-size-150.png"))
    page.reload(); page.wait_for_selector(".task")
    check(page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--text-scale').trim()") == "1.5", "the text size is kept after a restart, set before the first paint")
    page.keyboard.press("Control+k"); page.wait_for_selector(".cmd-input")
    page.fill(".cmd-input", "smaller text"); time.sleep(0.3)
    page.keyboard.press("Enter"); time.sleep(0.3)
    check(page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--text-scale').trim()") == "1.3" and "Larger (130%)" in toasts(page), "search finds Smaller text, one step at a time")
    page.evaluate("localStorage.removeItem('anchor-pdf:text-size'); document.documentElement.style.removeProperty('--text-scale')")
    page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render after reload")

    # ---------- nine colours, high contrast, Windows contrast themes, the dark pages button
    page.click("#btnLook"); page.wait_for_selector("#sidepanel .appearance .swatch")
    names = page.evaluate("[...document.querySelectorAll('#sidepanel .appearance .swatch')].map(s => s.getAttribute('aria-label'))")
    check(names == ["Red", "Green", "Teal", "Blue", "Purple", "Rose", "Orange", "Yellow", "Graphite"], f"Appearance offers nine colours, red first as the standard ({', '.join(names)})")
    row = page.evaluate("(() => { const r = [...document.querySelectorAll('#sidepanel .appearance .swatch')].map(s => s.getBoundingClientRect()); return [new Set(r.map(x => Math.round(x.top))).size, Math.round(r[0].width)]; })()")
    check(row[0] == 1 and row[1] >= 24, f"the nine colours fit on one row, each at least 24 px ({row[1]} px)")
    page.emulate_media(forced_colors="active"); time.sleep(0.3)
    fc = page.evaluate("(() => { const s = getComputedStyle(document.querySelector('#sidepanel .appearance .swatch[data-accent=teal]')); const b = document.querySelector('#rail button[aria-pressed=true]'); return [s.forcedColorAdjust, s.backgroundColor, b ? getComputedStyle(b).outlineStyle : 'no pressed tool']; })()")
    check(fc == ["none", "rgb(6, 110, 126)", "solid"], f"Windows contrast theme: the colour samples keep their colour and the pressed tool gets an outline ({fc})")
    page.emulate_media(forced_colors="none")
    page.click("#sidepanel .appearance .swatch[data-accent='yellow']"); time.sleep(0.2)
    check(page.evaluate("[document.documentElement.dataset.accent, document.querySelector('meta[name=theme-color]').content]") == ["yellow", "#7e5f03"], "Yellow colours the app and its title bar")
    page.click("#sidepanel input[name='ap-contrast'][value='more']"); time.sleep(0.2)
    hc = page.evaluate("[document.documentElement.dataset.contrast, getComputedStyle(document.body).color, getComputedStyle(document.body).backgroundColor]")
    check(hc == ["more", "rgb(0, 0, 0)", "rgb(255, 255, 255)"], f"High contrast: black text on white ({hc})")
    page.screenshot(path=os.path.join(OUT, "high-contrast-yellow.png"))
    page.reload(); page.wait_for_selector(".task")
    check(page.evaluate("[document.documentElement.dataset.contrast, document.documentElement.dataset.accent]") == ["more", "yellow"], "contrast and colour are kept after a restart, set before the first paint")
    page.keyboard.press("Control+k"); page.wait_for_selector(".cmd-input"); page.fill(".cmd-input", "high contrast"); time.sleep(0.3)
    page.keyboard.press("Enter"); time.sleep(0.3)
    check(page.evaluate("document.documentElement.dataset.contrast") is None and "Contrast: Standard" in toasts(page), "search finds High contrast and switches it off")
    page.evaluate("localStorage.removeItem('anchor-pdf:accent'); localStorage.removeItem('anchor-pdf:contrast')")
    page.reload(); page.wait_for_selector(".task")
    page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render after the colour test")
    page.click("#btnNight"); time.sleep(0.8)
    night = page.evaluate("[document.documentElement.dataset.night, document.querySelector('#btnNight').getAttribute('aria-pressed')]")
    page.click("#btnNight"); time.sleep(0.8)
    check(night == ["1", "true"] and page.evaluate("document.documentElement.dataset.night") is None, f"the dark pages button next to the theme button turns night reading on and off ({night})")
    # many files: grey tabs of equal width, names without .pdf, and the + button never covered
    for i in range(7):
        with page.expect_file_chooser() as fcs: page.click(".dt-new")
        fcs.value.set_files(os.path.join(FIX, "sample.pdf")); time.sleep(0.5)
    tabs = page.evaluate("""(() => { const t = [...document.querySelectorAll('.doctab')]; const n = document.querySelector('.dt-new').getBoundingClientRect();
      const top = document.elementFromPoint(n.x + n.width / 2, n.y + n.height / 2);
      return [t.length, t[0].querySelector('.dt-name').textContent, getComputedStyle(t[0]).backgroundColor !== 'rgba(0, 0, 0, 0)', Boolean(top && top.closest('.dt-new'))]; })()""")
    check(tabs == [8, "sample", True, True], f"eight tabs: names without .pdf, a visible tab shape, and the + button stays clickable ({tabs})")
    page.screenshot(path=os.path.join(OUT, "eight-tabs.png"), clip={"x": 0, "y": 0, "width": 1366, "height": 120})
    for i in range(7):
        page.click(".doctab.active .dt-close"); time.sleep(0.3)

    # ---------- not on Windows: no "Make Anchor PDF my PDF app", since only Windows has that Settings page
    page.click("#btnMenu"); page.click(".menu button:has-text('Use it as your PDF viewer')")
    page.wait_for_selector("#sidepanel h2:has-text('Use it as your PDF viewer')")
    check(not page.query_selector("#sidepanel button:has-text('Make Anchor PDF my PDF app')"), "on Linux the panel only explains the steps")

    # ---------- on Windows (Edge's user agent): one button, then Windows' own Default apps page
    win = browser.new_context(viewport={"width": 1400, "height": 900}, bypass_csp=True,
                              user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0")
    # stands in for Windows: records the ms-settings: link instead of handing it to a Linux system that has no such page
    win.add_init_script("window.__links = []; const c = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { window.__links.push(this.href); if (this.href.startsWith('ms-settings:')) return; return c.call(this); };")
    win.add_init_script(LAYOUT_JS)
    wp = win.new_page()
    wp.on("console", lambda m: m.type in ("error", "warning") and not any(h in m.text for h in HARMLESS) and errors.append(f"windows: console.{m.type}: {m.text}"))
    wp.on("pageerror", lambda e: errors.append(f"windows: pageerror: {e}"))
    wp.goto(BASE); wp.wait_for_selector(".task")
    wp.click("#btnMenu"); wp.click(".menu button:has-text('Use it as your PDF viewer')")
    wp.wait_for_selector("#sidepanel button:has-text('Make Anchor PDF my PDF app')")
    check(True, "on Windows the panel starts with Make Anchor PDF my PDF app")
    wp.click("#sidepanel button:has-text('Make Anchor PDF my PDF app')")
    wp.wait_for_selector("#sidepanel h2:has-text('Last step, in Windows Settings')", timeout=5000)
    links = wp.evaluate("window.__links")
    check("ms-settings:defaultapps" in links, f"it opens Windows Settings at Default apps ({links})")
    guide = wp.inner_text("#sidepanel")
    wp.screenshot(path=os.path.join(OUT, "default-app-guide.png"))
    check("type .pdf" in guide and "Choose Anchor PDF and confirm." in guide, "the guide shows the clicks left in Settings")
    wp.click("#sidepanel button:has-text('Open Windows Settings')")
    check(wp.evaluate("window.__links").count("ms-settings:defaultapps") == 2, "Open Windows Settings opens it again")
    wp.keyboard.press("Control+k"); wp.wait_for_selector(".cmd-input")
    wp.fill(".cmd-input", "default app"); time.sleep(0.3)
    found = wp.evaluate("[...document.querySelectorAll('.cmd-list .cmd-label')].map(x => x.innerText)")
    check("Make Anchor PDF my PDF app" in found, f"search finds it on Windows ({found[:3]})")
    win.close()
    browser.close()

print("\n".join(errors) or "no console errors or warnings")
print(f"\n{len(failures)} failed" if failures else "\nall passed")
sys.exit(1 if failures or errors else 0)
