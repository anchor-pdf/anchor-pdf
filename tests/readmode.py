"""Read mode and calmer bars (1.21): python3 tests/readmode.py [base-url] [out-dir]
Read mode (Ctrl+H, also in the View tab and the status bar) hides every bar so the pages get the room, keeps a small
bar to zoom, see the page number and come back, and lets the pages scroll as usual. The hint bar shows only when a
tool has something to choose. Full screen reading fills the window in every layout. Labels are regular text; only the
selected tab, the open document and the main button are semibold, and the tabs do not shift when one is selected."""
import sys, os, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-readmode"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "tests", "fixtures")
AXE = os.path.join(ROOT, "node_modules", "axe-core", "axe.min.js")
SAMPLE = os.path.join(FIX, "sample.pdf")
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

def new_page(browser, width=1440, height=900, layout=None):
    ctx = browser.new_context(viewport={"width": width, "height": height}, bypass_csp=True)
    if layout: ctx.add_init_script("localStorage.setItem('anchor-pdf:layout', '%s')" % layout)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail button")
    return page

def open_file(page, path):
    page.set_input_files("#filePicker", [path])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{path} rendered")
    time.sleep(0.6)

def tab(page, name):
    if js(page, f"document.querySelector('#rbtab-{name}').getAttribute('aria-selected')") != "true":
        page.click(f"#rbtab-{name}"); time.sleep(0.15)

def box(page, sel):
    return js(page, f"(() => {{ const e = document.querySelector({sel!r}); if (!e) return null; const r = e.getBoundingClientRect(); return {{ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }}; }})()")

def shown(page, sel):
    return js(page, f"(() => {{ const e = document.querySelector({sel!r}); return Boolean(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'); }})()")

def weight(page, sel):
    return js(page, f"getComputedStyle(document.querySelector({sel!r})).fontWeight")

def in_mode(page):
    return js(page, "document.getElementById('app').classList.contains('readmode')")

def axe_scan(page, label, found):
    page.add_script_tag(path=AXE)
    res = js(page, """async () => {
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ') + ': ' + (n.failureSummary || '').replace(/\\s+/g, ' ').slice(0, 160)) }));
    }""")
    for v in res:
        for n in v["nodes"]: found.append(f"{label}: {v['id']} {n}")

