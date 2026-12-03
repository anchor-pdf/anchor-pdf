"""Offline copy and downloads: python3 tests/offline.py
Serves a copy of the app with a log of every file it sends, then checks in Chrome that:
- the fingerprint of vendor/ and fonts/ in sw.js matches those files, and every app file is in the offline copy
- a first visit downloads each file once (the PDF engine, 5 MB, not twice)
- a second visit downloads nothing
- an app update downloads the app again, but not the engines and fonts
- with the server gone, the app still starts and opens a PDF"""
import os, re, sys, time, shutil, hashlib, tempfile, threading, functools, collections
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "tests", "fixtures")
failures = []

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

def fingerprint(root):
    h = hashlib.sha256()
    # vendor/typst (the Typst engine and its fonts) is loaded only when used, kept in a cache of its own (LAZY)
    rels = sorted(r for r in (os.path.relpath(os.path.join(d, f), root) for top in ("vendor", "fonts") for d, _, fs in os.walk(os.path.join(root, top)) for f in fs)
                  if not r.replace(os.sep, "/").startswith("vendor/typst/"))
    for rel in rels:
        h.update(rel.replace(os.sep, "/").encode() + b"\0" + open(os.path.join(root, rel), "rb").read())
    return h.hexdigest()[:12]

# ---------- the file list in sw.js
sw = open(os.path.join(ROOT, "sw.js"), encoding="utf-8").read()
m = re.search(r'const ASSETS = "anchor-pdf-assets-([0-9a-f]{12})"', sw)
fp = fingerprint(ROOT)
check(m and m.group(1) == fp, f"sw.js names the current fingerprint of vendor/ and fonts/ ({fp}); after changing those files, put the new one in ASSETS")
listed = set()
for name in ("CORE", "CORE_ASSETS"):
    block = re.search(name + r" = \[(.*?)\];", sw, re.S).group(1)
    listed |= set(re.findall(r'"([^"]+)"', block))
missing = [f for f in listed if f != "./" and not os.path.exists(os.path.join(ROOT, f))]
check(not missing, f"every file in the offline copy exists {missing or ''}")
app_files = [os.path.relpath(os.path.join(d, f), ROOT).replace(os.sep, "/") for d, _, fs in os.walk(os.path.join(ROOT, "src")) for f in fs]
absent = sorted(f for f in app_files if f not in listed)
check(not absent, f"every file in src/ is in the offline copy {absent or ''}")

# ---------- a copy of the site with a request log
site = tempfile.mkdtemp(prefix="anchor-offline-")
for item in ("index.html", "sw.js", "manifest.webmanifest", "icons", "src", "vendor", "fonts"):
    src = os.path.join(ROOT, item)
    (shutil.copytree if os.path.isdir(src) else shutil.copy)(src, os.path.join(site, item))
log, lock = [], threading.Lock()

class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def end_headers(self):
        self.send_header("Cache-Control", "max-age=600")  # as GitHub Pages
        super().end_headers()
    def copyfile(self, src, dst):
        with lock: log.append(self.path.split("?")[0])
        super().copyfile(src, dst)

server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=site))
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{server.server_address[1]}/"

def taken():
    with lock:
        out = [p for p in log if p != "/sw.js"]  # the browser checks sw.js for updates on every visit
        log.clear()
    return out

def wait_until(fn, timeout=60, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if fn(): return True
        except Exception: pass
        time.sleep(0.2)
    raise TimeoutError("timeout waiting for " + msg)

def open_sample(page):
    page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
    wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render")

errors = []
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context()
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))

    # first visit
    page.goto(BASE)
    page.wait_for_selector(".task")
    wait_until(lambda: page.evaluate("Boolean(navigator.serviceWorker.controller)"), msg="offline copy ready")
    open_sample(page)
    time.sleep(1)
    first = taken()
    twice = sorted(f for f, n in collections.Counter(first).items() if n > 1)
    check(not twice, f"first visit: each file downloaded once ({len(first)} files) {twice or ''}")
    check(first.count("/vendor/mupdf/mupdf-wasm.wasm") == 1, "first visit: the PDF engine downloaded once")

    # second visit
    page.reload()
    page.wait_for_selector(".task")
    open_sample(page)
    time.sleep(1)
    second = taken()
    check(not second, f"second visit: nothing downloaded {second or ''}")

    # an app update
    with open(os.path.join(site, "sw.js"), "r+", encoding="utf-8") as f:
        s = f.read().replace('const VERSION = "anchor-pdf-', 'const VERSION = "anchor-pdf-test-update-')
        f.seek(0); f.write(s); f.truncate()
    page.goto(BASE)
    wait_until(lambda: any("test-update" in k for k in page.evaluate("caches.keys()")) and not any(re.fullmatch(r"anchor-pdf-\d.*", k) for k in page.evaluate("caches.keys()")), msg="update installed")
    page.wait_for_selector(".task")
    time.sleep(1)
    update = taken()
    check("/src/main.js" in update, "app update: the app itself downloaded again")
    heavy = [f for f in update if f.startswith(("/vendor/", "/fonts/"))]
    check(not heavy, f"app update: engines and fonts kept, not downloaded again {heavy or ''}")
    keys = page.evaluate("caches.keys()")
    check(len(keys) == 2, f"app update: old copy removed, two caches left {keys}")

    # offline
    server.shutdown()
    page.reload()
    page.wait_for_selector(".task")
    open_sample(page)
    check(page.evaluate("document.querySelectorAll('.page').length") > 0, "offline: the app starts and opens a PDF")
    check(not errors, f"no page errors {errors[:3] or ''}")
    b.close()

shutil.rmtree(site, ignore_errors=True)
print(f"\n{len(failures)} failure(s)" if failures else "\nall offline checks passed")
sys.exit(1 if failures else 0)
