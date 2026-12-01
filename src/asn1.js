// SPDX-License-Identifier: AGPL-3.0-or-later
// A few DER (ASN.1) helpers: enough to read a certificate and to build a CMS signature.

export function concat(parts) {
  const list = [];
  const add = (p) => {
    if (p == null || p === false) return;
    if (p instanceof Uint8Array) list.push(p);
    else if (typeof p === "number") list.push(Uint8Array.of(p));
    else if (Array.isArray(p)) { if (p.every((x) => typeof x === "number")) list.push(Uint8Array.from(p)); else p.forEach(add); }
    else throw new Error("cannot encode " + typeof p);
  };
  parts.forEach(add);
  const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of list) { out.set(p, at); at += p.length; }
  return out;
}

function lengthBytes(n) {
  if (n < 0x80) return [n];
  const b = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) b.unshift(v & 255);
  return [0x80 | b.length, ...b];
}

export const tlv = (tag, ...parts) => { const body = concat(parts); return concat([[tag, ...lengthBytes(body.length)], body]); };
export const seq = (...parts) => tlv(0x30, ...parts);
// DER puts the elements of a SET OF in byte order
export function setOf(items) {
  const sorted = [...items].sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
  });
  return tlv(0x31, ...sorted);
}
export const octets = (b) => tlv(0x04, b);
export const nul = () => Uint8Array.of(0x05, 0x00);
export const explicit = (n, ...parts) => tlv(0xa0 | n, ...parts);

export function int(v) {
  let b;
  if (v instanceof Uint8Array) b = [...v];
  else { b = []; for (let x = v; x > 0; x = Math.floor(x / 256)) b.unshift(x & 255); if (!b.length) b = [0]; }
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b.shift();
  if (b[0] & 0x80) b.unshift(0);
  return tlv(0x02, b);
}

export function oid(s) {
  const n = s.split(".").map(Number);
  const out = [40 * n[0] + n[1]];
  for (const v of n.slice(2)) {
    const b = [v & 0x7f];
    for (let x = Math.floor(v / 128); x > 0; x = Math.floor(x / 128)) b.unshift(0x80 | (x & 0x7f));
    out.push(...b);
  }
  return tlv(0x06, out);
}

/* ---------- reading ---------- */

// One element: { tag, start, end, body } (body: where its content starts)
export function read(buf, at = 0) {
  const tag = buf[at];
  let len = buf[at + 1], hl = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new Error("bad DER length");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[at + 2 + i];
    hl = 2 + n;
  }
  const end = at + hl + len;
  if (end > buf.length) throw new Error("DER element runs past the end");
  return { tag, start: at, body: at + hl, end };
}

export function kids(buf, node) {
  const out = [];
  for (let at = node.body; at < node.end;) { const k = read(buf, at); out.push(k); at = k.end; }
  return out;
}

export const bytesOf = (buf, node) => buf.slice(node.start, node.end);
export const bodyOf = (buf, node) => buf.slice(node.body, node.end);

export function oidString(b) {
  const out = [Math.floor(b[0] / 40), b[0] % 40];
  let v = 0;
  for (let i = 1; i < b.length; i++) { v = v * 128 + (b[i] & 0x7f); if (!(b[i] & 0x80)) { out.push(v); v = 0; } }
  return out.join(".");
}

export function str(tag, b) {
  if (tag === 0x1e) { let s = ""; for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]); return s; }
  if (tag === 0x0c) return new TextDecoder().decode(b);
  return String.fromCharCode(...b);
}

export function time(tag, b) {
  const s = String.fromCharCode(...b);
  const m = tag === 0x17 ? s.match(/^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?Z$/) : s.match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?/);
  if (!m) return null;
  let y = Number(m[1]);
  if (tag === 0x17) y += y < 50 ? 2000 : 1900;
  return new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)));
}

const NAMES = { "2.5.4.3": "CN", "2.5.4.4": "SN", "2.5.4.42": "GN", "2.5.4.5": "serialNumber", "2.5.4.6": "C", "2.5.4.7": "L", "2.5.4.10": "O", "2.5.4.11": "OU", "2.5.4.97": "orgId", "1.2.840.113549.1.9.1": "email" };

export function nameOf(buf, node) {
  const out = {};
  for (const rdn of kids(buf, node)) for (const atv of kids(buf, rdn)) {
    const [o, v] = kids(buf, atv);
    const key = NAMES[oidString(bodyOf(buf, o))];
    if (key) out[key] = str(v.tag, bodyOf(buf, v));
  }
  return out;
}

// What a signature needs from a certificate (DER bytes).
export function readCertificate(der) {
  const cert = read(der);
  const [tbs] = kids(der, cert);
  const t = kids(der, tbs);
  let i = t[0].tag === 0xa0 ? 1 : 0;
  const serial = t[i], issuer = t[i + 2], validity = t[i + 3], subject = t[i + 4], spki = t[i + 5];
  const [notBefore, notAfter] = kids(der, validity);
  const [alg] = kids(der, spki);
  const algKids = kids(der, alg);
  const keyAlg = oidString(bodyOf(der, algKids[0]));
  const curve = algKids[1]?.tag === 0x06 ? oidString(bodyOf(der, algKids[1])) : null;
  // RSA key length in bits, from the modulus inside the public key
  let keyBits = null;
  if (keyAlg === "1.2.840.113549.1.1.1") {
    try {
      const bits = bodyOf(der, kids(der, spki)[1]);
      let n = bodyOf(bits, kids(bits, read(bits, 1))[0]);
      while (n.length > 1 && n[0] === 0) n = n.slice(1);
      keyBits = n.length * 8;
    } catch { /* unusual key */ }
  }
  return {
    der,
    spki: bytesOf(der, spki),
    keyBits,
    serial: bodyOf(der, serial),
    issuer: bytesOf(der, issuer),
    subject: nameOf(der, subject),
    issuerName: nameOf(der, issuer),
    notBefore: time(notBefore.tag, bodyOf(der, notBefore)),
    notAfter: time(notAfter.tag, bodyOf(der, notAfter)),
    keyType: keyAlg === "1.2.840.10045.2.1" ? "EC" : keyAlg === "1.2.840.113549.1.1.1" ? "RSA" : keyAlg,
    curve,
  };
}

// ECDSA signatures come as r||s (as a card returns them) or already as DER; CMS wants DER.
export function ecdsaDer(sig) {
  try {
    const top = read(sig);
    if (top.tag === 0x30 && top.end === sig.length) {
      const k = kids(sig, top);
      if (k.length === 2 && k[0].tag === 0x02 && k[1].tag === 0x02) return sig;
    }
  } catch { /* raw */ }
  const half = sig.length / 2;
  return seq(int(sig.slice(0, half)), int(sig.slice(half)));
}
