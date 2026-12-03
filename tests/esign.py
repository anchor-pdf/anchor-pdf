"""Signing with an eID card, end to end, without a card: python3 tests/esign.py [base-url] [out-dir]
A stand-in for the Web eID browser extension answers the page's messages and signs with test keys
(an elliptic-curve card like recent Belgian eIDs, and an RSA card like older ones). pyHanko, an
independent validator, then checks each signed PDF: intact, valid, trusted (against the test root),
covering the whole file, and carrying the signing-certificate-v2 attribute that PAdES requires."""
import sys, os, time, base64, datetime, tempfile
from playwright.sync_api import sync_playwright
from cryptography import x509
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa, padding
from cryptography.hazmat.primitives.asymmetric.utils import Prehashed, decode_dss_signature

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/anchor-esign"
FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(OUT, exist_ok=True)
failures, errors = [], []

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

def wait_until(fn, timeout=30, msg="condition"):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if fn(): return True
        except Exception:
            pass
        time.sleep(0.2)
    raise TimeoutError("timeout waiting for " + msg)

# ---------- a test certificate authority and two "cards"
now = datetime.datetime.now(datetime.timezone.utc)
root_key = ec.generate_private_key(ec.SECP384R1())
root_name = x509.Name([x509.NameAttribute(NameOID.COUNTRY_NAME, "BE"), x509.NameAttribute(NameOID.COMMON_NAME, "Anchor Test Citizen CA")])
root = (x509.CertificateBuilder().subject_name(root_name).issuer_name(root_name).public_key(root_key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1)).not_valid_after(now + datetime.timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(digital_signature=False, content_commitment=False, key_encipherment=False, data_encipherment=False, key_agreement=False, key_cert_sign=True, crl_sign=True, encipher_only=False, decipher_only=False), critical=True)
        .sign(root_key, hashes.SHA384()))

def card(key):
    name = x509.Name([x509.NameAttribute(NameOID.COUNTRY_NAME, "BE"), x509.NameAttribute(NameOID.COMMON_NAME, "Elif Şahin (Signature)"),
                      x509.NameAttribute(NameOID.SURNAME, "Şahin"), x509.NameAttribute(NameOID.GIVEN_NAME, "Elif")])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(root_name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1)).not_valid_after(now + datetime.timedelta(days=3650))
            .add_extension(x509.KeyUsage(digital_signature=False, content_commitment=True, key_encipherment=False, data_encipherment=False, key_agreement=False, key_cert_sign=False, crl_sign=False, encipher_only=False, decipher_only=False), critical=True)
            .sign(root_key, hashes.SHA384()))
    return cert

CARDS = {
    "EC P-384 (recent Belgian eID)": (ec.generate_private_key(ec.SECP384R1()), [{"cryptoAlgorithm": "ECC", "hashFunction": h, "paddingScheme": "NONE"} for h in ("SHA-256", "SHA-384", "SHA-512")]),
    "RSA 2048 (older Belgian eID)": (rsa.generate_private_key(public_exponent=65537, key_size=2048), [{"cryptoAlgorithm": "RSA", "hashFunction": h, "paddingScheme": "PKCS1.5"} for h in ("SHA-256", "SHA-384")]),
}

FAKE_EXTENSION = """
window.addEventListener("message", async (e) => {
  if (e.source !== window) return;
  const m = e.data;
  if (!m || typeof m.action !== "string") return;
  const reply = (suffix, extra) => window.postMessage({ action: m.action + suffix, ...extra }, location.origin);
  if (m.action === "web-eid:status") { reply("-ack"); reply("-success", { library: m.libraryVersion, extension: "9.9.9", nativeApp: "9.9.9" }); }
  if (m.action === "web-eid:get-signing-certificate") { reply("-ack"); const c = await window.__fakeCard("cert"); reply("-success", c); }
  if (m.action === "web-eid:sign") {
    reply("-ack");
    try { const s = await window.__fakeCard("sign", m.hash, m.hashFunction, m.certificate); reply("-success", s); }
    catch (err) { reply("-failure", { error: { code: "ERR_WEBEID_NATIVE_FATAL", message: String(err) } }); }
  }
});
"""

from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko.sign.validation.status import SignatureCoverageLevel
from pyhanko_certvalidator import ValidationContext
from asn1crypto import x509 as a1x509
LAYOUT_JS = "localStorage.setItem('anchor-pdf:layout', '%s')" % os.environ.get("LAYOUT", "side")

HASHES = {"SHA-256": hashes.SHA256(), "SHA-384": hashes.SHA384(), "SHA-512": hashes.SHA512()}

