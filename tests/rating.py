"""The rating question (1.22): python3 tests/rating.py [base-url] [out-dir]
After a save, once the app has been used on 3 different days, a small card asks for a rating in the Microsoft
Store. The Store version opens the Store's own review page, a browser on Windows the Store's web page. "Not now"
asks again after a week, "No thanks" after two weeks, "Rate it" never again. Not on other systems, not in read mode.
The menu and Ctrl+K have "Rate Anchor PDF" on Windows."""
import sys, os, time, json
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-rating"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "tests", "fixtures")
AXE = os.path.join(ROOT, "node_modules", "axe-core", "axe.min.js")
SAMPLE = os.path.join(FIX, "sample.pdf")
os.makedirs(OUT, exist_ok=True)
failures, errors = [], []
WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0"
LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"
DAY = 86400000
STORE_PAGE = "https://apps.microsoft.com/detail/9NMV7PZ5C9TT"
STORE_REVIEW = "ms-windows-store://review/?ProductId=9NMV7PZ5C9TT"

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

# window.open and links to the Store are recorded instead of followed
CATCH = """
window.__opened = [];
window.open = (u) => { window.__opened.push(String(u)); return null; };
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () { if (this.href.startsWith('ms-windows-store:')) { window.__opened.push(this.href); return; } return click.call(this); };
"""

def days_ago(n):
    t = time.localtime(time.time() - n * 86400)
    return "%04d-%02d-%02d" % (t.tm_year, t.tm_mon, t.tm_mday)

def new_page(browser, ua=WIN_UA, seed=None, store=False):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, bypass_csp=True, user_agent=ua, accept_downloads=True)
    ctx.add_init_script(CATCH)
    if seed is not None: ctx.add_init_script("localStorage.setItem('anchor-pdf:rating', %s)" % json.dumps(json.dumps(seed)))
    if store: ctx.add_init_script("Object.defineProperty(Document.prototype, 'referrer', { get: () => 'app-info://platform/microsoft-store' });")
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail button")
    return page

def open_file(page, path=SAMPLE):
    page.set_input_files("#filePicker", [path])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg="rendered")
    time.sleep(0.5)

def save_pdf(page, name="rated.pdf"):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    dl.value.save_as(os.path.join(OUT, name))

def card(page, wait=4.0):
    t0 = time.time()
    while time.time() - t0 < wait:
        if js(page, "Boolean(document.querySelector('.rate-card'))"): return True
        time.sleep(0.2)
    return False

def stored(page):
    return js(page, "JSON.parse(localStorage.getItem('anchor-pdf:rating') || '{}')")

def opened(page):
    return js(page, "window.__opened")

