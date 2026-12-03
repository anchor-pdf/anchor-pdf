"""Bookmarks, links, page size, the clipboard and polygons (1.21): python3 tests/navtools.py [base-url] [out-dir]
Bookmarks added, renamed, moved, deleted and searched, made from the headings or one per combined file, and kept
when pages are reordered; links drawn to a web address or a page, and made from the addresses in the text; pages
given a new size with what was added on them; a picture of part of a page on the clipboard, pasting pictures, text
and items, a PDF made from the clipboard; polygons. Saved files are read back with PyMuPDF."""
import sys, os, time
from playwright.sync_api import sync_playwright
import pymupdf

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-navtools"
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
    js(page, "document.querySelectorAll('.toast').forEach((e) => e.remove())")
    page.screenshot(path=os.path.join(OUT, name + ".png"))

def new_page(browser, clipboard=False):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, bypass_csp=True, accept_downloads=True)
    if clipboard: ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE.rstrip("/"))
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.goto(BASE)
    page.wait_for_selector("#rail [role=tab]")
    return page

def open_files(page, *names):
    page.set_input_files("#filePicker", [n if os.path.isabs(n) else os.path.join(FIX, n) for n in names])
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{names} rendered")
    time.sleep(0.8)

def tab(page, name):
    if js(page, f"document.querySelector('#rbtab-{name}').getAttribute('aria-selected')") != "true":
        page.click(f"#rbtab-{name}"); time.sleep(0.15)

def action(page, tab_name, act):
    tab(page, tab_name)
    page.click(f'#rbpanel [data-action="{act}"]')
    time.sleep(0.4)

def tool(page, tab_name, tl):
    tab(page, tab_name)
    page.click(f'#rbpanel [data-tool="{tl}"]')
    time.sleep(0.25)

def st(page, expr):
    return js(page, f"(async () => {{ const {{ state }} = await import('./src/state.js'); return {expr}; }})()")

def toasts(page):
    return js(page, "[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')")

def save_pdf(page, name):
    page.click("#btnDownload")
    page.wait_for_selector("dialog[open] #dlName")
    with page.expect_download(timeout=60000) as dl:
        page.click("dialog[open] footer button.primary")
    path = os.path.join(OUT, name)
    dl.value.save_as(path)
    return path

def titles(page):
    return js(page, "[...document.querySelectorAll('#outline .ol-item')].map((b) => b.textContent)")

def toc(path):
    with pymupdf.open(path) as d:
        return [(lvl, title, pg) for lvl, title, pg, *_ in d.get_toc(simple=False)]

def client(page, i, x, y):
    """Screen point of page i (0-based) at (x, y) page points."""
    r = js(page, f"(async () => {{ const {{ state }} = await import('./src/state.js'); const el = document.querySelector(`#pages .page[data-key='${{state.pages[{i}].key}}']`); const b = el.getBoundingClientRect(); return {{ x: b.left, y: b.top, z: b.width / state.pages[{i}].w }}; }})()")
    return r["x"] + x * r["z"], r["y"] + y * r["z"]

def drag(page, i, x0, y0, x1, y1):
    a, b = client(page, i, x0, y0), client(page, i, x1, y1)
    page.mouse.move(*a); page.mouse.down(); page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, steps=4); page.mouse.move(*b, steps=4); page.mouse.up()
    time.sleep(0.35)

def goto_page(page, i):
    js(page, f"(async () => {{ const v = await import('./src/viewer.js'); v.scrollToPage({i}); }})()")
    time.sleep(0.6)

def objects(page, i, typ=None):
    return st(page, f"(state.objects[state.pages[{i}].key] || []).filter((o) => {('!' + repr(typ) + ' || o.type === ' + repr(typ)) if typ else 'true'})")

def axe_scan(page, label, found):
    page.add_script_tag(path=AXE)
    res = js(page, """async () => {
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ') + ': ' + (n.failureSummary || '').replace(/\\s+/g, ' ').slice(0, 160)) }));
    }""")
    for v in res:
        for n in v["nodes"]: found.append(f"{label}: {v['id']} {n}")

