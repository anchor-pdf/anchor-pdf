// SPDX-License-Identifier: AGPL-3.0-or-later
// Digital signatures in a PDF: who signed, with which certificate, and whether the file still matches.
// All of it happens on this device. Whether a certificate is trusted, or was revoked, is not checked:
// that needs the issuer's servers, and Anchor PDF does not go online.
import { read, kids, bodyOf, bytesOf, oidString, time, readCertificate } from "./asn1.js";
import { call } from "./rpc.js";
import { state } from "./state.js";
import { h, icon, toast, saveFile, openDialog } from "./util.js";
import { t } from "./i18n.js";
import { pdfDate } from "./dialogs.js";

const HASHES = { "1.3.14.3.2.26": "SHA-1", "2.16.840.1.101.3.4.2.1": "SHA-256", "2.16.840.1.101.3.4.2.2": "SHA-384", "2.16.840.1.101.3.4.2.3": "SHA-512" };
const SIG_ALGS = {
  "1.2.840.113549.1.1.1": { kind: "RSA" }, // the hash is the digest algorithm's
  "1.2.840.113549.1.1.5": { kind: "RSA", hash: "SHA-1" },
  "1.2.840.113549.1.1.11": { kind: "RSA", hash: "SHA-256" },
  "1.2.840.113549.1.1.12": { kind: "RSA", hash: "SHA-384" },
  "1.2.840.113549.1.1.13": { kind: "RSA", hash: "SHA-512" },
  "1.2.840.113549.1.1.10": { kind: "PSS" },
  "1.2.840.10045.4.1": { kind: "EC", hash: "SHA-1" },
  "1.2.840.10045.4.3.2": { kind: "EC", hash: "SHA-256" },
  "1.2.840.10045.4.3.3": { kind: "EC", hash: "SHA-384" },
  "1.2.840.10045.4.3.4": { kind: "EC", hash: "SHA-512" },
};
const CURVES = { "1.2.840.10045.3.1.7": ["P-256", 32], "1.3.132.0.34": ["P-384", 48], "1.3.132.0.35": ["P-521", 66] };
const OID = { signedData: "1.2.840.113549.1.7.2", messageDigest: "1.2.840.113549.1.9.4", signingTime: "1.2.840.113549.1.9.5", timeStamp: "1.2.840.113549.1.9.16.2.14" };
const FORMATS = { "ETSI.CAdES.detached": "PAdES (CAdES)", "adbe.pkcs7.detached": "PKCS#7", "adbe.pkcs7.sha1": "PKCS#7 (SHA-1)", "ETSI.RFC3161": "Time stamp (RFC 3161)" };

const same = (a, b) => Boolean(a && b) && a.length === b.length && a.every((x, i) => x === b[i]);
const unpad = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; return b.slice(i); };
const hex = (b, sep = " ") => [...b].map((x) => x.toString(16).padStart(2, "0").toUpperCase()).join(sep);

