"""Ways to look at a document (1.20): python3 tests/viewtools.py [base-url] [out-dir]
One page at a time, a cover page in two-page display, reverse view, Text view (the words rewrapped to the window),
rulers and guides, the loupe, the word count, reading aloud with the voices on this device only, page transitions
(saved in the file, checked with pikepdf, and played in full screen reading, with pages that turn by themselves),
and a Favourites tab of the user's own buttons."""
import sys, os, re, time
from playwright.sync_api import sync_playwright
import pikepdf
import pymupdf

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-viewtools"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "tests", "fixtures")
AXE = os.path.join(ROOT, "node_modules", "axe-core", "axe.min.js")
os.makedirs(OUT, exist_ok=True)
failures, errors = [], []

# A stand-in for the computer's voices: headless browsers have none. One voice on the device, one online.
FAKE_SPEECH = """
(() => {
  const spoken = [];
  const voices = [
    { name: "Local Voice", lang: "en-US", localService: true, voiceURI: "local-en", default: true },
    { name: "Online Voice", lang: "en-US", localService: false, voiceURI: "online-en", default: false },
  ];
  class Utterance { constructor(text) { this.text = text; this.onend = null; this.onerror = null; } }
  const synth = {
    paused: false,
    getVoices: () => voices,
    speak(u) { spoken.push({ text: u.text, voice: u.voice && u.voice.voiceURI, rate: u.rate }); setTimeout(() => u.onend && u.onend(), 30); },
    cancel() {}, pause() { this.paused = true; }, resume() { this.paused = false; },
    addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = Utterance;
  window.__spoken = spoken;
})();
"""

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

def new_page(browser, dark=False, speech=False):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, bypass_csp=True, accept_downloads=True, color_scheme="dark" if dark else "light")
    if speech: ctx.add_init_script(FAKE_SPEECH)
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
    time.sleep(0.3)

def pressed(page, act):
    return js(page, f"document.querySelector('#rbpanel [data-action=\"{act}\"]')?.getAttribute('aria-pressed')") == "true"

def toasts(page):
    return js(page, "[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')")

def st(page, expr):
    return js(page, f"(async () => {{ const {{ state }} = await import('./src/state.js'); return {expr}; }})()")

def visible_pages(page):
    return js(page, "[...document.querySelectorAll('#pages .page')].filter((e) => e.offsetParent !== null).length")

def rect(page, sel):
    return js(page, f"(() => {{ const r = document.querySelector({sel!r}).getBoundingClientRect(); return {{ x: r.left, y: r.top, w: r.width, h: r.height }}; }})()")

def page_rects(page):
    return js(page, "[...document.querySelectorAll('#pages .page')].map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), key: e.dataset.key, num: e.querySelector('.pg-num')?.textContent || '' }; })")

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

def words_in(path):
    """The words of a PDF, read with MuPDF's Python binding: what the word count should say."""
    n = 0
    for p in pymupdf.open(path):
        n += len(re.findall(r"[^\W_][\w'’.\-]*", p.get_text(), re.UNICODE))
    return n