# a page with web and e-mail addresses in its text
URLS = os.path.join(OUT, "addresses.pdf")
with pymupdf.open() as d:
    pg = d.new_page(width=595, height=842)
    pg.insert_text((72, 100), "Read more at https://example.org/guide, or www.example.net.", fontsize=12)
    pg.insert_text((72, 130), "Questions: help@example.com (we answer within a day).", fontsize=12)
    d.save(URLS)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    # ---------- bookmarks: the file's own, searched, added, renamed, moved, deleted, saved
    page = new_page(browser)
    open_files(page, "nav.pdf")
    check(js(page, "!document.querySelector('#tabBookmarks').hidden"), "the Bookmarks tab is there")
    page.click("#tabBookmarks"); time.sleep(0.3)
    check(titles(page) == ["Introduction", "Chapter 1", "Chapter 2", "Section 2.1"], f"the file's bookmarks are listed: {titles(page)}")
    page.fill("#outline .ol-search", "chap"); time.sleep(0.2)
    check(titles(page) == ["Chapter 1", "Chapter 2"], f"searching shows the matching bookmarks: {titles(page)}")
    page.fill("#outline .ol-search", ""); time.sleep(0.2)
    goto_page(page, 2)
    page.locator("#viewer").click(position={"x": 700, "y": 600}); time.sleep(0.1)
    page.keyboard.press("Control+b"); time.sleep(0.4)
    check(js(page, "document.activeElement?.classList.contains('ol-edit')"), "Ctrl+B adds a bookmark and opens its name for typing")
    page.keyboard.press("Control+a"); page.keyboard.type("My mark"); page.keyboard.press("Enter"); time.sleep(0.3)
    check(titles(page) == ["Introduction", "Chapter 1", "Chapter 2", "Section 2.1", "My mark"], f"the new bookmark is named: {titles(page)}")
    check(st(page, "state.settings.bookmarks.at(-1).key === state.pages[2].key"), "it points at the page you are on (page 3)")
    page.keyboard.press("Control+z"); time.sleep(0.3)
    page.keyboard.press("Control+z"); time.sleep(0.3)
    check(titles(page) == ["Introduction", "Chapter 1", "Chapter 2", "Section 2.1"] and st(page, "state.settings.bookmarks") is None, f"undo takes it out again: {titles(page)}")
    page.keyboard.press("Control+y"); time.sleep(0.3)
    page.keyboard.press("Control+y"); time.sleep(0.3)
    check(titles(page)[-1] == "My mark", "redo brings it back")
    page.click("#outline .ol-item:text-is('Chapter 1')"); time.sleep(0.3)
    check(js(page, "(async () => (await import('./src/state.js')).state.currentPage)()") == 1, "clicking a bookmark goes to its page")
    page.focus("#outline .ol-item:text-is('Chapter 1')")
    page.keyboard.press("F2"); time.sleep(0.3)
    page.keyboard.press("Control+a"); page.keyboard.type("First chapter"); page.keyboard.press("Enter"); time.sleep(0.3)
    page.focus("#outline .ol-item:text-is('Introduction')")
    page.keyboard.press("Delete"); time.sleep(0.3)
    page.focus("#outline .ol-item:text-is('Section 2.1')")
    page.keyboard.press("Alt+ArrowLeft"); time.sleep(0.3)
    page.focus("#outline .ol-item:text-is('My mark')")
    page.keyboard.press("Alt+ArrowUp"); time.sleep(0.3)
    check(titles(page) == ["First chapter", "Chapter 2", "Section 2.1", "My mark"] or titles(page) == ["First chapter", "Chapter 2", "My mark", "Section 2.1"], f"renamed, deleted, moved: {titles(page)}")
    page.click("#outline .ol-item:text-is('Chapter 2')", button="right"); time.sleep(0.2)
    check(js(page, "!document.querySelector('#menu').hidden") and "Rename" in page.inner_text("#menu"), "right-click opens the bookmark's menu")
    page.keyboard.press("Escape"); time.sleep(0.2)
    found = []
    axe_scan(page, "bookmarks", found)
    check(not found, f"axe-core finds nothing in the bookmarks {found[:3]}")
    shot(page, "01-bookmarks")
    out = save_pdf(page, "bookmarks.pdf")
    got = toc(out)
    names = [t for _, t, _ in got]
    check(names[:2] == ["First chapter", "Chapter 2"] and "My mark" in names and "Section 2.1" in names and "Introduction" not in names, f"the saved file has these bookmarks: {got}")
    check(dict((t, pg) for _, t, pg in got).get("First chapter") == 2 and dict((t, pg) for _, t, pg in got).get("My mark") == 3, f"each points at its page: {got}")
    page.click("#outline .ol-bar .icon"); time.sleep(0.2)
    page.click("#menu button:has-text('Delete all bookmarks')"); time.sleep(0.3)
    check(titles(page) == [] and js(page, "!!document.querySelector('#outline .ol-empty')"), "Delete all bookmarks leaves an empty list with a way to start")
    out = save_pdf(page, "no-bookmarks.pdf")
    check(toc(out) == [], "the saved file has no bookmarks then")
    page.context.close()

    # ---------- the file's own bookmarks follow their pages (nothing changed in the list)
    page = new_page(browser)
    open_files(page, "nav.pdf")
    action(page, "pages", "reverse"); time.sleep(0.5)
    out = save_pdf(page, "reversed.pdf")
    got = {t: pg for _, t, pg in toc(out)}
    check(got.get("Introduction") == 4 and got.get("Chapter 2") == 2 and got.get("Section 2.1") == 1, f"after Reverse the bookmarks point at the pages' new places: {got}")
    page.context.close()

    # ---------- bookmarks from the headings
    page = new_page(browser)
    open_files(page, "sample.pdf")
    action(page, "edit", "autobookmarks"); time.sleep(1.0)
    check(titles(page) == ["Sample contract - page 1", "Sample contract - page 2", "Sample contract - page 3"], f"three bookmarks made from the headings: {titles(page)}")
    out = save_pdf(page, "headings.pdf")
    check([pg for _, _, pg in toc(out)] == [1, 2, 3], f"they point at pages 1, 2 and 3: {toc(out)}")
    page.context.close()

    # ---------- one bookmark per combined file
    page = new_page(browser)
    open_files(page, "sample.pdf", "nav.pdf")
    action(page, "edit", "bookmarkperfile"); time.sleep(0.5)
    out = save_pdf(page, "binder.pdf")
    got = toc(out)
    check(got[:2] == [(1, "sample", 1), (1, "nav", 4)] and (2, "Chapter 2", 6) in got and (3, "Section 2.1", 7) in got, f"a bookmark per file with the file's own under it: {got}")
    page.context.close()

    # ---------- links: drawn to a web address and to a page, and made from the addresses in the text
    page = new_page(browser)
    open_files(page, "sample.pdf")
    tool(page, "edit", "link")
    drag(page, 0, 72, 150, 260, 175)
    check(js(page, "document.activeElement?.classList.contains('link-uri')"), "a new link asks for its address")
    page.keyboard.type("example.org/start"); page.keyboard.press("Enter"); time.sleep(0.3)
    links = objects(page, 0, "link")
    check(len(links) == 1 and links[0]["uri"] == "https://example.org/start", f"the address becomes https://…: {links}")
    page.keyboard.press("Escape"); time.sleep(0.2)
    tool(page, "edit", "link")
    drag(page, 0, 72, 200, 260, 225)
    page.click("#ctxbar .seg button[title='Page']"); time.sleep(0.3)
    page.fill("#ctxbar input[type=number]", "3"); page.keyboard.press("Enter"); time.sleep(0.3)
    links = objects(page, 0, "link")
    check(len(links) == 2 and st(page, "state.objects[state.pages[0].key].find((o) => o.type === 'link' && o.to)?.to === state.pages[2].key"), "the second link goes to page 3")
    page.fill("#ctxbar input[type=number]", "3")
    found = []
    axe_scan(page, "link bar", found)
    check(not found, f"axe-core finds nothing in the link bar {found[:3]}")
    shot(page, "02-link")
    out = save_pdf(page, "links.pdf")
    with pymupdf.open(out) as d:
        ln = d[0].get_links()
    check(any(l.get("uri") == "https://example.org/start" for l in ln) and any(l.get("page") == 2 for l in ln), f"the saved file has both links: {[(l.get('uri'), l.get('page')) for l in ln]}")
    page.context.close()

    page = new_page(browser)
    open_files(page, URLS)
    tool(page, "edit", "link")
    page.click("#ctxbar button:has-text('Links from web addresses')"); time.sleep(1.0)
    links = objects(page, 0, "link")
    uris = sorted(l["uri"] for l in links)
    check(uris == ["https://example.org/guide", "https://www.example.net", "mailto:help@example.com"], f"three addresses became links (full stops and brackets left out): {uris}")
    page.keyboard.press("Control+z"); time.sleep(0.3)
    check(len(objects(page, 0, "link")) == 0, "one Ctrl+Z takes them all away")
    page.keyboard.press("Control+y"); time.sleep(0.3)
    out = save_pdf(page, "weblinks.pdf")
    with pymupdf.open(out) as d:
        got = sorted(l.get("uri") for l in d[0].get_links())
    check(got == uris, f"the saved file has those links: {got}")
    page.context.close()

    # ---------- page size
    page = new_page(browser)
    open_files(page, "sample.pdf")
    js(page, """(async () => {
      const { state, editObjects } = await import('./src/state.js');
      editObjects(state.pages[0].key, 'test', (l) => l.push({ id: 'r1', type: 'rect', x: 100, y: 200, w: 50, h: 40, stroke: '#d32f2f', fill: null, lineWidth: 2 }));
    })()""")
    sizes0 = st(page, "state.pages.map((p) => [Math.round(p.w), Math.round(p.h)])")
    action(page, "pages", "pagesize")
    check(js(page, "!!document.querySelector('#sidepanel select')"), "Page size opens beside the page")
    page.select_option("#sidepanel select", "letter")
    found = []
    axe_scan(page, "page size", found)
    check(not found, f"axe-core finds nothing in Page size {found[:3]}")
    shot(page, "03-page-size")
    page.click("#sidepanel footer button.primary"); time.sleep(1.5)
    sizes1 = st(page, "state.pages.map((p) => [Math.round(p.w), Math.round(p.h)])")
    check(sizes0 == [[595, 842], [595, 842], [842, 595]] and sizes1 == [[612, 792], [612, 792], [792, 612]], f"A4 pages become US Letter, the sideways one stays sideways: {sizes0} → {sizes1}")
    r = st(page, "state.objects[state.pages[0].key].find((o) => o.id === 'r1')")
    s = 792 / 841.89
    check(abs(r["x"] - (100 * s + (612 - 595.28 * s) / 2)) < 0.6 and abs(r["y"] - 200 * s) < 0.6 and abs(r["w"] - 50 * s) < 0.3, f"what was added moves and shrinks with the page: {r}")
    out = save_pdf(page, "letter.pdf")
    with pymupdf.open(out) as d:
        dims = [(round(pg.rect.width), round(pg.rect.height)) for pg in d]
        hit = d[0].search_for("Sample contract")
    check(dims == [(612, 792), (612, 792), (792, 612)], f"the saved pages are US Letter: {dims}")
    check(hit and hit[0].x1 < 612 and hit[0].y1 < 792 and abs(hit[0].x0 - (72 * s + (612 - 595.28 * s) / 2)) < 30, f"the page's own text is scaled into the new page: {hit[:1]}")
    page.keyboard.press("Control+z"); time.sleep(1.0)
    check(st(page, "state.pages.map((p) => [Math.round(p.w), Math.round(p.h)])") == sizes0 and st(page, "state.objects[state.pages[0].key][0].x") == 100, "Ctrl+Z puts the old size back, and what was added")
    page.context.close()

    # ---------- the clipboard: SnapShot, paste, items between pages, a PDF from the clipboard
    page = new_page(browser, clipboard=True)
    open_files(page, "sample.pdf")
    tool(page, "home", "snapshot")
    drag(page, 0, 60, 40, 360, 140)
    wait_until(lambda: "copied" in toasts(page).lower(), msg="snapshot copied")
    clip = js(page, """async () => {
      const items = await navigator.clipboard.read();
      const it = items.find((i) => i.types.includes('image/png'));
      if (!it) return null;
      const bmp = await createImageBitmap(await it.getType('image/png'));
      return [bmp.width, bmp.height];
    }""")
    check(clip and abs(clip[0] - 750) <= 3 and abs(clip[1] - 250) <= 3, f"SnapShot puts a picture of the area on the clipboard (300 x 100 points at 2.5 times): {clip}")
    tool(page, "home", "select")
    page.locator("#viewer").click(position={"x": 20, "y": 300}); time.sleep(0.1)
    page.keyboard.press("Control+v"); time.sleep(1.0)
    imgs = objects(page, 0, "image")
    check(len(imgs) == 1 and abs(imgs[0]["w"] / imgs[0]["h"] - 3) < 0.05, f"Ctrl+V pastes the picture on the page: {[(round(o['w']), round(o['h'])) for o in imgs]}")
    page.keyboard.press("Control+c"); time.sleep(0.3)
    goto_page(page, 1)
    page.locator("#viewer").click(position={"x": 20, "y": 300}); time.sleep(0.1)
    page.keyboard.press("Control+v"); time.sleep(0.6)
    check(len(objects(page, 1, "image")) == 1, "Ctrl+C and Ctrl+V copy the picture to another page")
    js(page, "navigator.clipboard.writeText('Hello from the clipboard')")
    page.keyboard.press("Control+v"); time.sleep(0.6)
    texts = [o["text"] for o in objects(page, 1, "text")]
    check(texts == ["Hello from the clipboard"], f"copied text is pasted as text on the page: {texts}")
    page.context.close()

    page = new_page(browser, clipboard=True)
    js(page, "navigator.clipboard.writeText('A short note\\nwith two lines')")
    action(page, "convert", "fromclipboard"); time.sleep(2.0)
    wait_until(lambda: js(page, "document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg="clipboard PDF rendered")
    words = js(page, "(async () => { const { state } = await import('./src/state.js'); const { call } = await import('./src/rpc.js'); const p = state.pages[0]; return (await call('text', [p.src, p.index])) || ''; })()")
    check(st(page, "state.pages.length") == 1 and "A short note" in str(words), f"From clipboard makes a PDF of copied text: {str(words)[:60]!r}")
    page.context.close()

    # ---------- polygons
    page = new_page(browser)
    open_files(page, "sample.pdf")
    action(page, "comment", "polygon")
    page.click("#ctxbar label:has-text('Filled') input"); time.sleep(0.1)
    for x, y in [(100, 150), (300, 150), (300, 300), (100, 300)]:
        page.mouse.click(*client(page, 0, x, y)); time.sleep(0.15)
    page.keyboard.press("Enter"); time.sleep(0.4)
    polys = objects(page, 0, "polygon")
    check(len(polys) == 1 and len(polys[0]["points"]) == 8, f"four clicks and Enter make a polygon: {polys[:1]}")
    out = save_pdf(page, "polygon.pdf")
    with pymupdf.open(out) as d:
        pix = d[0].get_pixmap(clip=pymupdf.Rect(195, 220, 205, 230))
        r, g, b = pix.pixel(5, 5)[:3]
    check(r > 150 and g < 120 and b < 120, f"the saved page has the filled polygon (pixel {r}, {g}, {b})")
    page.context.close()
    browser.close()

real = [e for e in errors if "favicon" not in e]
check(not real, f"no errors in the console {real[:3]}")
print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