with sync_playwright() as p:
    b = p.chromium.launch()
    ready = {"days": [days_ago(2), days_ago(1)], "saves": 0}

    # 1. a browser on Windows, the third day of use: after the save the card asks, with the Store's web page
    page = new_page(b, seed=ready)
    open_file(page)
    check(len(stored(page).get("days", [])) == 3, "opening a document counts today as a day of use (3 days)")
    check(not card(page, 0.5), "no card before a save")
    save_pdf(page)
    check(card(page), "after the save on the third day the card asks for a rating")
    text = js(page, "document.querySelector('.rate-card').textContent")
    check("Do you like Anchor PDF?" in text and "also in the Microsoft Store" in text, "browser text: the app is also in the Microsoft Store")
    check(js(page, "document.querySelector('.rate-card button.primary').textContent") == "Open the Store page", "browser button: Open the Store page")
    check(js(page, "document.activeElement?.closest('.rate-card') == null"), "the card does not take the keyboard focus away from the page")
    r = js(page, "(() => { const r = document.querySelector('.rate-card').getBoundingClientRect(); return { right: innerWidth - r.right, bottom: innerHeight - r.bottom, w: r.width }; })()")
    check(r["right"] <= 20 and 40 <= r["bottom"] <= 80 and r["w"] <= 362, f"the card sits bottom right above the status bar ({r})")
    page.screenshot(path=os.path.join(OUT, "rating-browser.png"))
    if os.path.exists(AXE):
        page.add_script_tag(path=AXE)
        res = js(page, "(async () => (await axe.run(document.querySelector('.rate-card'))).violations.map((v) => v.id + ': ' + v.nodes.length))()")
        check(not res, f"axe-core finds no problems in the card ({res})")
    page.click(".rate-card button.primary")
    check(opened(page) == [STORE_PAGE], f"Open the Store page opens {STORE_PAGE} ({opened(page)})")
    check(stored(page).get("rated") is True and not js(page, "Boolean(document.querySelector('.rate-card'))"), "after rating the card closes and remembers it")
    save_pdf(page, "again.pdf")
    check(not card(page, 3.5), "after Rate it the card never asks again")
    # the menu and Ctrl+K keep the way to the Store
    page.click("#btnMenu"); time.sleep(0.3)
    items = js(page, "[...document.querySelectorAll('[role=menuitem]')].map((e) => e.textContent.trim())")
    check("Rate Anchor PDF" in items, "the ⋯ menu has Rate Anchor PDF on Windows")
    page.click("[role=menuitem]:has-text('Rate Anchor PDF')"); time.sleep(0.2)
    check(opened(page)[-1] == STORE_PAGE, "the menu entry opens the Store page in a browser")
    page.keyboard.press("Control+k"); time.sleep(0.3)
    page.keyboard.type("rate"); time.sleep(0.4)
    hits = js(page, "document.querySelector('.cmdk, #commands, [role=listbox]')?.textContent || ''")
    check("Rate Anchor PDF" in hits, "Ctrl+K finds Rate Anchor PDF")
    page.keyboard.press("Escape")
    page.context.close()

    # 2. Not now: again after a week; Esc and the close button count as Not now
    page = new_page(b, seed=ready)
    open_file(page); save_pdf(page)
    check(card(page), "card for Not now")
    t0 = int(time.time() * 1000)
    page.click(".rate-card button:has-text('Not now')")
    nxt = stored(page).get("next", 0)
    check(abs(nxt - t0 - 7 * DAY) < 60000, f"Not now asks again after 7 days ({(nxt - t0) / DAY:.2f} days)")
    save_pdf(page, "b.pdf")
    check(not card(page, 3.5), "no card again within the week")
    js(page, "(() => { const s = JSON.parse(localStorage.getItem('anchor-pdf:rating')); s.next = Date.now() - 1000; localStorage.setItem('anchor-pdf:rating', JSON.stringify(s)); })()")
    save_pdf(page, "c.pdf")
    check(card(page), "after the week the card asks again")
    page.keyboard.press("Tab")  # into the page; Esc on the card closes it
    page.focus(".rate-card button.primary"); page.keyboard.press("Escape")
    check(not js(page, "Boolean(document.querySelector('.rate-card'))") and abs(stored(page).get("next", 0) - int(time.time() * 1000) - 7 * DAY) < 60000, "Esc closes the card like Not now")
    page.context.close()

    # 3. No thanks: again after two weeks
    page = new_page(b, seed=ready)
    open_file(page); save_pdf(page)
    check(card(page), "card for No thanks")
    t0 = int(time.time() * 1000)
    page.click(".rate-card button:has-text('No thanks')")
    nxt = stored(page).get("next", 0)
    check(abs(nxt - t0 - 14 * DAY) < 60000, f"No thanks asks again after 14 days ({(nxt - t0) / DAY:.2f} days)")
    check(not stored(page).get("rated"), "No thanks is not counted as rated")
    page.context.close()

    # 4. too early: only 2 days of use, or no save yet
    page = new_page(b, seed={"days": [days_ago(1)], "saves": 0})
    open_file(page); save_pdf(page)
    check(not card(page, 3.5), "no card after only 2 days of use")
    page.context.close()

    # 5. read mode: the card waits
    page = new_page(b, seed=ready)
    open_file(page)
    page.keyboard.press("Control+h"); time.sleep(0.4)
    page.keyboard.press("Control+s")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    dl.value.save_as(os.path.join(OUT, "readmode.pdf"))
    check(not card(page, 3.5), "no card in read mode")
    page.context.close()

    # 6. other systems: no card, no menu entry
    page = new_page(b, ua=LINUX_UA, seed=ready)
    open_file(page); save_pdf(page)
    check(not card(page, 3.5), "no card outside Windows (the Microsoft Store is a Windows thing)")
    page.click("#btnMenu"); time.sleep(0.3)
    items = js(page, "[...document.querySelectorAll('[role=menuitem]')].map((e) => e.textContent.trim())")
    check("Rate Anchor PDF" not in items, "no Rate Anchor PDF in the menu outside Windows")
    page.context.close()

    # 7. the Microsoft Store version: its own review page
    page = new_page(b, seed=ready, store=True)
    open_file(page); save_pdf(page)
    check(card(page), "the Store version asks too")
    text = js(page, "document.querySelector('.rate-card').textContent")
    check("A rating or a short review in the Microsoft Store" in text, "Store text: a rating or a short review")
    check(js(page, "document.querySelector('.rate-card button.primary').textContent") == "Rate it", "Store button: Rate it")
    page.screenshot(path=os.path.join(OUT, "rating-store.png"))
    page.click(".rate-card button.primary")
    check(opened(page) == [STORE_REVIEW], f"Rate it opens the Store's review page ({opened(page)})")
    page.click("#btnMenu"); time.sleep(0.3)
    page.click("[role=menuitem]:has-text('Rate Anchor PDF')"); time.sleep(0.2)
    check(opened(page)[-1] == STORE_REVIEW, "the menu entry opens the review page in the Store version")
    page.context.close()

    # 8. Dutch
    page = new_page(b, seed=ready)
    js(page, "localStorage.setItem('anchor-pdf:lang', 'nl')"); page.reload(); page.wait_for_selector("#rail button")
    open_file(page); save_pdf(page)
    check(card(page), "Dutch: the card asks")
    check("Bevalt Anchor PDF je?" in js(page, "document.querySelector('.rate-card').textContent"), "Dutch text")
    page.screenshot(path=os.path.join(OUT, "rating-nl.png"))
    page.context.close()
    b.close()

errs = [e for e in errors if "favicon" not in e]
check(not errs, f"no console errors ({errs[:3]})")
print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