BARS = [".topbar", "#rail", "#ctxbar", "#statusbar"]

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    # ---------- regular labels, semibold only where you are
    page = new_page(browser)
    check(weight(page, "#rbtab-home") == "600", "the selected ribbon tab is semibold")
    check(weight(page, "#rbtab-edit") == "400", "the other ribbon tabs are regular")
    check(weight(page, "#rbpanel .rb-btn") == "400", "ribbon buttons have regular labels")
    check(weight(page, "#btnOpen") == "400", "the Open button has a regular label")
    check(weight(page, "#btnDownload") == "600", "the main button (Download) stays semibold")
    widths = js(page, "[...document.querySelectorAll('.rb-tabs [role=tab]')].map((b) => Math.round(b.getBoundingClientRect().width))")
    page.click("#rbtab-edit"); time.sleep(0.2)
    widths2 = js(page, "[...document.querySelectorAll('.rb-tabs [role=tab]')].map((b) => Math.round(b.getBoundingClientRect().width))")
    check(widths == widths2, f"the tabs keep their width when another one is selected {widths} {widths2}")
    check(js(page, "document.querySelector('#rbtab-edit').textContent") == "Edit" and page.get_by_role("tab", name="Edit", exact=True).count() == 1,
          "a tab's name is said once (the room kept for the semibold name is not read out)")
    page.click("#rbtab-home"); time.sleep(0.15)

    # ---------- the hint bar shows only when a tool has something to choose
    open_file(page, SAMPLE)
    check(js(page, "document.querySelector('#ctxbar').hidden") is True, "reading with Select: no hint bar")
    check("Click an item to select it" in (js(page, "document.querySelector('#rail [data-tool=select]').title") or ""), "the hint is the Select button's tooltip")
    page.click('#rail [data-tool="draw"]'); time.sleep(0.25)
    check(shown(page, "#ctxbar") and js(page, "document.querySelectorAll('#ctxbar .swatch').length") > 0, "a tool with choices (Draw) shows its bar")
    page.click('#rail [data-tool="hand"]'); time.sleep(0.25)
    check(js(page, "document.querySelector('#ctxbar').hidden") is True, "the Hand tool: no hint bar")
    page.click('#rail [data-tool="select"]'); time.sleep(0.25)
    page.keyboard.press("Control+f"); time.sleep(0.2)
    check(shown(page, "#findbar"), "Find still opens with Ctrl+F")
    page.keyboard.press("Escape"); time.sleep(0.2)

    # ---------- read mode
    acts = js(page, "(() => { document.querySelector('#rbtab-view').click(); return [...document.querySelectorAll('#rbpanel [data-action]')].map((b) => b.dataset.action); })()")
    check("readmode" in acts, "the View tab has Read mode")
    check(shown(page, "#btnReadMode"), "the status bar has a Read mode button")
    page.click("#rbtab-home"); time.sleep(0.15)
    before = box(page, "#viewer")
    shot(page, "01-normal")
    page.locator("#viewer").click(position={"x": 40, "y": 40}); time.sleep(0.1)
    page.keyboard.press("Control+h"); time.sleep(0.6)
    check(in_mode(page), "Ctrl+H opens read mode")
    check(all(not shown(page, s) for s in BARS), "read mode hides the top bar, the ribbon, the hint bar and the status bar")
    after = box(page, "#viewer")
    check(after["y"] == 0 and after["x"] == 0 and after["w"] == 1440 and after["h"] == 900, f"the pages get the whole window {after}")
    check(after["h"] - before["h"] >= 200, f"the pages gain the bars' room: {before['h']} → {after['h']} px high")
    check(shown(page, ".readmode-bar"), "a small bar stays to zoom and come back")
    n = js(page, "document.querySelectorAll('#pages .page').length")
    check(js(page, "document.querySelector('.rm-page').textContent") == f"1 / {n}", "the small bar shows the page number")
    shot(page, "02-read-mode")
    page.keyboard.press("PageDown"); time.sleep(0.6)
    check(js(page, "document.querySelector('.rm-page').textContent") == f"2 / {n}", "turning the page updates the number")
    z0 = js(page, "parseFloat(document.querySelector('#pages .page').style.width) || document.querySelector('#pages .page').getBoundingClientRect().width")
    page.mouse.move(700, 860); time.sleep(0.1)
    page.click('.readmode-bar [aria-label="Zoom in"]'); time.sleep(0.6)
    z1 = js(page, "parseFloat(document.querySelector('#pages .page').style.width) || document.querySelector('#pages .page').getBoundingClientRect().width")
    check(z1 > z0 * 1.1, f"Zoom in works in read mode ({z0:.0f} → {z1:.0f})")
    page.mouse.move(700, 860); time.sleep(0.1)
    page.click('.readmode-bar [aria-label="Fit width"]'); time.sleep(0.6)
    # the bar fades while the mouse rests, and comes back when it moves
    page.mouse.move(700, 400); time.sleep(3.0)
    check(js(page, "document.querySelector('.readmode-bar').classList.contains('idle')") and js(page, "getComputedStyle(document.querySelector('.readmode-bar')).opacity") == "0", "the bar fades while the mouse rests")
    page.mouse.move(720, 420); time.sleep(0.4)
    check(js(page, "getComputedStyle(document.querySelector('.readmode-bar')).opacity") == "1", "moving the mouse brings the bar back")
    # the keyboard reaches the bar even when it rests
    time.sleep(3.0)
    page.keyboard.press("Shift")
    js(page, "document.querySelector('.readmode-bar button').focus()"); time.sleep(0.4)
    check(js(page, "getComputedStyle(document.querySelector('.readmode-bar')).opacity") == "1", "the bar shows when the keyboard reaches it")
    found = []
    axe_scan(page, "read mode", found)
    check(not found, f"axe-core finds nothing in read mode {found[:3]}")
    # Find works in read mode; the first Esc closes Find, the next one leaves read mode
    page.locator("#viewer").click(position={"x": 40, "y": 200}); time.sleep(0.1)
    page.keyboard.press("Control+f"); time.sleep(0.2)
    check(shown(page, "#findbar"), "Find opens in read mode")
    page.locator("#viewer").click(position={"x": 40, "y": 300}); time.sleep(0.1)
    page.keyboard.press("Escape"); time.sleep(0.3)
    check(not shown(page, "#findbar") and in_mode(page), "the first Esc closes Find")
    page.keyboard.press("Escape"); time.sleep(0.6)
    check(not in_mode(page) and all(shown(page, s) for s in [".topbar", "#rail", "#statusbar"]), "Esc brings the bars back")
    check(not shown(page, ".readmode-bar"), "the small bar goes with read mode")
    # the other ways in and out
    page.click("#btnReadMode"); time.sleep(0.5)
    check(in_mode(page), "the status bar button opens read mode")
    page.mouse.move(700, 860); time.sleep(0.1)
    page.click(".readmode-bar button:has-text('Exit read mode')"); time.sleep(0.5)
    check(not in_mode(page), "Exit read mode closes it")
    tab(page, "view")
    page.click('#rbpanel [data-action="readmode"]'); time.sleep(0.5)
    check(in_mode(page), "View › Read mode opens it")
    page.keyboard.press("Control+h"); time.sleep(0.5)
    check(not in_mode(page), "Ctrl+H closes it again")
    page.keyboard.press("Control+k"); time.sleep(0.3)
    page.keyboard.type("read mode"); time.sleep(0.3)
    page.keyboard.press("Enter"); time.sleep(0.5)
    check(in_mode(page), "the command bar finds Read mode")
    page.keyboard.press("Escape"); time.sleep(0.4)
    check(not in_mode(page), "Esc closes it")

    # ---------- full screen reading fills the window in the ribbon layout
    page.click("#btnReading"); time.sleep(0.8)
    v = box(page, "#viewer")
    check(v["x"] == 0 and v["w"] == 1440, f"full screen reading uses the whole width with the ribbon layout {v}")
    page.keyboard.press("Escape"); time.sleep(0.5)
    page.context.close()

    # ---------- the tools on the side
    page = new_page(browser, layout="side")
    open_file(page, SAMPLE)
    check(weight(page, "#rail [data-tool=select]") == "400", "side tools have regular labels")
    page.keyboard.press("Control+h"); time.sleep(0.6)
    v = box(page, "#viewer")
    check(in_mode(page) and v["x"] == 0 and v["w"] == 1440 and v["h"] == 900, f"read mode fills the window with the tools on the side {v}")
    shot(page, "03-read-mode-side")
    page.keyboard.press("Escape"); time.sleep(0.4)
    page.click("#btnReading"); time.sleep(0.8)
    v = box(page, "#viewer")
    check(v["x"] == 0 and v["w"] == 1440, f"full screen reading uses the whole width with the tools on the side {v}")
    page.keyboard.press("Escape"); time.sleep(0.4)
    page.context.close()

    # ---------- a Full HD screen at 150 % (a 1280 pixel window): the search button keeps its magnifier
    page = new_page(browser, width=1280, height=680)
    open_file(page, SAMPLE)
    b = box(page, "#btnCommands")
    svg = box(page, "#btnCommands svg")
    check(b["w"] >= 34 and svg and svg["w"] >= 14, f"the search button is a square with its magnifier in a 1280 pixel window {b} {svg}")
    page.context.close()

    # ---------- a narrow window (a phone)
    page = new_page(browser, width=420, height=820)
    open_file(page, SAMPLE)
    page.keyboard.press("Control+h"); time.sleep(0.6)
    v = box(page, "#viewer")
    check(in_mode(page) and v["x"] == 0 and v["w"] == 420 and v["h"] == 820, f"read mode fills a narrow window {v}")
    shot(page, "04-read-mode-narrow")
    page.keyboard.press("Escape"); time.sleep(0.4)
    page.click("#btnReading"); time.sleep(0.8)
    v = box(page, "#viewer")
    check(v["x"] == 0 and v["w"] == 420 and v["h"] > 700, f"full screen reading fills a narrow window {v}")
    page.context.close()
    browser.close()

real = [e for e in errors if "favicon" not in e]
check(not real, f"no errors in the console {real[:3]}")
print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
