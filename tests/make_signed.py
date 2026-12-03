"""Signed test PDFs, made with pyHanko from tests/fixtures/sample.pdf:
python3 tests/make_signed.py [out-dir]
two.pdf     two signatures: RSA in PAdES, then an EC key in the older Adobe format
pss.pdf     one RSA-PSS signature
changed.pdf one signature, then one letter changed inside the signed part
badsig.pdf  one signature whose signature value was damaged (the signed part is intact)
Used by tests/signatures.py and tests/a11y.py."""
import sys, os, io, re, datetime, tempfile
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa, ec
from asn1crypto import cms
from pyhanko.sign import signers, fields
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter

FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")

def make(out_dir=None):
    """Writes the four files; returns (folder, the first signer's certificate)."""
    TMP = out_dir or tempfile.mkdtemp(prefix="anchor-sig-")
    os.makedirs(TMP, exist_ok=True)
    def signer(key, cn, org, number, pss=False):
        attrs = [x509.NameAttribute(NameOID.COUNTRY_NAME, "BE"), x509.NameAttribute(NameOID.ORGANIZATION_NAME, org),
                 x509.NameAttribute(NameOID.COMMON_NAME, cn), x509.NameAttribute(NameOID.SERIAL_NUMBER, number)]
        name = x509.Name(attrs)
        issuer = x509.Name([x509.NameAttribute(NameOID.COUNTRY_NAME, "BE"), x509.NameAttribute(NameOID.COMMON_NAME, "Anchor Test CA")])
        now = datetime.datetime.now(datetime.timezone.utc)
        cert = (x509.CertificateBuilder().subject_name(name).issuer_name(issuer).public_key(key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=2))
                .not_valid_after(now + datetime.timedelta(days=700))
                .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=True, key_encipherment=False, data_encipherment=False,
                                             key_agreement=False, key_cert_sign=False, crl_sign=False, encipher_only=False, decipher_only=False), critical=True)
                .sign(key, hashes.SHA256()))
        kp, cp = os.path.join(TMP, cn + ".key"), os.path.join(TMP, cn + ".crt")
        open(kp, "wb").write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        open(cp, "wb").write(cert.public_bytes(serialization.Encoding.PEM))
        return signers.SimpleSigner.load(kp, cp, prefer_pss=pss), cert

    def sign(data, who, field, subfilter=fields.SigSeedSubFilter.PADES, reason="Approved"):
        meta = signers.PdfSignatureMetadata(field_name=field, reason=reason, location="Lakeside", subfilter=subfilter)
        return signers.sign_pdf(IncrementalPdfFileWriter(io.BytesIO(data)), meta, signer=who).getvalue()

    def contents_span(data, nth=0):
        """Where the hex digits of the nth signature's /Contents sit in the file (a page's /Contents is a reference)."""
        m = list(re.finditer(rb"/Contents\s*<([0-9A-Fa-f]+)>", data))[nth]
        return m.start(1), m.end(1)

    anna, anna_cert = signer(rsa.generate_private_key(public_exponent=65537, key_size=2048), "Anna Test", "Anchor Test Org", "ID-123")
    bert, _ = signer(ec.generate_private_key(ec.SECP256R1()), "Bert Test", "Second Test Org", "BE-456")
    cleo, _ = signer(rsa.generate_private_key(public_exponent=65537, key_size=3072), "Cleo Test", "PSS Test Org", "BE-789", pss=True)
    plain = open(os.path.join(FIX, "sample.pdf"), "rb").read()
    one = sign(plain, anna, "Signature1")
    two = sign(one, bert, "Signature2", subfilter=fields.SigSeedSubFilter.ADOBE_PKCS7_DETACHED, reason="Seen")
    pss = sign(plain, cleo, "Signature1")
    # one changed letter inside the signed part (the reason "Approved" becomes "Approvex")
    at = one.index(b"/Reason")
    k = one.index(b"Approved", at) if b"Approved" in one[at:at + 40] else -1
    if k < 0:  # written as hex: change the last hex digit of the reason
        s = one.index(b"<", at) + 1; e = one.index(b">", s); k = e - 1
        changed = one[:k] + (b"0" if one[k:k + 1] != b"0" else b"1") + one[k + 1:]
    else:
        changed = one[:k + 7] + b"x" + one[k + 8:]
    # the signature value itself damaged, the signed part untouched
    s, e = contents_span(one)
    der = bytes.fromhex(one[s:e].decode())
    value = cms.ContentInfo.load(der)["content"]["signer_infos"][0]["signature"].native
    p = der.index(value) + len(value) // 2
    bad_der = der[:p] + bytes([der[p] ^ 0x01]) + der[p + 1:]
    hexed = bad_der.hex().upper() if one[s:e].decode().isupper() or one[s:e].decode().upper() == one[s:e].decode() else bad_der.hex()
    badsig = one[:s] + hexed.encode() + one[e:]
    files = {"two.pdf": two, "pss.pdf": pss, "changed.pdf": changed, "badsig.pdf": badsig}
    for n, d in files.items():
        open(os.path.join(TMP, n), "wb").write(d)
    return TMP, anna_cert

if __name__ == "__main__":
    folder, _ = make(sys.argv[1] if len(sys.argv) > 1 else None)
    print(folder)
