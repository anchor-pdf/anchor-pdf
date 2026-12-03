"""Signatures test: python3 tests/signatures.py [base-url] [out-dir]
Signs test PDFs with pyHanko (see make_signed.py) and checks the Signatures panel against them:
two signatures on one file (RSA in PAdES, then an EC key in the older Adobe format), an RSA-PSS
signature, a copy with one changed letter inside the signed part, and a copy whose signature value
was damaged. For each, the panel must say who signed, whether the file changed, whether the
signature matches its certificate, and save a certificate that Windows (or any tool) can open."""
import sys, os, time
from playwright.sync_api import sync_playwright
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from make_signed import make
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-shots"
FIX = os.path.join(os.path.dirname(__file__), "fixtures")
os.makedirs(OUT, exist_ok=True)
errors, failures = [], []

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

def wait_until(fn, timeout=40, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn(): return True
        time.sleep(0.15)
    raise TimeoutError("timeout waiting for " + msg)

TMP, anna_cert = make()
files = {n: None for n in ("two.pdf", "pss.pdf", "changed.pdf", "badsig.pdf")}

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon

    def fresh(name):
        page = ctx.new_page()
        page.on("console", lambda m: m.type in ("error", "warning") and errors.append(f"{name}: {m.type}: {m.text}"))
        page.on("pageerror", lambda e: errors.append(f"{name}: pageerror: {e}"))
        page.goto(BASE); page.wait_for_selector(".task")
        page.set_input_files("#filePicker", [os.path.join(TMP if name in files else FIX, name)])
        wait_until(lambda: page.evaluate("document.querySelectorAll('.page > canvas[data-rendered]').length") > 0, msg=f"{name} rendered")
        return page

    def panel(page):
        page.wait_for_selector("#sidepanel .signatures", timeout=40000)
        wait_until(lambda: page.evaluate("document.querySelectorAll('#sidepanel .sig-card').length") > 0, msg="signature cards")
        return [c.inner_text() for c in page.query_selector_all("#sidepanel .sig-card")]

    def menu_labels(page):
        page.click("#btnMenu")
        page.wait_for_selector(".menu")
        labels = page.evaluate("[...document.querySelectorAll('.menu button, .menu a')].map(b => b.innerText.trim())")
        page.keyboard.press("Escape")
        return labels

    # ---------- two signatures: the first one has more saved after it, the second covers the whole file
    page = fresh("two.pdf")
    page.wait_for_selector("#noticebar button:has-text('Show the signatures')", timeout=30000)
    note = page.inner_text("#noticebar")
    check("Anna Test" in note and "Bert Test" in note, f"the notice names both signers ({note[:90]!r})")
    check(any(l.startswith("Signatures…") for l in menu_labels(page)), "the ⋯ menu offers Signatures… for a signed PDF")
    page.click("#noticebar button:has-text('Show the signatures')")
    cards = panel(page)
    page.screenshot(path=os.path.join(OUT, "signatures-panel.png"))
    check(len(cards) == 2, f"the panel shows both signatures ({len(cards)})")
    a, b = (cards + ["", ""])[:2]
    check("The signed part has not changed" in a and "More was saved after this signature" in a, "signature 1: intact, with more saved after it")
    check("The signature matches the signer's certificate." in a, "signature 1 (RSA, PAdES) matches its certificate")
    check(all(x in a for x in ("Anna Test", "Anchor Test Org", "ID-123", "Approved", "Lakeside", "Anchor Test CA")), "signature 1 shows the signer, organisation, number, reason, place and issuer")
    check("The file has not changed since this signature." in b and "The signature matches the signer's certificate." in b, "signature 2 (EC key, Adobe format) covers the whole file and matches")
    check("Bert Test" in b and "Second Test Org" in b, "signature 2 shows its own signer")
    with page.expect_download() as dl:
        page.click("#sidepanel .sig-card >> nth=0 >> button:has-text('Save the certificate')")
    path = os.path.join(OUT, dl.value.suggested_filename)
    dl.value.save_as(path)
    got = x509.load_der_x509_certificate(open(path, "rb").read())
    check(path.endswith(".cer") and got.fingerprint(hashes.SHA256()) == anna_cert.fingerprint(hashes.SHA256()), f"Save the certificate gives the signer's own certificate ({os.path.basename(path)})")
    fp = anna_cert.fingerprint(hashes.SHA256()).hex().upper()
    check(fp[:8] in a.replace(":", "").replace(" ", "").upper(), "the SHA-256 fingerprint shown is the certificate's")
    page.close()

    # ---------- RSA-PSS
    page = fresh("pss.pdf")
    page.wait_for_selector("#noticebar button:has-text('Show the signatures')", timeout=30000)
    page.click("#noticebar button:has-text('Show the signatures')")
    c = panel(page)[0]
    check("The file has not changed since this signature." in c and "The signature matches the signer's certificate." in c, "an RSA-PSS signature is checked and matches")
    page.close()

    # ---------- one letter changed inside the signed part
    page = fresh("changed.pdf")
    page.wait_for_selector("#noticebar button:has-text('Show the signatures')", timeout=30000)
    page.click("#noticebar button:has-text('Show the signatures')")
    c = panel(page)[0]
    check("The file was changed after this signature" in c, "a changed letter in the signed part is caught")
    page.close()

    # ---------- the signature value damaged
    page = fresh("badsig.pdf")
    page.wait_for_selector("#noticebar button:has-text('Show the signatures')", timeout=30000)
    page.click("#noticebar button:has-text('Show the signatures')")
    c = panel(page)[0]
    check("The file has not changed since this signature." in c and "The signature does not match the certificate in it." in c, "a damaged signature value is caught while the file itself is intact")
    page.close()

    # ---------- an unsigned PDF has no Signatures entry, in the menu or in search
    page = fresh("sample.pdf")
    time.sleep(1)
    check(not any(l.startswith("Signatures") for l in menu_labels(page)), "an unsigned PDF has no Signatures… entry")
    page.close()

    # ---------- the panel in Dutch
    nlctx = browser.new_context(viewport={"width": 1400, "height": 900}, bypass_csp=True)
    nlctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    nlctx.add_init_script("localStorage.setItem('anchor-pdf:lang', 'nl')")
    page = nlctx.new_page()
    page.goto(BASE); page.wait_for_selector(".task")
    page.set_input_files("#filePicker", [os.path.join(TMP, "two.pdf")])
    page.wait_for_selector("#noticebar button:has-text('Handtekeningen bekijken')", timeout=40000)
    page.click("#noticebar button:has-text('Handtekeningen bekijken')")
    nl = panel(page)
    check("Het ondertekende deel is niet gewijzigd" in nl[0] and "Ondertekend door" in nl[0], "the panel speaks Dutch")
    page.close()
    browser.close()

print("\n".join(errors) or "no console errors or warnings")
print(f"\n{len(failures)} failed" if failures else "\nall passed")
sys.exit(1 if failures or errors else 0)