// The parts of a CMS signature (SignedData) that a check needs. `der` may have zero padding after it.
export function parseCms(der) {
  const top = read(der, 0);
  const [ct, wrapped] = kids(der, top);
  if (oidString(bodyOf(der, ct)) !== OID.signedData) throw new Error("not a CMS signature");
  const parts = kids(der, kids(der, wrapped)[0]);
  const certs = [];
  let signerInfos = null, eContent = null;
  for (const p of parts) {
    if (p.tag === 0xa0) for (const c of kids(der, p)) if (c.tag === 0x30) certs.push(bytesOf(der, c));
    if (p.tag === 0x31) signerInfos = p; // the last SET; the first one lists the digest algorithms
    if (p.tag === 0x30) { // encapsulated content: only old adbe.pkcs7.sha1 signatures carry some
      const e = kids(der, p);
      if (e[1]?.tag === 0xa0) eContent = bodyOf(der, kids(der, e[1])[0]);
    }
  }
  const f = kids(der, kids(der, signerInfos)[0]);
  let i = 1;
  const sid = f[i++];
  const digestAlg = oidString(bodyOf(der, kids(der, f[i++])[0]));
  const signedAttrs = f[i].tag === 0xa0 ? f[i++] : null;
  const algKids = kids(der, f[i++]);
  const sigAlg = oidString(bodyOf(der, algKids[0]));
  const sigParams = algKids[1] && algKids[1].tag === 0x30 ? bytesOf(der, algKids[1]) : null;
  const signature = bodyOf(der, f[i++]);
  const unsigned = f[i]?.tag === 0xa1 ? f[i] : null;
  let messageDigest = null, signingTime = null, timeStamped = false;
  if (signedAttrs) for (const attr of kids(der, signedAttrs)) {
    const [o, vals] = kids(der, attr);
    const id = oidString(bodyOf(der, o));
    const v = kids(der, vals)[0];
    if (id === OID.messageDigest) messageDigest = bodyOf(der, v);
    if (id === OID.signingTime) signingTime = time(v.tag, bodyOf(der, v));
  }
  if (unsigned) for (const attr of kids(der, unsigned)) if (oidString(bodyOf(der, kids(der, attr)[0])) === OID.timeStamp) timeStamped = true;
  // the signature covers the signed attributes as a SET (tag 0x31), not as the [0] they are stored in
  let toVerify = null;
  if (signedAttrs) { toVerify = Uint8Array.from(bytesOf(der, signedAttrs)); toVerify[0] = 0x31; }
  let issuerSerial = null;
  if (sid.tag === 0x30) { const [iss, ser] = kids(der, sid); issuerSerial = { issuer: bytesOf(der, iss), serial: bodyOf(der, ser) }; }
  return { certs, digestAlg, sigAlg, sigParams, signature, messageDigest, signingTime, timeStamped, toVerify, issuerSerial, eContent };
}

// An ECDSA signature is DER (r, s) in CMS; WebCrypto wants r and s side by side, each `size` bytes long.
function ecdsaRaw(sig, size) {
  const [r, s] = kids(sig, read(sig, 0)).map((n) => unpad(bodyOf(sig, n)));
  const out = new Uint8Array(size * 2);
  out.set(r.slice(-size), size - Math.min(size, r.length));
  out.set(s.slice(-size), 2 * size - Math.min(size, s.length));
  return out;
}

function pssParams(der) {
  let hash = "SHA-1", saltLength = 20;
  if (!der) return { hash, saltLength };
  for (const p of kids(der, read(der, 0))) {
    if (p.tag === 0xa0) hash = HASHES[oidString(bodyOf(der, kids(der, kids(der, p)[0])[0]))] || hash;
    if (p.tag === 0xa2) saltLength = unpad(bodyOf(der, kids(der, p)[0])).reduce((n, x) => n * 256 + x, 0);
  }
  return { hash, saltLength };
}