SAMPLE = os.path.join(FIX, "sample.pdf")

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    # ---------- the View tab has the new buttons
    page = new_page(browser)
    open_file(page, SAMPLE)
    tab(page, "view")
    acts = js(page, "[...document.querySelectorAll('#rbpanel [data-action]')].map((b) => b.dataset.action)")
    want = ["onepage", "cover", "reverseview", "textview", "readaloud", "loupe", "rulers", "wordcount"]
    check(all(a in acts for a in want), f"the View tab has one page at a time, cover page, reverse view, Text view, Read aloud, Loupe, Rulers and Word count ({[a for a in want if a not in acts]})")
    check(js(page, "document.querySelector('#rbpanel [data-action=\"cover\"]').disabled") is True, "Cover page waits for the two-page display")

    # ---------- one page at a time
    action(page, "view", "onepage")
    check(visible_pages(page) == 1 and pressed(page, "onepage"), "One page at a time: only the page being read shows, and the button shows it is on")
    page.click("#viewer"); page.keyboard.press("PageDown"); time.sleep(0.5)
    check(st(page, "state.currentPage") == 1 and visible_pages(page) == 1, "PageDown turns to the next page")
    page.mouse.move(700, 500)
    for _ in range(6): page.mouse.wheel(0, 600); time.sleep(0.12)
    time.sleep(0.6)
    check(st(page, "state.currentPage") == 2, f"scrolling on past the end of a page turns it ({st(page, 'state.currentPage')})")
    shot(page, "01-one-page")
    action(page, "view", "onepage")
    check(visible_pages(page) == 3, "turned off: the pages one below the other again")

    # ---------- two pages with a cover page
    action(page, "view", "twopages")
    action(page, "view", "cover")
    r = page_rects(page)
    check(r[0]["y"] < r[1]["y"] and r[1]["y"] == r[2]["y"] and r[1]["x"] < r[2]["x"] and abs(r[0]["x"] - r[2]["x"]) < 2,
          "Cover page: the first page alone on the right, then the others in pairs, as in a printed book")
    page.click("#viewer"); page.keyboard.press("Home"); time.sleep(0.3)
    page.keyboard.press("PageDown"); time.sleep(0.5)
    check(st(page, "state.currentPage") == 1, "PageDown from the cover goes to the first pair")
    shot(page, "02-cover-page")
    action(page, "view", "cover")
    r = page_rects(page)
    check(r[0]["y"] == r[1]["y"] and r[0]["x"] < r[1]["x"], "cover page off: pages 1 and 2 side by side again")

    # ---------- reverse view
    action(page, "view", "reverseview")
    r = page_rects(page)
    keys = st(page, "state.pages.map((p) => p.key)")
    check([x["key"] for x in r] == keys[::-1], "Reverse view: the last page comes first")
    check(r[0]["num"].startswith("3"), f"each page keeps its own number ({r[0]['num']!r})")
    check(st(page, "state.spread") is False, "reverse view shows one column: two pages turns off")
    page.click("#viewer"); page.keyboard.press("End"); time.sleep(0.3)
    page.keyboard.press("PageDown"); time.sleep(0.4)
    check(st(page, "state.currentPage") == 1, "PageDown moves down the screen: from the last page, shown first, to the one before it")
    action(page, "view", "reverseview")
    r = page_rects(page)
    check([x["key"] for x in r] == keys, "turned off: the pages in their own order")

    # ---------- Text view
    action(page, "view", "textview")
    wait_until(lambda: js(page, "document.querySelectorAll('.tv-page p').length") > 2, msg="text view filled")
    txt = js(page, "document.querySelector('.tv-page').innerText")
    check("The quick brown fox jumps over the lazy dog" in txt and "Școală" in txt, "Text view shows the page's words, rewrapped, with every letter (ș, ț, ğ, İ)")
    check(js(page, "document.querySelectorAll('.tv-page').length") == 3 and js(page, "getComputedStyle(document.querySelector('#viewer')).visibility") == "hidden", "one section per page, over the pages")
    check(js(page, "document.activeElement.classList.contains('tv-body')"), "the keyboard is in the text, ready to scroll")
    before = js(page, "getComputedStyle(document.querySelector('.tv-body')).getPropertyValue('--tv-size')")
    page.click(".tv-acts button >> nth=1"); time.sleep(0.2)
    after = js(page, "getComputedStyle(document.querySelector('.tv-body')).getPropertyValue('--tv-size')")
    check(float(after.replace('px', '')) > float(before.replace('px', '')), f"Larger text makes the letters bigger ({before} to {after})")
    shot(page, "03-text-view")
    found = []
    axe_scan(page, "text view", found)
    check(not found, f"axe-core finds nothing in Text view {found[:3]}")
    page.keyboard.press("Escape"); time.sleep(0.3)
    check(js(page, "!document.querySelector('.textview')") and js(page, "getComputedStyle(document.querySelector('#viewer')).visibility") == "visible", "Esc goes back to the pages")
    page.reload(); page.wait_for_selector("#rail [role=tab]")
    open_file(page, SAMPLE)
    action(page, "view", "textview")
    wait_until(lambda: js(page, "document.querySelector('.tv-body')") is not None, msg="text view again")
    check(js(page, "getComputedStyle(document.querySelector('.tv-body')).getPropertyValue('--tv-size')") == after, "the text size chosen is kept for next time")
    page.keyboard.press("Escape"); time.sleep(0.3)

    # ---------- rulers and guides
    action(page, "view", "rulers")
    check(js(page, "document.querySelector('.ruler-top').getBoundingClientRect().width") > 500 and pressed(page, "rulers"), "Rulers along the top and the left of the pages")
    unit = js(page, "document.querySelector('.ruler-corner').textContent")
    check(unit == "cm", f"in centimetres here (inches where the language is US English) ({unit})")
    top = rect(page, ".ruler-top")
    pg = rect(page, "#pages .page")
    page.mouse.move(top["x"] + 300, top["y"] + 10)
    page.mouse.down()
    page.mouse.move(pg["x"] + 200, pg["y"] + 250, steps=8)
    page.mouse.up(); time.sleep(0.4)
    g = st(page, "state.settings.guides")
    check(len(g) == 1 and g[0]["dir"] == "h", f"dragging from the top ruler onto a page puts a guide there ({g})")
    check(js(page, "document.querySelectorAll('.guide.h').length") == 3, "the guide shows on every page")
    left = rect(page, ".ruler-left")
    page.mouse.move(left["x"] + 10, left["y"] + 300)
    page.mouse.down()
    page.mouse.move(pg["x"] + 120, pg["y"] + 300, steps=8)
    page.mouse.up(); time.sleep(0.4)
    check(len(st(page, "state.settings.guides")) == 2 and js(page, "document.querySelectorAll('.guide.v').length") == 3, "and from the left ruler, a vertical guide")
    shot(page, "04-rulers-guides")
    found = []
    axe_scan(page, "rulers and guides", found)
    check(not found, f"axe-core finds nothing with rulers and guides {found[:3]}")
    gr = rect(page, "#pages .page .guide.h")
    page.mouse.move(gr["x"] + 100, gr["y"] + gr["h"] / 2)
    page.mouse.down()
    page.mouse.move(pg["x"] - 10, 600, steps=6)
    page.mouse.up(); time.sleep(0.4)
    check(len(st(page, "state.settings.guides")) == 1, "a guide dragged off the page is gone")
    page.click(".ruler-corner")
    page.click("#menu [role^=menuitem]:has-text('Inches')"); time.sleep(0.2)
    check(js(page, "document.querySelector('.ruler-corner').textContent") == "in" and js(page, "localStorage.getItem('anchor-pdf:ruler-unit')") == "in", "the corner switches to inches, and it is remembered")
    page.click(".ruler-corner")
    page.click("#menu [role^=menuitem]:has-text('Remove the guides')"); time.sleep(0.2)
    check(len(st(page, "state.settings.guides")) == 0, "Remove the guides")
    saved = save_pdf(page, "sample-after-guides.pdf")
    check(len(pikepdf.open(saved).pages) == 3 and "guide" not in open(saved, "rb").read().decode("latin1").lower(), "guides are only on screen: the saved file has none")
    action(page, "view", "rulers")
    check(js(page, "!document.querySelector('.ruler')"), "Rulers off")

    # ---------- the loupe
    action(page, "view", "loupe")
    pg = rect(page, "#pages .page")
    page.mouse.move(pg["x"] + 120, pg["y"] + 90)
    wait_until(lambda: js(page, "(() => { const l = document.querySelector('.loupe'); return l && !l.hidden && l.querySelector('canvas').width > 300; })()"), msg="loupe painted")
    dark = js(page, """(() => { const c = document.querySelector('.loupe canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n; })()""")
    check(dark > 200, f"the loupe shows the page under the pointer, magnified ({dark} dark pixels: the letters)")
    shot(page, "05-loupe")
    page.mouse.move(5, 450); time.sleep(0.3)
    check(js(page, "document.querySelector('.loupe').hidden"), "off the page, it hides")
    action(page, "view", "loupe")
    check(js(page, "!document.querySelector('.loupe')"), "Loupe off")

    # ---------- word count
    action(page, "view", "wordcount")
    wait_until(lambda: re.search(r"\d", js(page, "[...document.querySelectorAll('.sidepanel dd')].map((d) => d.textContent).join('|')") or ""), msg="the count")
    wait_until(lambda: "this page" in js(page, "document.querySelector('.sidepanel').innerText"), msg="the words")
    text = js(page, "document.querySelector('.sidepanel').innerText")
    m = re.search(r"Words\s+([\d,   ]+) \(this page: ([\d,   ]+)\)", text)
    n = int(re.sub(r"\D", "", m.group(1))) if m else -1
    ref = words_in(SAMPLE)
    check(m and abs(n - ref) <= max(3, ref // 50), f"Word count: {n} words, as another PDF engine counts them ({ref})")
    check(re.search(r"Characters\s+[\d,]+ with spaces, [\d,]+ without", text) is not None, "and the characters, with and without spaces")
    found = []
    axe_scan(page, "properties with word count", found)
    check(not found, f"axe-core finds nothing in Properties {found[:3]}")
    page.context.close()

    # ---------- reading aloud: only voices on this device
    page = new_page(browser)
    open_file(page, SAMPLE)
    js(page, "Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [{ name: 'Cloud', lang: 'en-US', localService: false, voiceURI: 'cloud' }], addEventListener() {}, cancel() {} }, configurable: true })")
    action(page, "view", "readaloud")
    wait_until(lambda: "No reading voice" in toasts(page), msg="no local voice")
    check(js(page, "!document.querySelector('.readbar')"), "with only online voices, it does not read: the words would leave the computer, so it says how to add a voice")
    page.context.close()

    page = new_page(browser, speech=True)
    open_file(page, SAMPLE)
    action(page, "view", "readaloud")
    page.wait_for_selector(".readbar")
    wait_until(lambda: js(page, "window.__spoken.length") > 3, msg="spoken")
    sp = js(page, "window.__spoken")
    check(sp[0]["text"].startswith("Sample contract") and all(s["voice"] == "local-en" for s in sp), "Read aloud: sentence by sentence from the page in view, with the voice on this device")
    opts = js(page, "[...document.querySelectorAll('.readbar select:first-of-type option')].map((o) => o.textContent)")
    check(opts == ["Local Voice (en-US)"], f"online voices are not offered ({opts})")
    wait_until(lambda: st(page, "state.currentPage") == 1, timeout=20, msg="next page")
    check(True, "at the end of a page it reads on, and the pages follow")
    shot(page, "06-read-aloud")
    found = []
    axe_scan(page, "read aloud bar", found)
    check(not found, f"axe-core finds nothing in the reading bar {found[:3]}")
    page.click(".readbar [aria-label='Stop reading']"); time.sleep(0.2)
    check(js(page, "!document.querySelector('.readbar')") and not pressed(page, "readaloud"), "Stop reading")
    page.context.close()

    # ---------- page transitions
    page = new_page(browser)
    open_file(page, SAMPLE)
    action(page, "pages", "transitions")
    page.wait_for_selector(".sidepanel select")
    page.select_option(".sidepanel label:has-text('Effect') select", "Wipe")
    page.select_option(".sidepanel label:has-text('Direction') select", "180")
    page.click(".sidepanel button:has-text('Every page')"); time.sleep(0.3)
    tr = st(page, "state.settings.transitions")
    check(tr["all"]["s"] == "Wipe" and tr["all"]["di"] == 180, f"Transitions: a wipe from right to left for every page ({tr['all']})")
    page.check(".sidepanel label.check input[type=checkbox]")
    page.fill(".sidepanel input[type=number]", "1")
    js(page, "document.querySelector('.sidepanel select').value = 'Fade'; document.querySelector('.sidepanel select').dispatchEvent(new Event('change'))")
    page.click(".sidepanel button:has-text('This page')"); time.sleep(0.3)
    found = []
    axe_scan(page, "transitions panel", found)
    check(not found, f"axe-core finds nothing in the transitions panel {found[:3]}")
    shot(page, "07-transitions")
    saved = save_pdf(page, "sample-transitions.pdf")
    pdf = pikepdf.open(saved)
    t1, t2 = pdf.pages[0].obj.get("/Trans"), pdf.pages[1].obj.get("/Trans")
    check(t1 is not None and str(t1.S) == "/Fade" and float(pdf.pages[0].obj.Dur) == 1, "saved in the file: page 1 fades and turns by itself after 1 second (pikepdf)")
    check(t2 is not None and str(t2.S) == "/Wipe" and int(t2.Di) == 180 and "/Dur" not in pdf.pages[1].obj, "pages 2 and 3 wipe from right to left")

    # ---------- played in full screen reading
    page.click(".sidepanel button:has-text('Try it in full screen')")
    wait_until(lambda: js(page, "document.querySelector('#app').classList.contains('reading')"), msg="reading")
    page.keyboard.press("Home"); time.sleep(0.2)
    wait_until(lambda: js(page, "!!document.querySelector('.trans-shot')") or st(page, "state.currentPage") == 1, timeout=6, msg="page 1 turns by itself")
    check(js(page, "!!document.querySelector('.trans-shot')") or st(page, "state.currentPage") == 1, "full screen reading: page 1 turns by itself after its second")
    wait_until(lambda: st(page, "state.currentPage") == 1 and not js(page, "!!document.querySelector('.trans-shot')"), timeout=6, msg="on page 2")
    page.keyboard.press("ArrowRight"); time.sleep(0.15)
    check(js(page, "!!document.querySelector('.trans-shot')"), "the arrow key plays the page's wipe")
    shot(page, "08-transition-playing")
    time.sleep(1.3)
    check(st(page, "state.currentPage") == 2 and not js(page, "!!document.querySelector('.trans-shot')"), "and ends on the next page")
    page.keyboard.press("Escape"); time.sleep(0.3)
    page.context.close()

    # ---------- a file's own transitions play too
    page = new_page(browser)
    open_file(page, saved)
    js(page, "(async () => { const v = await import('./src/viewtools.js'); window.__tr = await v.transitionFor(1); })()"); time.sleep(0.5)
    tr = js(page, "window.__tr")
    check(tr and tr["s"] == "Wipe" and tr["di"] == 180, f"opened again, the file's own transitions are read ({tr})")
    page.context.close()

    # ---------- Favourites
    page = new_page(browser)
    open_file(page, SAMPLE)
    tab(page, "favs")
    check("right-click" in js(page, "document.querySelector('#rbpanel').innerText"), "Favourites: empty at first, it says how to fill it")
    tab(page, "view")
    page.click('#rbpanel [data-action="loupe"]', button="right")
    page.click("#menu [role^=menuitem]:has-text('Add to Favourites')"); time.sleep(0.3)
    tab(page, "home")
    page.click('#rbpanel [data-tool], #rbpanel [data-action] >> nth=0', button="right")
    page.click("#menu [role^=menuitem]:has-text('Add to Favourites')"); time.sleep(0.3)
    tab(page, "favs")
    fav = js(page, "[...document.querySelectorAll('#rbpanel .rb-btn')].map((b) => b.dataset.action || b.dataset.tool)")
    check(len(fav) == 2 and fav[0] == "loupe", f"right-click a button, Add to Favourites: it is on the Favourites tab ({fav})")
    page.click('#rbpanel [data-action="loupe"]'); time.sleep(0.3)
    check(js(page, "!!document.querySelector('.loupe')"), "and works from there")
    page.click('#rbpanel [data-action="loupe"]'); time.sleep(0.2)
    shot(page, "09-favourites")
    page.reload(); page.wait_for_selector("#rail [role=tab]")
    open_file(page, SAMPLE)
    tab(page, "favs")
    check(js(page, "document.querySelectorAll('#rbpanel .rb-btn').length") == 2, "kept for next time")
    page.click('#rbpanel [data-action="loupe"]', button="right")
    page.click("#menu [role^=menuitem]:has-text('Remove from Favourites')"); time.sleep(0.3)
    check(js(page, "document.querySelectorAll('#rbpanel .rb-btn').length") == 1, "Remove from Favourites")
    found = []
    axe_scan(page, "favourites", found)
    check(not found, f"axe-core finds nothing on the Favourites tab {found[:3]}")
    page.context.close()

    # ---------- dark mode
    page = new_page(browser, dark=True)
    open_file(page, SAMPLE)
    action(page, "view", "textview")
    wait_until(lambda: js(page, "document.querySelectorAll('.tv-page p').length") > 2, msg="text view filled")
    found = []
    axe_scan(page, "text view dark", found)
    check(not found, f"axe-core finds nothing in Text view in dark mode {found[:3]}")
    shot(page, "10-text-view-dark")
    page.context.close()
    browser.close()

real = [e for e in errors if "favicon" not in e]
check(not real, f"no errors in the console {real[:3]}")
print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
