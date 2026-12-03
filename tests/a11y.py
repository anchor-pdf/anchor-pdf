"""Accessibility check with axe-core (WCAG 2.0, 2.1 and 2.2, levels A and AA, plus best practices):
python3 tests/a11y.py [base-url]
Needs `npm install` once (axe-core is a development dependency). Opens the start screen, the panels, Ctrl+K,
a PDF, the find bar, the ⋯ menu, the colour palette, the tool panels, the Signatures panel and the organize view,
in light and dark, and fails on any problem axe finds."""
import os, re, sys, time
from make_signed import make
from make_einvoices import make as make_einvoices
from playwright.sync_api import sync_playwright
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AXE = os.path.join(ROOT, "node_modules", "axe-core", "axe.min.js")
FIX = os.path.join(ROOT, "tests", "fixtures")
if not os.path.exists(AXE):
    sys.exit("axe-core is missing: run `npm install` first")
found = {}
screens = 0
SIGNED, _ = make()
EINV = make_einvoices()

# ---- the accent colours and high contrast, computed from app.css itself (WCAG 2 contrast ratio)
def _lin(c):
    c /= 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
def _lum(h): return sum(w * _lin(int(h[i:i + 2], 16)) for w, i in ((0.2126, 1), (0.7152, 3), (0.0722, 5)))
def ratio(a, b):
    x, y = sorted((_lum(a), _lum(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)
CSS = open(os.path.join(ROOT, "src", "app.css"), encoding="utf-8").read()
def pairs(block, names):
    out = {}
    for n in names:
        m = re.search(rf"--{n}: light-dark\((#[0-9a-f]{{6}}), (#[0-9a-f]{{6}})\)", block)
        if m: out[n] = m.groups()
    return out
ROOTVARS = pairs(re.search(r":root \{(.*?)\n\}", CSS, re.S).group(1), ("bg", "panel", "hover", "brand", "brand-strong", "brand-soft", "on-brand"))
HIGH = pairs(re.search(r':root\[data-contrast="more"\] \{(.*?)\}', CSS, re.S).group(1), ("bg", "panel", "ink", "muted", "line", "hover"))
ACCENTS = {"standard (red)": ROOTVARS}
for name, block in re.findall(r':root\[data-accent="(\w+)"\] \{(.*?)\}', CSS): ACCENTS[name] = pairs(block, ("brand", "brand-strong", "brand-soft", "on-brand"))
contrast_problems = []
for name, a in ACCENTS.items():
    for i, mode in ((0, "light"), (1, "dark")):
        b, s, so, on = (a[k][i] for k in ("brand", "brand-strong", "brand-soft", "on-brand"))
        bg, pn, hv = (ROOTVARS[k][i] for k in ("bg", "panel", "hover"))
        checks = {"text on the colour": ratio(on, b), "colour on the panel": ratio(b, pn), "colour on the background": ratio(b, bg), "colour on hover": ratio(b, hv),
                  "strong on soft": ratio(s, so), "strong on the panel": ratio(s, pn), "strong on the background": ratio(s, bg)}
        # high contrast: the colour becomes its strong shade on a white or black background; text needs 7 to 1
        hb, hp = HIGH["bg"][i], HIGH["panel"][i]
        high = {"high: text on the colour": ratio(on, s), "high: colour on the panel": ratio(s, hp), "high: colour on the background": ratio(s, hb), "high: strong on soft": ratio(s, so)}
        for k, v in checks.items():
            if v < 4.5: contrast_problems.append(f"{name} ({mode}) {k}: {v:.2f} to 1, needs 4.5")
        for k, v in high.items():
            if v < 7: contrast_problems.append(f"{name} ({mode}) {k}: {v:.2f} to 1, needs 7")
for i, mode in ((0, "light"), (1, "dark")):
    for k, need in (("ink", 7), ("muted", 7), ("line", 3)):
        for bgk in ("bg", "panel", "hover"):
            v = ratio(HIGH[k][i], HIGH[bgk][i])
            if v < need: contrast_problems.append(f"high contrast ({mode}) {k} on {bgk}: {v:.2f} to 1, needs {need}")
if contrast_problems:
    for c in contrast_problems: print("FAIL contrast:", c)
else:
    print(f"PASS all {len(ACCENTS)} accent colours pass every contrast pair in light, dark and high contrast ({len(ACCENTS) * 2 * 11} pairs, plus the high-contrast text and borders)")
HIGH_CONTRAST = bool(os.environ.get("CONTRAST"))  # CONTRAST=more: the whole sweep with Appearance > Contrast > High

def scan(page, state):
    global screens
    screens += 1
    page.add_script_tag(path=AXE)
    res = page.evaluate("""async () => {
      const r = await axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => ({ target: n.target.join(' '), why: (n.failureSummary || '').replace(/\\s+/g, ' ').slice(0, 200) })) }));
    }""")
    for v in res:
        for n in v["nodes"]:
            found.setdefault((v["id"], n["target"]), (state, v["impact"], n["why"]))

def rendered(page):
    for _ in range(300):
        if page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"): return
        time.sleep(0.1)

with sync_playwright() as p:
    b = p.chromium.launch()
    for scheme in ("light", "dark"):
        # bypass_csp only lets the test add axe to the page; the app itself runs unchanged
        ctx = b.new_context(viewport={"width": 1366, "height": 768}, color_scheme=scheme, bypass_csp=True)
        ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
        if HIGH_CONTRAST: ctx.add_init_script("localStorage.setItem('anchor-pdf:contrast', 'more')")
        page = ctx.new_page()
        page.goto(BASE); page.wait_for_selector(".task"); time.sleep(1)
        scan(page, f"{scheme}, start screen")
        page.click("#btnLook"); time.sleep(0.5); scan(page, f"{scheme}, appearance panel"); page.click("#btnLook"); time.sleep(0.3)
        page.click("#welcomeProof"); time.sleep(0.8); scan(page, f"{scheme}, privacy panel"); page.keyboard.press("Escape"); time.sleep(0.3)
        page.keyboard.press("Control+k"); time.sleep(0.5); page.keyboard.type("comp"); time.sleep(0.3); scan(page, f"{scheme}, Ctrl+K"); page.keyboard.press("Escape"); time.sleep(0.3)
        page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")]); rendered(page); time.sleep(1)
        scan(page, f"{scheme}, PDF open")
        page.keyboard.press("Control+f"); page.fill("#findInput", "Lorem"); time.sleep(1.2); scan(page, f"{scheme}, find bar"); page.click("#findClose")
        page.click("#btnMenu"); page.wait_for_selector(".menu"); time.sleep(0.3); scan(page, f"{scheme}, ⋯ menu"); page.keyboard.press("Escape"); time.sleep(0.3)
        page.click('#rail button[data-tool="draw"]'); page.click("#ctxbar .swatch.more"); page.wait_for_selector(".palette-pop"); time.sleep(0.3)
        scan(page, f"{scheme}, colour palette"); page.keyboard.press("Escape"); page.click('#rail button[data-tool="select"]'); time.sleep(0.3)
        for tool in ("compress", "sign", "watermark", "convert", "protect", "hiddeninfo", "numbers", "ocr"):
            page.click(f'#rail button[data-tool="{tool}"]'); time.sleep(0.8)
            scan(page, f"{scheme}, {tool} panel")
            page.keyboard.press("Escape"); time.sleep(0.3)
        page.click('#rail button[data-tool="pages"]'); time.sleep(1.5); scan(page, f"{scheme}, organize view")
        page.goto(BASE); page.wait_for_selector(".task")
        page.set_input_files("#filePicker", [os.path.join(SIGNED, "two.pdf")]); rendered(page)
        page.click("#noticebar button:has-text('Show the signatures')"); page.wait_for_selector("#sidepanel .sig-card"); time.sleep(0.8)
        scan(page, f"{scheme}, Signatures panel")
        page.set_input_files("#filePicker", [os.path.join(EINV, "invoice-be.xml")])
        for _ in range(600):
            if page.evaluate("document.querySelectorAll('#docName .doctab').length") == 2 and page.is_visible("#noticebar"): break
            time.sleep(0.1)
        rendered(page); time.sleep(0.5)
        scan(page, f"{scheme}, e-invoice as a PDF with its notice")
        page.goto(BASE); page.wait_for_selector(".task")
        page.click("#rail button[data-tool=write]"); page.wait_for_selector("dialog.writer[open] .wr-page")
        page.click(".wr-page"); page.keyboard.type("A first line"); time.sleep(0.5)
        scan(page, f"{scheme}, Write a document")
        page.click(".wr-ribbon button:has-text('Table')"); page.wait_for_selector(".wr-form"); time.sleep(0.3)
        scan(page, f"{scheme}, Write a document asking a question")
        ctx.close()
    b.close()

for (rule, target), (state, impact, why) in found.items():
    print(f"FAIL [{impact}] {rule} in {state}: {target}\n     {why}")
print(f"\n{len(found)} accessibility problem(s)" if found else f"PASS no accessibility problems found by axe-core in {screens} screens (light and dark{', high contrast' if HIGH_CONTRAST else ''})")
sys.exit(1 if found or contrast_problems else 0)
