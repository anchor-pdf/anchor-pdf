"""Interface languages: every offered language loads, fills the screen without cut-off names,
shows no unfilled {placeholders}, and opens its panels without errors.

Run with the app served at http://127.0.0.1:8765/ (or pass another base URL)."""
import sys, os, re, time
from playwright.sync_api import sync_playwright
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
FIX = os.path.join(os.path.dirname(__file__), "fixtures")
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-shots"
os.makedirs(OUT, exist_ok=True)
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


src = open(os.path.join(os.path.dirname(__file__), "..", "src", "i18n.js"), encoding="utf-8").read()
shipped = re.search(r"const SHIPPED = \[([^\]]*)\]", src).group(1)
langs = [l for l in re.findall(r'"(\w+)"', shipped) if l != "en"]

CUT = "[...document.querySelectorAll('#rail button .lbl')].filter((s) => s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1).map((s) => s.textContent)"
# At the standard text size every tool fits without scrolling; with larger text the tool bar may scroll,
# but no name may be cut off.
LARGE = float(os.environ.get("TEXT_SIZE") or 1) > 1
FITS = "true" if LARGE else "(() => { const r = document.querySelector('#rail'); return r.scrollHeight <= r.clientHeight; })()"
LABELS = "[...document.querySelectorAll('#rail button .lbl')].map((s) => s.textContent)"
# Write a document: every label, button and option, and whether any of them is cut off
WRITER = """(() => { const d = document.querySelector('dialog.writer');
  const txt = (els) => [...els].map((e) => (e.getAttribute('aria-label') || e.textContent).trim()).filter(Boolean);
  return [...txt(d.querySelectorAll('.wr-head button, .wr-kept, .wr-ribbon button, .wr-grp-label, .wr-ribbon label.check')),
    d.querySelector('#wrTitle').placeholder, d.querySelector('.wr-author').placeholder]; })()"""
WRITER_CUT = """(() => { const d = document.querySelector('dialog.writer');
  return [...d.querySelectorAll('.wr-head button, .wr-ribbon button, .wr-ribbon label, .wr-ribbon select, .wr-grp-label, .wr-tile span')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim().slice(0, 30))
    .concat(d.scrollWidth > innerWidth ? ['the dialog is wider than the window'] : []); })()"""

with sync_playwright() as p:
    browser = p.firefox.launch() if os.environ.get("BROWSER") == "firefox" else p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    english = None
    for lang in ["en"] + langs:
        ctx = browser.new_context(viewport={"width": 1366, "height": 768}, bypass_csp=os.environ.get("CSP") != "1")
        ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
        if lang != "en":
            ctx.add_init_script(f"localStorage.setItem('anchor-pdf:lang', '{lang}')")
        if os.environ.get("TEXT_SIZE"):  # e.g. TEXT_SIZE=1.5: the largest interface text in Appearance
            ctx.add_init_script(f"localStorage.setItem('anchor-pdf:text-size', '{os.environ['TEXT_SIZE']}')")
        page = ctx.new_page()
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(BASE)
        page.wait_for_selector(".task")
        page.click(".task[data-task=writer]"); page.wait_for_selector("dialog.writer[open] .wr-page"); time.sleep(0.3)
        writer = page.evaluate(WRITER)
        if lang == "en":
            english_writer = set(writer)
        else:
            same = [x for x in writer if x in english_writer and x not in ("Link", "Document", "Font", "Styles", "Page")]  # the same word in some languages
            check(not same, f"{lang}: Write a document is translated (still English: {same})")
            check(not re.search(r"\{[A-Za-z0-9]+\}", " ".join(writer)), f"{lang}: Write a document has no unfilled placeholders")
            check(not page.evaluate(WRITER_CUT), f"{lang}: nothing in Write a document is cut off {page.evaluate(WRITER_CUT)}")
        page.click("dialog.writer .wr-back"); time.sleep(0.2)
        if lang == "en":
            page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
            page.wait_for_selector(".page > canvas[data-rendered]")
            english = page.evaluate(LABELS)
            ctx.close()
            continue
        check(page.evaluate("document.documentElement.lang").startswith(lang), f"{lang}: the page says it is in {lang}")
        start = page.inner_text("body")
        check(not re.search(r"\{[A-Za-z0-9]+\}", start), f"{lang}: no unfilled {{placeholders}} on the start screen")
        page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
        page.wait_for_selector(".page > canvas[data-rendered]")
        time.sleep(0.4)
        labels = page.evaluate(LABELS)
        same = [a for a, b in zip(labels, english) if a == b and a not in ("OCR",)]
        check(len(same) <= 1, f"{lang}: the tool names are translated (still English: {same})")
        check(page.evaluate(FITS) and not page.evaluate(CUT), f"{lang}: the wide tool bar fits at 1366 x 768 and no name is cut off {page.evaluate(CUT)}")
        page.screenshot(path=os.path.join(OUT, f"i18n-{lang}.png"))
        page.evaluate("document.querySelector('#rail .rail-toggle').click()")
        time.sleep(0.3)
        check(page.evaluate(FITS) and not page.evaluate(CUT), f"{lang}: the narrow tool bar fits too {page.evaluate(CUT)}")
        # a few panels and dialogs
        page.click("#rail button[data-tool='hiddeninfo']")
        page.wait_for_selector("#sidepanel .safe", timeout=20000)
        page.wait_for_function("!document.querySelector('#sidepanel').innerText.includes('…') || document.querySelector('#sidepanel .safe-section')", timeout=20000)
        time.sleep(0.5)
        panel = page.inner_text("#sidepanel")
        check(not re.search(r"\{[A-Za-z0-9]+\}", panel), f"{lang}: the Hidden information panel has no unfilled placeholders")
        page.keyboard.press("Control+k")
        page.wait_for_selector(".cmd-input")
        page.keyboard.press("Escape")
        page.click("#btnMenu")
        menu = page.inner_text("#menu")
        check(not re.search(r"\{[A-Za-z0-9]+\}", menu), f"{lang}: the menu has no unfilled placeholders")
        page.keyboard.press("Escape")
        check(not errors, f"{lang}: no console errors or warnings {errors[:2]}")
        ctx.close()
    browser.close()

print()
print("ALL PASSED" if not failures else f"{len(failures)} FAILED")
sys.exit(1 if failures else 0)