with sync_playwright() as p:
    browser = p.firefox.launch() if os.environ.get("BROWSER") == "firefox" else p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    for label, (key, algos) in CARDS.items():
        cert = card(key)
        cert_b64 = base64.b64encode(cert.public_bytes(serialization.Encoding.DER)).decode()
        used = {}

        def fake_card(what, hash_b64=None, hash_function=None, certificate=None, key=key, algos=algos, cert_b64=cert_b64, used=used):
            if what == "cert":
                return {"certificate": cert_b64, "supportedSignatureAlgorithms": algos}
            assert certificate == cert_b64, "sign asked with another certificate"
            digest = base64.b64decode(hash_b64)
            h = HASHES[hash_function]
            assert len(digest) == h.digest_size, "hash length does not match the hash function"
            used["hash"] = hash_function
            if isinstance(key, ec.EllipticCurvePrivateKey):
                r, s = decode_dss_signature(key.sign(digest, ec.ECDSA(Prehashed(h))))
                sig = r.to_bytes(48, "big") + s.to_bytes(48, "big")  # as a card returns it: r||s
                return {"signature": base64.b64encode(sig).decode(), "signatureAlgorithm": {"cryptoAlgorithm": "ECC", "hashFunction": hash_function, "paddingScheme": "NONE"}}
            sig = key.sign(digest, padding.PKCS1v15(), Prehashed(h))
            return {"signature": base64.b64encode(sig).decode(), "signatureAlgorithm": {"cryptoAlgorithm": "RSA", "hashFunction": hash_function, "paddingScheme": "PKCS1.5"}}

        ctx = browser.new_context(viewport={"width": 1366, "height": 900}, accept_downloads=True, bypass_csp=os.environ.get("CSP") != "1")
        ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
        ctx.add_init_script(FAKE_EXTENSION)
        ctx.expose_function("__fakeCard", fake_card)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.goto(BASE)
        page.wait_for_selector(".task")
        page.set_input_files("#filePicker", [os.path.join(FIX, "sample.pdf")])
        wait_until(lambda: page.evaluate("Boolean(document.querySelector('.page > canvas[data-rendered]'))"), msg="render")
        page.click('#rail button[data-tool="esign"]')
        wait_until(lambda: "Web eID is ready" in page.inner_text("#eidStatus"), msg="Web eID status")
        check(True, f"{label}: the panel finds Web eID")
        page.click("#eidRead")
        wait_until(lambda: "Elif Şahin" in page.inner_text("#eidWho"), msg="certificate read")
        check("(Signature)" not in page.inner_text("#eidWho"), f"{label}: the card is read and the signer shown as 'Elif Şahin'")
        check(page.is_disabled("#eidSign"), f"{label}: Sign waits until the box is placed")
        box = page.evaluate("(() => { const b = document.querySelector('.page .pg-layer').getBoundingClientRect(); return [b.left, b.top, b.width]; })()")
        scale = box[2] / 595.28
        page.mouse.click(box[0] + 420 * scale, box[1] + 700 * scale)
        wait_until(lambda: page.is_visible(".esign-preview"), msg="preview box")
        page.fill("#eidReason", "I agree with this document")
        page.fill("#eidLocation", "Lakeside")
        with page.expect_download(timeout=60000) as dl:
            page.click("#eidSign")
        path = os.path.join(OUT, ("signed-ec.pdf" if "EC" in label else "signed-rsa.pdf"))
        dl.value.save_as(path)
        check(dl.value.suggested_filename == "sample (signed).pdf", f"{label}: saved as 'sample (signed).pdf'")
        check(used.get("hash") == ("SHA-384" if "EC" in label else "SHA-256"), f"{label}: signed with {used.get('hash')}")

        # ---------- independent validation (pyHanko runs its own event loop: give it a thread of its own)
        def validate(path=path, label=label):
            with open(path, "rb") as f:
                r = PdfFileReader(f)
                sigs = r.embedded_signatures
                check(len(sigs) == 1, f"{label}: one signature in the file")
                s = sigs[0]
                vc = ValidationContext(trust_roots=[a1x509.Certificate.load(root.public_bytes(serialization.Encoding.DER))], allow_fetching=False)
                st = validate_pdf_signature(s, vc)
                check(st.intact and st.valid, f"{label}: the signature is intact and cryptographically valid")
                check(st.trusted, f"{label}: the signer's certificate chains to the (test) root")
                check(st.coverage == SignatureCoverageLevel.ENTIRE_FILE, f"{label}: the signature covers the whole file ({st.coverage})")
                attrs = s.signer_info["signed_attrs"]
                types = [a["type"].native for a in attrs]
                check("signing_certificate_v2" in types and "message_digest" in types and "signing_time" not in types, f"{label}: PAdES attributes {types}")
                check(s.sig_object["/SubFilter"] == "/ETSI.CAdES.detached", f"{label}: PAdES SubFilter {s.sig_object['/SubFilter']}")
                check(s.sig_object.get("/Reason") == "I agree with this document" and s.sig_object.get("/Location") == "Lakeside", f"{label}: reason and place stored")
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(1) as ex:
            ex.submit(validate).result()
        # the original pages are untouched and the visible box is on page 1
        import pypdfium2 as pdfium
        d = pdfium.PdfDocument(path)
        t = d[0].get_textpage().get_text_range()
        check("Digitally signed with eID by" in t and "Elif Şahin" in t, f"{label}: the visible box shows the name")
        check(len(d) == 3, f"{label}: all 3 pages kept")
        if "EC" in label:
            d[0].render(scale=1.5).to_pil().crop((560, 980, 900, 1120)).save(os.path.join(OUT, "signature-box.png"))
        ctx.close()

    # ---------- a PDF that is already signed: the app says so when it is opened
    ctx = browser.new_context(viewport={"width": 1366, "height": 900}, bypass_csp=True)
    ctx.add_init_script(LAYOUT_JS)  # the tool bar on the left, unless LAYOUT=ribbon
    page = ctx.new_page()
    page.goto(BASE); page.wait_for_selector(".task")
    page.set_input_files("#filePicker", [os.path.join(OUT, "signed-ec.pdf")])
    wait_until(lambda: page.is_visible("#noticebar"), msg="signed notice")
    check("digitally signed by Elif Şahin" in page.inner_text("#noticebar"), "opening a signed PDF shows who signed it: " + page.inner_text("#noticebar")[:80])
    ctx.close()
    browser.close()

if errors:
    print("page errors:", *errors, sep="\n  ")
print("\nALL PASSED" if not failures and not errors else f"\n{len(failures)} FAILED, {len(errors)} page errors")
sys.exit(1 if failures or errors else 0)
