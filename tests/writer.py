"""Writer test: python3 tests/writer.py [base-url] [out-dir]
Writes a document in Write a document (headings, bold, lists, a table, a picture with its description,
a link, a page break, pasted text from a word processor) and checks the PDF it makes: tagged for screen
readers (PDF/UA-1, the right structure, the picture's description, the language and title), page numbers,
heading levels that never skip, the draft kept after a restart, the letter template, the archive option
(PDF/A-2a) and the serif font."""
import os, sys, time, datetime
import pikepdf
from pypdf import PdfReader
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-shots"
os.makedirs(OUT, exist_ok=True)
PHOTO = os.path.join(OUT, "writer-photo.png")
im = Image.new("RGB", (800, 500), (29, 107, 71)); ImageDraw.Draw(im).ellipse((250, 100, 550, 400), fill=(255, 212, 0)); im.save(PHOTO)
errors, failures = [], []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)


def wait_until(fn, timeout=90, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn(): return True
        time.sleep(0.2)
    raise TimeoutError("timeout waiting for " + msg)


def toasts(page): return page.evaluate("[...document.querySelectorAll('#toasts > *')].map(t => t.textContent).join(' | ')")
def tabs(page): return page.evaluate("document.querySelectorAll('#docName .doctab').length")


def download(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    out = os.path.join(OUT, name)
    dl.value.save_as(out)
    return out


def tags(pdf):
    out = []
    def walk(o):
        if isinstance(o, pikepdf.Dictionary) and "/S" in o: out.append(str(o.S)[1:] + ("+alt" if "/Alt" in o else ""))
        k = o.get("/K") if isinstance(o, pikepdf.Dictionary) else None
        for c in (k if isinstance(k, pikepdf.Array) else [k] if isinstance(k, pikepdf.Dictionary) else []): walk(c)
    walk(pdf.Root.StructTreeRoot)
    return out


def make_pdf(page):
    before = tabs(page)
    page.click("dialog.writer .wr-head button.primary")
    wait_until(lambda: tabs(page) == before + 1 and page.evaluate("document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg="the PDF in a tab")
    time.sleep(0.6)


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.on("console", lambda m: m.type in ("error", "warning") and errors.append(f"{m.type}: {m.text}"))
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(BASE); page.wait_for_selector(".task")

    page.click("#rail button[data-tool=write]")
    page.wait_for_selector("dialog.writer[open] .wr-page")
    check(page.evaluate("document.querySelectorAll('.wr-ribbon .wr-grp[role=group]').length") == 7 and not page.query_selector(".wr-side"),
          "the Write button in the tool bar opens Write a document, with a ribbon of 7 groups and no side panel")
    page.click("dialog.writer .wr-back"); time.sleep(0.2)
    page.click(".task:has-text('Write a document')")
    page.wait_for_selector("dialog.writer[open] .wr-page")
    check(True, "the start screen opens Write a document")
    page.click("dialog.writer .wr-head button.primary"); time.sleep(0.4)
    check("Write something first" in toasts(page) or "title first" in toasts(page), "an empty document asks for something first")

    # ---- writing
    page.click(".wr-page")
    page.click(".wr-tile[data-style=h1]"); page.keyboard.type("Report on the new website"); page.keyboard.press("Enter")
    page.keyboard.press("ArrowUp"); time.sleep(0.2)
    check(page.get_attribute(".wr-tile[data-style=h1]", "aria-pressed") == "true" and page.get_attribute(".wr-tile[data-style=p]", "aria-pressed") == "false",
          "the style gallery shows the style where you are typing")
    page.keyboard.press("ArrowDown")
    page.click(".wr-tile[data-style=p]")
    page.keyboard.type("This report sums up the "); page.keyboard.press("Control+b"); page.keyboard.type("important"); page.keyboard.press("Control+b")
    page.keyboard.type(" points for Elif and Ionuț."); page.keyboard.press("Enter")
    page.click(".wr-tile[data-style=h3]"); page.keyboard.type("What changed"); page.keyboard.press("Enter")
    page.click(".wr-tile[data-style=p]")
    page.click("button[aria-label='Bulleted list']"); page.keyboard.type("A faster start page"); page.keyboard.press("Enter")
    page.keyboard.type("Readable on phones"); page.keyboard.press("Enter"); page.keyboard.press("Enter")
    page.click(".wr-ribbon button:has-text('Table')"); page.wait_for_selector(".wr-form"); page.click(".wr-form button.primary"); time.sleep(0.3)
    page.keyboard.type("Page"); page.keyboard.press("Control+End")
    with page.expect_file_chooser() as fc: page.click(".wr-ribbon button:has-text('Picture')")
    fc.value.set_files(PHOTO); page.wait_for_selector(".wr-form input[name=alt]")
    page.click(".wr-form button.primary"); time.sleep(0.3)
    check(page.is_visible(".wr-form input[name=alt]"), "a picture needs a description (or to be marked as decoration)")
    page.fill(".wr-form input[name=alt]", "A yellow sun on a green field"); page.click(".wr-form button.primary"); time.sleep(0.3)
    page.keyboard.press("Control+End")
    page.click(".wr-ribbon button:has-text('Link')"); page.fill(".wr-form input[name=url]", "anchor-pdf.github.io"); page.click(".wr-form button.primary"); time.sleep(0.3)
    page.keyboard.press("Control+End"); page.keyboard.press("Enter")
    page.click(".wr-ribbon button:has-text('Page break')"); time.sleep(0.2)
    page.keyboard.type("The second page.")
    # pasting from a word processor: bold and italic kept, the rest of its styling and anything active dropped
    page.evaluate("""(() => { const dt = new DataTransfer();
      dt.setData('text/html', '<p style="color:red">Pasted <span style="font-weight:700">bold</span> and <span style="font-style:italic">italic</span></p><script>window.pwned=1</script><b style="font-weight:normal" id="docs-internal-guid-1"><span>from Google Docs</span></b><img src="x" onerror="window.pwned=2">');
      document.querySelector('.wr-page').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()""")
    html = page.evaluate("document.querySelector('.wr-page').innerHTML")
    pasted = page.evaluate("""(() => { const e = document.querySelector('.wr-page');
      return { bold: [...e.querySelectorAll('strong, b')].some(x => x.textContent === 'bold'), italic: [...e.querySelectorAll('em, i')].some(x => x.textContent === 'italic'),
        loose: [...e.childNodes].filter(n => n.nodeType === 3 && n.nodeValue.trim()).length, google: [...e.querySelectorAll('p')].some(p => p.textContent === 'from Google Docs'),
        size: getComputedStyle([...e.querySelectorAll('strong')].find(x => x.textContent === 'bold')).fontSize === getComputedStyle(e).fontSize }; })()""")
    check(pasted["bold"] and pasted["italic"] and pasted["size"] and "pwned" not in html and "onerror" not in html and "color:red" not in html and 'src="x"' not in html
          and not page.evaluate("Boolean(window.pwned)"), f"pasted text keeps bold and italic in the page's size, and loses scripts, styles and pictures ({pasted})")
    check(pasted["google"] and pasted["loose"] == 0, "pasted text outside a paragraph becomes a paragraph of its own")
    # Word: its lists are paragraphs with a bullet or number typed in front, and its styles come along in the clipboard
    page.keyboard.press("Control+End"); page.keyboard.press("Enter")
    page.evaluate("""(() => { const dt = new DataTransfer();
      dt.setData('text/html', `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0cm}</style></head><body>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Word bullet one<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Word bullet two<o:p></o:p></p>
<p class=MsoNormal>Between the lists</p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l1 level1 lfo2'><![if !supportLists]><span><span style='mso-list:Ignore'>1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Word step one<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l1 level1 lfo2'><![if !supportLists]><span><span style='mso-list:Ignore'>2.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Word step two<o:p></o:p></p>
</body></html>`);
      document.querySelector('.wr-page').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()""")
    word = page.evaluate("""(() => { const e = document.querySelector('.wr-page');
      const list = (sel) => [...e.querySelectorAll(sel)].map(l => [...l.children].map(li => li.textContent.trim()));
      return { ul: list('ul'), ol: list('ol'), junk: /MsoNormal|margin:0cm|·/.test(e.textContent) }; })()""")
    check(["Word bullet one", "Word bullet two"] in word["ul"] and ["Word step one", "Word step two"] in word["ol"] and not word["junk"],
          f"a bulleted and a numbered list pasted from Word stay lists, without Word's bullets and styles ({word})")
    page.click(".wr-page"); page.keyboard.press("Control+End"); page.keyboard.press("Enter"); page.keyboard.type("Typed by mistake")
    page.click("dialog.writer .wr-head button[aria-label='Undo']"); time.sleep(0.2)
    gone = "Typed by mistake" not in page.inner_text(".wr-page")
    page.click("dialog.writer .wr-head button[aria-label='Redo']"); time.sleep(0.2)
    back = "Typed by mistake" in page.inner_text(".wr-page")
    page.click("dialog.writer .wr-head button[aria-label='Undo']"); time.sleep(0.2)
    check(gone and back and "Typed by mistake" not in page.inner_text(".wr-page"), "Undo and Redo in the title bar")
    page.fill("#wrTitle", "Report on the new website")
    page.screenshot(path=os.path.join(OUT, "writer.png"))
    make_pdf(page)
    bar = page.inner_text("#noticebar") if page.is_visible("#noticebar") else ""
    check("Made with Write a document" in bar and "PDF/UA-1" in bar, f"the notice says how it was made ({bar[:80]})")
    check(page.evaluate("document.querySelector('#docName .doctab.active .dt-name').textContent") == "Report on the new website", "the tab is named after the title")
    out = download(page, "writer.pdf")
    pdf = pikepdf.open(out)
    xmp = pdf.open_metadata()
    tg = tags(pdf)
    txt = "\n".join(p.extract_text() or "" for p in PdfReader(out).pages)
    WORDS = ("Report on the new website", "Elif", "Ionuț", "A faster start page", "The second page.", "Pasted", "from Google Docs", "Word bullet two", "Between the lists", "Word step two")
    check(xmp.get("pdfuaid:part") == "1" and str(pdf.Root.get("/Lang")) == "en" and "Report on the new website" in str(xmp.get("dc:title")),
          "the PDF declares PDF/UA-1, with its language and title")
    check(tg.count("H1") == 1 and "H2" in tg and "H3" not in tg, f"heading levels never skip: Heading 3 after Heading 1 became level 2 ({[x for x in tg if x.startswith('H')]})")
    check(all(x in tg for x in ("P", "Strong", "L", "LI", "Table", "TH", "TD", "Link")) and "Figure+alt" in tg, f"paragraphs, bold, the list, the table with its header, the link and the described picture are tagged ({sorted(set(tg))})")
    check(len(pdf.pages) == 2 and "1/2" in txt and "2/2" in txt, f"the page break makes a second page, both numbered ({len(pdf.pages)} pages)")
    check(all(w in txt for w in WORDS), "all the text is in the PDF" + str([w for w in WORDS if w not in txt]))
    links = [str(a.A.URI) for p in pdf.pages for a in p.get("/Annots", []) if "/A" in a and "/URI" in a.A]
    check("https://anchor-pdf.github.io" in links, f"the link points to the address typed ({links})")

    # ---- the draft is kept: Edit the text, and after a restart
    page.click("#noticebar button:has-text('Edit the text')")
    page.wait_for_selector("dialog.writer[open] .wr-page")
    check("The second page." in page.inner_text(".wr-page"), "Edit the text opens the writer with the text")
    page.click("dialog.writer .wr-back"); time.sleep(0.3)
    page.reload(); page.wait_for_selector(".task")
    page.click(".task:has-text('Write a document')"); page.wait_for_selector("dialog.writer[open] .wr-page")
    check("The second page." in page.inner_text(".wr-page") and page.input_value("#wrTitle") == "Report on the new website" and page.evaluate("Boolean(document.querySelector('.wr-page img[alt]'))"),
          "after a restart the draft is still there, title and picture included")

    # ---- the letter, the archive option and the serif font
    page.click(".wr-ribbon button:has-text('Letter')"); page.wait_for_selector(".wr-form .wr-q")
    page.click(".wr-form button.primary"); time.sleep(0.3)
    today = datetime.date.today()
    letter = page.inner_text(".wr-page")
    check("Dear Sir or Madam," in letter and f"{today.day} {today.strftime('%B')} {today.year}" in letter and "Kind regards," in letter, "Letter starts a letter with today's date, after asking before it replaces the text" + ("" if "Kind regards," in letter else f" ({letter[:300]!r})"))
    page.fill("#wrTitle", "Letter to the city")
    page.check(".wr-archive")
    page.select_option(".wr-font", "Caladea")
    make_pdf(page)
    out = download(page, "writer-letter.pdf")
    q = pikepdf.open(out)
    x = q.open_metadata()
    fonts = {str(f.get("/BaseFont")) for p in q.pages for f in p.Resources.get("/Font", {}).values()}
    check(x.get("pdfaid:part") == "2" and x.get("pdfaid:conformance") == "A" and x.get("pdfuaid:part") == "1", f"the archive option adds PDF/A-2a ({x.get('pdfaid:part')}{x.get('pdfaid:conformance')})")
    check(any("Caladea" in f for f in fonts), f"the serif font is Caladea ({sorted(fonts)})")

    # ---- on a phone: the ribbon is one row you swipe sideways, nothing sticks out
    phone = browser.new_context(viewport={"width": 390, "height": 844}, bypass_csp=os.environ.get("CSP") != "1").new_page()
    phone.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    phone.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    phone.goto(BASE); phone.wait_for_selector(".task")
    phone.click(".task:has-text('Write a document')"); phone.wait_for_selector("dialog.writer[open] .wr-page"); time.sleep(0.4)
    lay = phone.evaluate("""(() => { const d = document.querySelector('dialog.writer'), p = d.querySelector('.wr-page').getBoundingClientRect(), r = d.querySelector('.wr-ribbon');
      const head = [...d.querySelectorAll('.wr-head > *')].filter((e) => e.offsetWidth).map((e) => e.getBoundingClientRect().right);
      return { wide: Math.max(d.scrollWidth, document.documentElement.scrollWidth) - innerWidth, ribbon: Math.round(r.getBoundingClientRect().height), swipes: r.scrollWidth > r.clientWidth,
        head: Math.round(Math.max(...head)) <= innerWidth, page: Math.round(p.width), top: Math.round(p.top) }; })()""")
    phone.screenshot(path=os.path.join(OUT, "writer-phone.png"))
    check(lay["wide"] <= 0 and lay["ribbon"] <= 60 and lay["swipes"] and lay["head"] and lay["page"] <= 390 and lay["top"] < 160,
          f"on a phone the ribbon is one row to swipe, the title bar fits and the page keeps the screen ({lay})")

    # ---- offline before the engine was ever downloaded: a clear message, and the text stays
    off = browser.new_context(viewport={"width": 1400, "height": 900}, service_workers="block", bypass_csp=os.environ.get("CSP") != "1").new_page()
    off.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    off.route("**/vendor/typst/**", lambda r: r.abort())
    off.goto(BASE); off.wait_for_selector(".task")
    off.click(".task[data-task=writer]"); off.wait_for_selector("dialog.writer[open] .wr-page")
    off.click(".wr-page"); off.keyboard.type("Written without a connection"); off.fill("#wrTitle", "Offline")
    off.click("dialog.writer .wr-head button.primary")
    wait_until(lambda: "could not be downloaded" in toasts(off), timeout=30, msg="the message about the engine")
    check("connect to the internet" in toasts(off) and off.is_visible("dialog.writer[open]") and "Written without a connection" in off.inner_text(".wr-page"),
          "offline before the first use: it says to connect once, and the text stays in the writer")
    browser.close()

print("\n".join(errors) or "no console errors or warnings")
print("\nall passed" if not failures and not errors else f"\n{len(failures)} FAILED")
sys.exit(1 if failures or errors else 0)
