// SPDX-License-Identifier: AGPL-3.0-or-later
// Digital signatures in the PDF standard's European form (PAdES baseline B-B): the signed PDF
// carries a CMS signature over every byte of the file except the signature itself, with a
// reference to the signer's certificate (signing-certificate-v2), as ETSI EN 319 142 asks.
// The private key never comes here: `sign` receives a hash and returns the signature made by the
// card (through Web eID). This file prepares the PDF, computes the hash and assembles the result.
import { call } from "./rpc.js";
import * as A from "./asn1.js";

const OID = {
  data: "1.2.840.113549.1.7.1", signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3", messageDigest: "1.2.840.113549.1.9.4", signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
  "SHA-256": "2.16.840.1.101.3.4.2.1", "SHA-384": "2.16.840.1.101.3.4.2.2", "SHA-512": "2.16.840.1.101.3.4.2.3",
  "RSA-SHA-256": "1.2.840.113549.1.1.11", "RSA-SHA-384": "1.2.840.113549.1.1.12", "RSA-SHA-512": "1.2.840.113549.1.1.13",
  "ECC-SHA-256": "1.2.840.10045.4.3.2", "ECC-SHA-384": "1.2.840.10045.4.3.3", "ECC-SHA-512": "1.2.840.10045.4.3.4",
};

export const b64 = {
  decode: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
  encode: (b) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); },
};

const digest = async (alg, data) => new Uint8Array(await crypto.subtle.digest(alg, data));

// "D:20261130215502+01'00'" (local time with its offset from UTC)
export function pdfDate(d = new Date()) {
  const p = (n, w = 2) => String(Math.abs(n)).padStart(w, "0");
  const off = -d.getTimezoneOffset();
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${off >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}'${p(Math.abs(off) % 60)}'`;
}

// Which of the card's algorithms to use: elliptic curve or RSA with PKCS#1 v1.5, the strongest common hash.
export function pickAlgorithm(supported, keyType) {
  const ok = (supported || []).filter((a) => ["SHA-256", "SHA-384", "SHA-512"].includes(a.hashFunction) && (a.cryptoAlgorithm === "ECC" ? a.paddingScheme === "NONE" : a.paddingScheme === "PKCS1.5"));
  const order = keyType === "EC" ? ["SHA-384", "SHA-256", "SHA-512"] : ["SHA-256", "SHA-384", "SHA-512"];
  for (const hf of order) { const a = ok.find((x) => x.hashFunction === hf); if (a) return a; }
  if (keyType === "EC") return { cryptoAlgorithm: "ECC", hashFunction: "SHA-384", paddingScheme: "NONE" };
  return { cryptoAlgorithm: "RSA", hashFunction: "SHA-256", paddingScheme: "PKCS1.5" };
}

const latin1 = (b) => new TextDecoder("latin1").decode(b);
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// pdf: the finished PDF (Uint8Array). cert: the signer's certificate (DER). algorithm: { cryptoAlgorithm, hashFunction }.
// sign(hash: Uint8Array, hashFunction) -> Promise<Uint8Array signature>
export async function signPdf({ pdf, page = 0, rect = null, cert, algorithm, sign, name = "", reason = "", location = "" }) {
  const info = A.readCertificate(cert);
  const hashName = algorithm.hashFunction;

  // 1. room for the signature, as an incremental update
  const prep = await call("prepareSignature", [pdf, { page, rect, name, reason, location, date: pdfDate(), size: 16384 }]);
  const out = prep.bytes;
  const tail = latin1(out.subarray(prep.original));
  const br = tail.match(/\/ByteRange\s*\[\s*0\s+1000000000\s+1000000000\s+1000000000\s*\]/);
  const ct = tail.match(new RegExp(`/Contents\\s*<(0{${2 * prep.size}})>`));
  if (!br || !ct) throw new Error("could not prepare the signature field");
  const brAt = prep.original + br.index + br[0].indexOf("[");
  const brLen = br[0].length - br[0].indexOf("[");
  const cStart = prep.original + ct.index + ct[0].indexOf("<"); // the "<"
  const cEnd = cStart + 2 * prep.size + 2; // after the ">"

  // 2. the byte range: everything but the signature value itself
  const range = [0, cStart, cEnd, out.length - cEnd];
  const brText = `[${range.join(" ")}`;
  if (brText.length + 1 > brLen) throw new Error("the file is too large to sign");
  out.set(ascii(brText.padEnd(brLen - 1, " ") + "]"), brAt); // same width as the placeholder
  const msgDigest = await digest(hashName, A.concat([out.subarray(0, cStart), out.subarray(cEnd)]));

  // 3. the signed attributes: content type, the document's hash, and which certificate signs
  const certHash = await digest("SHA-256", cert);
  const essCertIdV2 = A.seq(A.octets(certHash), A.seq(A.seq(A.tlv(0xa4, info.issuer)), A.int(info.serial)));
  const attrs = [
    A.seq(A.oid(OID.contentType), A.setOf([A.oid(OID.data)])),
    A.seq(A.oid(OID.messageDigest), A.setOf([A.octets(msgDigest)])),
    A.seq(A.oid(OID.signingCertificateV2), A.setOf([A.seq(A.seq(essCertIdV2))])),
  ];
  const signedAttrs = A.setOf(attrs); // what is signed: the attributes as a DER SET
  const toSign = await digest(hashName, signedAttrs);

  // 4. the card signs (PIN asked by Web eID)
  let sig = await sign(toSign, hashName);
  const ecc = algorithm.cryptoAlgorithm === "ECC";
  if (ecc) sig = A.ecdsaDer(sig);

  // 5. the CMS SignedData
  const digestAlg = A.seq(A.oid(OID[hashName]));
  const sigAlg = ecc ? A.seq(A.oid(OID[`ECC-${hashName}`])) : A.seq(A.oid(OID[`RSA-${hashName}`]), A.nul());
  const signerInfo = A.seq(
    A.int(1),
    A.seq(info.issuer, A.int(info.serial)),
    digestAlg,
    A.tlv(0xa0, ...attrs.slice().sort((a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; })),
    sigAlg,
    A.octets(sig),
  );
  const signedData = A.seq(
    A.int(1),
    A.setOf([digestAlg]),
    A.seq(A.oid(OID.data)),
    A.tlv(0xa0, cert),
    A.setOf([signerInfo]),
  );
  const cms = A.seq(A.oid(OID.signedData), A.explicit(0, signedData));
  if (cms.length > prep.size) throw new Error("the signature is larger than the room made for it");

  // 6. into the file
  const hex = Array.from(cms, (b) => b.toString(16).padStart(2, "0")).join("");
  out.set(ascii(hex), cStart + 1);
  return { bytes: out, signer: info.subject, range };
}

// The name on the certificate, without the "(Signature)" the Belgian eID adds.
export function signerName(subject) {
  const n = subject.GN && subject.SN ? `${subject.GN} ${subject.SN}` : subject.CN || "";
  return n.replace(/\s*\((Signature|Signing)\)\s*$/i, "").trim();
}