// true: the signature matches the certificate; false: it does not; null: this kind cannot be checked here.
async function verifyWith(p, cert) {
  const alg = SIG_ALGS[p.sigAlg];
  if (!alg || !p.toVerify) return null;
  const c = readCertificate(cert);
  try {
    if (alg.kind === "EC") {
      const curve = CURVES[c.curve];
      if (!curve) return null;
      const key = await crypto.subtle.importKey("spki", c.spki, { name: "ECDSA", namedCurve: curve[0] }, false, ["verify"]);
      return await crypto.subtle.verify({ name: "ECDSA", hash: alg.hash }, key, ecdsaRaw(p.signature, curve[1]), p.toVerify);
    }
    if (alg.kind === "PSS") {
      const { hash, saltLength } = pssParams(p.sigParams);
      const key = await crypto.subtle.importKey("spki", c.spki, { name: "RSA-PSS", hash }, false, ["verify"]);
      return await crypto.subtle.verify({ name: "RSA-PSS", saltLength }, key, p.signature, p.toVerify);
    }
    const hash = alg.hash || HASHES[p.digestAlg];
    if (!hash) return null;
    const key = await crypto.subtle.importKey("spki", c.spki, { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, p.signature, p.toVerify);
  } catch {
    return null;
  }
}

// Who signed, as the certificates say: a signature's own name in the PDF is often missing.
// For the notice bar; falls back to that name when a signature can't be read.
export async function signerNames(src) {
  let sigs = [];
  try { sigs = await call("signatureData", [src]); } catch { return []; }
  const names = [];
  for (const sig of sigs) {
    let who = "";
    try {
      const top = read(sig.contents, 0);
      const p = parseCms(sig.contents.slice(0, top.end));
      const named = p.issuerSerial && p.certs.find((c) => { const ci = readCertificate(c); return same(ci.issuer, p.issuerSerial.issuer) && same(unpad(ci.serial), unpad(p.issuerSerial.serial)); });
      const cert = named || p.certs[0];
      if (cert) who = personName(readCertificate(cert).subject);
    } catch { /* unreadable: the name in the PDF, if any */ }
    if (who || sig.name) names.push(who || sig.name);
  }
  return [...new Set(names)];
}

// Checks one signature of the document `src`. Returns what the panel shows.
export async function checkSignature(src, sig) {
  const out = { sig, error: null };
  let p;
  try {
    const top = read(sig.contents, 0);
    p = parseCms(sig.contents.slice(0, top.end));
  } catch (err) {
    out.error = err.message;
    return out;
  }
  const hash = HASHES[p.digestAlg];
  // the signer's certificate: the one named in the signature, or else the one whose key fits
  let cert = p.issuerSerial ? p.certs.find((c) => { const ci = readCertificate(c); return same(ci.issuer, p.issuerSerial.issuer) && same(unpad(ci.serial), unpad(p.issuerSerial.serial)); }) : null;
  if (cert) out.valid = await verifyWith(p, cert);
  else {
    for (const c of p.certs) { const v = await verifyWith(p, c); if (v) { cert = c; out.valid = true; break; } }
    if (!cert) { cert = p.certs[0] || null; out.valid = cert ? await verifyWith(p, cert) : null; }
  }
  // the bytes the signature covers, hashed in the engine, against the hash inside the signature
  if (hash && sig.byteRange) {
    if (sig.subFilter === "adbe.pkcs7.sha1") {
      const d = await call("rangeDigest", [src, sig.byteRange, "SHA-1"]);
      out.intact = d && p.eContent ? same(d, p.eContent) && (!p.messageDigest || same(new Uint8Array(await crypto.subtle.digest(hash, p.eContent)), p.messageDigest)) : null;
    } else {
      const d = await call("rangeDigest", [src, sig.byteRange, hash]);
      out.intact = d && p.messageDigest ? same(d, p.messageDigest) : null;
    }
  } else out.intact = null;
  out.laterChanges = Boolean(sig.byteRange && sig.fileLength && sig.byteRange[2] + sig.byteRange[3] < sig.fileLength);
  out.cms = p;
  out.cert = cert;
  out.hash = hash;
  return out;
}

/* ---------- the panel ---------- */

const lang = () => document.documentElement.lang || undefined;
const when = (d) => (d ? d.toLocaleString(lang(), { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const day = (d) => (d ? d.toLocaleDateString(lang(), { day: "numeric", month: "long", year: "numeric" }) : "");
const personName = (n) => n.CN || [n.GN, n.SN].filter(Boolean).join(" ") || n.O || "";

function status(kind, text) {
  return h("p", { class: "sig-status " + kind }, icon(kind === "ok" ? "check" : kind === "bad" ? "alert" : "info", 16), h("span", {}, text));
}

async function fingerprint(der) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", der)), " ");
}

// A PDF date (D:20261201085600+01'00') as a real moment, so it reads like the other dates.
function pdfTime(v) {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(v || "");
  if (!m) return null;
  const [y, mo = "01", d = "01", hh = "00", mi = "00", ss = "00"] = m.slice(1, 7);
  if (!m[7]) return new Date(+y, +mo - 1, +d, +hh, +mi, +ss); // no zone given: local time
  const offset = m[7] === "+" || m[7] === "-" ? (m[7] === "+" ? 1 : -1) * ((+m[8] || 0) * 60 + (+m[9] || 0)) : 0;
  const at = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss) - offset * 60000);
  return isNaN(at) ? null : at;
}

async function card(src, sig, n, total) {
  const r = await checkSignature(src, sig);
  if (r.error || !r.cert) {
    return h("section", { class: "sig-card" }, h("h3", {}, sig.name || t("Signature {i} of {n}", { i: n, n: total })), status("info", t("This signature could not be read: it may use a format Anchor PDF does not know.")));
  }
  const c = readCertificate(r.cert);
  const who = personName(c.subject) || sig.name;
  const lines = [];
  if (r.intact === true) lines.push(r.laterChanges ? status("ok", t("The signed part has not changed. More was saved after this signature, such as another signature or filled-in fields.")) : status("ok", t("The file has not changed since this signature.")));
  else if (r.intact === false) lines.push(status("bad", t("The file was changed after this signature: the signature no longer matches it.")));
  else lines.push(status("info", t("Whether the file changed could not be checked for this signature.")));
  if (r.valid === true) lines.push(status("ok", t("The signature matches the signer's certificate.")));
  else if (r.valid === false) lines.push(status("bad", t("The signature does not match the certificate in it.")));
  else lines.push(status("info", t("This kind of signature could not be checked here.")));
  const signedAt = r.cms.signingTime || pdfTime(sig.date) || null;
  if (signedAt && c.notAfter && signedAt > c.notAfter) lines.push(status("bad", t("The certificate had already expired when this was signed.")));
  const chain = r.cms.certs.filter((x) => x !== r.cert).map((x) => personName(readCertificate(x).subject)).filter(Boolean);
  const key = c.keyType === "EC" ? `EC ${CURVES[c.curve]?.[0] || c.curve || ""}`.trim() : c.keyType === "RSA" && c.keyBits ? `RSA ${c.keyBits} bit` : c.keyType;
  const rows = [
    [t("Signed by"), who],
    c.subject.O ? [t("Organisation"), c.subject.O] : null,
    c.subject.C ? [t("Country"), c.subject.C] : null,
    c.subject.serialNumber ? [t("Number in the certificate"), c.subject.serialNumber] : null,
    [t("Signed on"), signedAt ? when(signedAt) : pdfDate(sig.date)],
    sig.reason ? [t("Reason"), sig.reason] : null,
    sig.location ? [t("Location"), sig.location] : null,
    [t("Certificate issued by"), [personName(c.issuerName), c.issuerName.O, c.issuerName.C].filter((x, i, a) => x && a.indexOf(x) === i).join(", ")],
    [t("Certificate valid"), t("{from} to {to}", { from: day(c.notBefore), to: day(c.notAfter) })],
    chain.length ? [t("Certificate chain"), chain.join(" → ")] : null,
    [t("Serial number"), hex(unpad(c.serial))],
    [t("Key"), key],
    [t("Signature format"), [FORMATS[sig.subFilter] || sig.subFilter, r.hash].filter(Boolean).join(", ")],
    [t("Time stamp"), r.cms.timeStamped ? t("Yes") : t("No")],
    [t("Fingerprint (SHA-256)"), await fingerprint(r.cert)],
  ].filter(Boolean);
  const file = (who || "certificate").replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 60) + ".cer";
  return h("section", { class: "sig-card" },
    h("h3", {}, icon("certificate", 18), h("span", {}, who || sig.name || t("Signature {i} of {n}", { i: n, n: total }))),
    ...lines,
    h("dl", { class: "sig-details" }, rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
    h("button", { type: "button", class: "secondary", onclick: async () => { try { await saveFile(file, r.cert, "application/pkix-cert"); } catch (err) { if (!err.cancelled) toast(err.message, "error"); } } }, icon("download", 18), t("Save the certificate")));
}

export async function signaturesPanel() {
  const srcs = [...new Set(state.pages.map((p) => p.src))];
  const list = [];
  for (const src of srcs) {
    let sigs = [];
    try { sigs = await call("signatureData", [src]); } catch { /* not a PDF form */ }
    for (const s of sigs) list.push([src, s]);
  }
  const cards = [];
  for (const [i, [src, s]] of list.entries()) cards.push(await card(src, s, i + 1, list.length));
  const { close } = openDialog({
    panel: "signatures",
    title: t("Signatures"),
    body: h("div", { class: "options signatures" },
      cards.length ? cards : h("p", {}, t("This PDF has no digital signatures.")),
      h("p", { class: "muted" }, t("Anchor PDF checks signatures on this device. It does not check whether a certificate is trusted or was revoked, because that needs the issuer's servers. Open a saved certificate in Windows to see whether Windows trusts it."))),
    actions: [h("button", { type: "button", class: "ghost", onclick: () => close() }, t("Close"))],
  });
}
