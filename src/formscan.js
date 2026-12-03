// SPDX-License-Identifier: AGPL-3.0-or-later
// Finding the fields of a flat form: rows of underscores, answer lines, empty boxes and table cells, check
// boxes, and the words that label each of them. Page points, origin top left, y down (as on screen).
// The engine collects what the page shows (engine.js, detectFields); this decides what is a field.

const lower = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const DATE_WORDS = /\b(date|datum|fecha|data|tarih|datu|day|jour|tag|dzien)\b|naissance|birth|geboorte|geburt|nascimento|nascita|urodzenia|dogum|nasterii|\b(dd|jj|tt|gg)\s*[/.-]\s*mm\b|\bmm\s*[/.-]\s*(dd|jj)\b|\b(yyyy|aaaa|jjjj|rrrr)\b/;
const SIGN_WORDS = /signature|sign here|\bsigned\b|handtekening|getekend|unterschrift|unterzeichne|assinatura|podpis|\bimza|semnatur|paraaf|paraphe/;

export function kindOf(label) {
  const s = lower(label || "");
  if (SIGN_WORDS.test(s)) return "sign";
  if (DATE_WORDS.test(s)) return "date";
  return "text";
}

// A label as a field name: without the colon, the dots or the star at its end.
export function cleanLabel(s) {
  let t = String(s || "").replace(/[_…]+/g, " ").replace(/\s+/g, " ").trim();
  t = t.replace(/^[\s\-–•*·□☐❑]+/, "").replace(/[\s:.*·…\-–(]+$/, "").trim();
  if (t.length > 48) t = t.slice(0, 48).replace(/\s+\S*$/, "");
  return t;
}

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const inside = (c, r) => { const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2; return cx > r[0] && cx < r[2] && cy > r[1] && cy < r[3]; };
const area = (r) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
const iou = (a, b) => { const i = overlap(a[0], a[2], b[0], b[2]) * overlap(a[1], a[3], b[1], b[3]); return i / Math.max(1e-6, Math.min(area(a), area(b))); };

// Joins pieces of one straight line (several strokes, a dashed line, the edges of touching boxes).
function mergeSegs(list, horizontal) {
  const key = horizontal ? "y" : "x";
  const a0 = horizontal ? "x0" : "y0", a1 = horizontal ? "x1" : "y1";
  // lines at (almost) the same height, or the same place across
  const groups = [];
  for (const s of list.slice().sort((p, q) => p[key] - q[key])) {
    const g = groups[groups.length - 1];
    if (g && s[key] - g.at <= 0.9) g.items.push(s);
    else groups.push({ at: s[key], items: [s] });
  }
  const out = [];
  for (const g of groups) {
    const at = g.items.reduce((n, x) => n + x[key], 0) / g.items.length;
    let cur = null;
    for (const s of g.items.sort((p, q) => p[a0] - q[a0])) {
      if (cur && s[a0] <= cur[a1] + 2.5) cur[a1] = Math.max(cur[a1], s[a1]);
      else { cur = { ...s, [key]: at }; out.push(cur); }
    }
  }
  return out;
}

export function findFields({ W, H, lines = [], segs = [], boxes = [], widgets = [], checks = [], ink = null }) {
  const chars = lines.flatMap((l) => l.chars.map((c) => ({ ...c, line: l })));
  // what is written in a rectangle: letters, or on a scan without a text layer, ink (its outline, no words)
  const textIn = (r) => {
    const t = chars.filter((c) => c.c.trim() && c.c !== "_" && inside(c, r));
    if (t.length || !ink) return t;
    const b = ink(r);
    return b ? [{ c: "", ink: true, x0: b[0], y0: b[1], x1: b[2], y1: b[3] }] : [];
  };
  const words = (list) => cleanLabel(list.filter((t) => !t.ink).map((t) => t.c).join(""));
  const found = [];
  const add = (f) => {
    const r = [f.x, f.y, f.x + f.w, f.y + f.h];
    if (f.w < 6 || f.h < 6) return;
    if (widgets.some((w) => iou(w, r) > 0.3)) return;
    if (found.some((g) => iou([g.x, g.y, g.x + g.w, g.y + g.h], r) > 0.45)) return;
    found.push(f);
  };

  // The words on the same row to the left of x, back to a wide gap or another answer space.
  const labelLeft = (x, y0, y1) => {
    const row = chars.filter((c) => c.x1 <= x + 2 && overlap(c.y0, c.y1, y0, y1) >= Math.min(c.y1 - c.y0, y1 - y0) * 0.5).sort((a, b) => b.x1 - a.x1);
    let out = "", edge = x;
    for (const c of row) {
      if (c.c === "_" || edge - c.x1 > (out ? 14 : 160)) break;
      out = c.c + out;
      edge = c.x0;
    }
    return cleanLabel(out);
  };
  const labelRight = (x, y0, y1) => {
    const row = chars.filter((c) => c.x0 >= x - 1 && overlap(c.y0, c.y1, y0 - 2, y1 + 2) > 0).sort((a, b) => a.x0 - b.x0);
    let out = "", edge = x;
    for (const c of row) {
      if (c.c === "_" || ["☐", "□", "❑"].includes(c.c) || c.x0 - edge > (out ? 12 : 30)) break;
      out += c.c;
      edge = c.x1;
    }
    return cleanLabel(out);
  };
  const lineText = (l) => cleanLabel(l.chars.map((c) => c.c).join(""));
  const labelAbove = (x0, x1, y, reach = 40) => {
    const l = lines.filter((l) => l.y1 <= y + 1 && l.y1 >= y - reach && overlap(l.x0, l.x1, x0 - 20, x1) > 0).sort((a, b) => b.y1 - a.y1)[0];
    return l ? lineText(l) : "";
  };
  const labelBelow = (x0, x1, y) => {
    const l = lines.filter((l) => l.y0 >= y - 1 && l.y0 <= y + 16 && overlap(l.x0, l.x1, x0, x1) > 0).sort((a, b) => a.y0 - b.y0)[0];
    return l ? lineText(l) : "";
  };
  // How far up from y the page is empty over [x0, x1] (to the nearest words above).
  const roomAbove = (x0, x1, y, most) => {
    let top = y - most;
    for (const c of chars) if (c.c.trim() && c.y1 <= y - 0.5 && c.y1 > top && overlap(c.x0, c.x1, x0, x1) > 0) top = c.y1;
    return y - top;
  };

  /* 1. Rows of underscores (or dot leaders) in the text: "Name: ________", "Date: __/__/____" */
  for (const l of lines) {
    const cs = l.chars;
    for (let i = 0; i < cs.length; i++) {
      const lead = cs[i].c === "_" ? "_" : cs[i].c === "." || cs[i].c === "…" ? "." : null;
      if (!lead) continue;
      let j = i, marks = 0, slash = false;
      while (j < cs.length) {
        const c = cs[j].c;
        if (c === lead || (lead === "." && c === "…")) marks++;
        else if (lead === "_" && (c === "/" || c === "-" || c === ".") && cs[j + 1]?.c === "_") slash = true;
        else if (c === " " && cs[j + 1]?.c === lead) { /* spaced underscores */ }
        else break;
        j++;
      }
      const run = cs.slice(i, j);
      i = j - 1;
      if (lead === "_" ? marks < 3 : marks < 5) continue;
      const x0 = run[0].x0, x1 = run[run.length - 1].x1;
      if (x1 - x0 < 12) continue;
      const size = Math.max(...run.map((c) => c.size || c.y1 - c.y0));
      const y1 = Math.max(...run.map((c) => c.y1));
      const h = Math.max(12, Math.min(22, size * 1.25));
      // the words before this run on its line (after an earlier run), or else after it, or the line above
      let before = "", edge = x0;
      for (let k = j - run.length - 1; k >= 0; k--) {
        const c = cs[k];
        if (c.c === "_" || c.x1 > x0 + 1 || edge - c.x1 > (before.trim() ? 14 : 40)) break;
        before = c.c + before;
        edge = c.x0;
      }
      let label = cleanLabel(before);
      if (!label) label = cleanLabel(cs.slice(j).map((c) => c.c).join("").split(/_{2,}/)[0]);
      if (!label) label = labelAbove(x0, x1, y1 - h, 24);
      const kind = slash ? "date" : kindOf(label);
      // a date needs room for dd/mm/yyyy: a short run of underscores grows to the right when nothing is there
      let w = x1 - x0;
      if (kind === "date" && w < 70 && !chars.some((c) => c.c.trim() && c.x0 >= x1 - 0.5 && c.x0 < x0 + 70 && overlap(c.y0, c.y1, y1 - h, y1) > 0)) w = Math.min(70, W - x0 - 8);
      add({ kind, x: x0, y: y1 - h, w, h: kind === "sign" ? Math.min(40, h + roomAbove(x0, x1, y1 - h, 22)) : h, label, from: "underscores" });
    }
  }

  /* 2. Lines and boxes that are drawn */
  const hs = mergeSegs(segs.filter((s) => s.dir === "h" && s.x1 - s.x0 >= 4), true);
  const vs = mergeSegs(segs.filter((s) => s.dir === "v" && s.y1 - s.y0 >= 4), false);
  const usedH = hs.map(() => []);
  const cells = [];
  hs.forEach((top, ti) => {
    // the next line down that runs over the same width
    let best = null;
    hs.forEach((bot, bi) => {
      if (bot.y <= top.y + 5 || bot.y - top.y > 420) return;
      if (overlap(top.x0, top.x1, bot.x0, bot.x1) < 8) return;
      if (!best || bot.y < best.bot.y) best = { bot, bi };
    });
    if (!best) return;
    const { bot, bi } = best;
    const ox0 = Math.max(top.x0, bot.x0) - 1.5, ox1 = Math.min(top.x1, bot.x1) + 1.5;
    const posts = vs.filter((v) => v.x >= ox0 && v.x <= ox1 && v.y0 <= top.y + 1.6 && v.y1 >= bot.y - 1.6).map((v) => v.x).sort((a, b) => a - b);
    const xs = posts.filter((x, k) => k === 0 || x - posts[k - 1] > 3);
    for (let k = 0; k + 1 < xs.length; k++) {
      cells.push([xs[k], top.y, xs[k + 1], bot.y]);
      usedH[ti].push([xs[k], xs[k + 1]]);
      usedH[bi].push([xs[k], xs[k + 1]]);
    }
  });
  const seen = new Set();
  const infos = [];
  for (const c of cells) {
    const key = c.map((v) => Math.round(v)).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    infos.push({ c, text: textIn([c[0] + 0.5, c[1] + 0.5, c[2] - 0.5, c[3] - 0.5]) });
  }
  // an empty cell right next to this one, on the same row: then this one only holds the label
  const emptyRight = (c) => infos.some((o) => !o.text.length && Math.abs(o.c[0] - c[2]) < 2 && overlap(o.c[1], o.c[3], c[1], c[3]) > (c[3] - c[1]) * 0.6);
  for (const { c, text } of infos) {
    const [x0, y0, x1, y1] = c, w = x1 - x0, h = y1 - y0;
    if (area(c) > 0.3 * W * H) continue; // a frame round the page
    if (!text.length) {
      if (w >= 5 && w <= 24 && h >= 5 && h <= 24 && w / h > 0.7 && w / h < 1.43) {
        add({ kind: "check", x: x0 + 0.5, y: y0 + 0.5, w: w - 1, h: h - 1, label: labelRight(x1, y0, y1) || labelLeft(x0, y0, y1), from: "box" });
        continue;
      }
      if (w < 14 || h < 8) continue;
      const label = labelLeft(x0, y0, y1) || labelAbove(x0, x1, y0, 30);
      const kind = kindOf(label);
      add({ kind, x: x0 + 1, y: y0 + 1, w: w - 2, h: h - 2, label, multiline: kind === "text" && h > 36 && w > 60, from: "cell" });
      continue;
    }
    // words only at the top of the box (a label in the box) with room under them
    const tBottom = Math.max(...text.map((t) => t.y1)), tTop = Math.min(...text.map((t) => t.y0));
    const tRight = Math.max(...text.map((t) => t.x1));
    if (tTop - y0 < h * 0.45 && y1 - tBottom >= 11 && (tBottom - y0) <= h * 0.55) {
      const label = words(text.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0));
      const fy = tBottom + 1, fh = y1 - 1 - fy;
      const kind = kindOf(label);
      add({ kind, x: x0 + 1, y: fy, w: w - 2, h: fh, label, multiline: kind === "text" && fh > 36 && w > 60, from: "cell-label" });
      continue;
    }
    // words only on the left (a label in the box) with room to their right
    if (x1 - tRight >= 40 && tRight - x0 < w * 0.6 && !emptyRight(c)) {
      const label = words(text.sort((a, b) => a.x0 - b.x0));
      add({ kind: kindOf(label), x: tRight + 3, y: y0 + 1, w: x1 - tRight - 4, h: h - 2, label, from: "cell-left" });
    }
  }

  // Answer lines: a straight line with nothing written on it
  hs.forEach((s, i) => {
    const len = s.x1 - s.x0;
    if (len < 24) return;
    const used = usedH[i].reduce((n, [a, b]) => n + overlap(a, b, s.x0, s.x1), 0);
    if (used > len * 0.5) return; // the edge of a box or a table
    const band = [s.x0 + 1, s.y - 14, s.x1 - 1, s.y - 0.6];
    if (chars.some((c) => c.c.trim() && inside(c, band)) || ink?.(band)) return; // words sit on it: an underline
    let label = labelLeft(s.x0, s.y - 14, s.y + 1);
    let where = "left";
    if (!label) { label = labelBelow(s.x0, s.x1, s.y); where = "below"; }
    if (!label || (where === "below" && kindOf(label) === "text" && len > 0.6 * W)) { const a = labelAbove(s.x0, s.x1, s.y - 14, 36); if (a) { label = a; where = "above"; } }
    if (!label && len > 0.6 * W) return; // a rule across the page, not an answer line
    if (where === "below" && label && kindOf(label) === "text" && label.length > 40) label = "";
    const kind = kindOf(label);
    const room = roomAbove(s.x0, s.x1, s.y, kind === "sign" ? 40 : 20);
    const h = Math.max(10, Math.min(kind === "sign" ? 40 : 18, room - 1));
    add({ kind, x: s.x0, y: s.y - h, w: len, h: h - 0.5, label, from: "line" });
  });

  // Check boxes found in the pixels of a scan
  for (const r of checks) add({ kind: "check", x: r[0], y: r[1], w: r[2] - r[0], h: r[3] - r[1], label: labelRight(r[2], r[1], r[3]) || labelLeft(r[0], r[1], r[3]), from: "scan-box" });

  /* 3. Shaded answer boxes without a border */
  for (const b of boxes) {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (!b.light || w < 30 || h < 10 || h > 120 || w * h > 0.2 * W * H) continue;
    const r = [b.x0, b.y0, b.x1, b.y1];
    if (textIn(r).length) continue;
    const label = labelLeft(b.x0, b.y0, b.y1) || labelAbove(b.x0, b.x1, b.y0, 30);
    const kind = kindOf(label);
    add({ kind, x: b.x0, y: b.y0, w, h, label, multiline: kind === "text" && h > 36 && w > 60, from: "shade" });
  }

  return found.sort((a, b) => a.y - b.y || a.x - b.x);
}

/* ---------- lines and boxes in the pixels of a scan ---------- */

// gray: one byte a pixel (0 black, 255 white), w x h pixels at `scale` pixels a point.
// Returns segments in points ({ dir: "h", x0, x1, y } / { dir: "v", y0, y1, x }) and the check boxes found.
export function rasterShapes(gray, w, h, scale) {
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) dark[i] = gray[i] < 150 ? 1 : 0;
  const segs = [];
  const minH = Math.round(24 * scale), minV = Math.round(9 * scale);
  // horizontal runs, then joined over the rows a thick line covers
  const rows = [];
  for (let y = 0; y < h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const d = x < w && dark[y * w + x];
      if (d && start < 0) start = x;
      else if (!d && start >= 0) {
        // a gap of one or two pixels does not end a scanned line
        if (x + 2 < w && (dark[y * w + x + 1] || dark[y * w + x + 2])) continue;
        if (x - start >= minH) rows.push([start, x - 1, y]);
        start = -1;
      }
    }
  }
  const joined = [];
  for (const r of rows) {
    const j = joined.find((s) => s.yEnd >= r[2] - 1 && Math.abs(s.x0 - r[0]) <= 4 && Math.abs(s.x1 - r[1]) <= 4);
    if (j && r[2] - j.y0 <= 5) { j.yEnd = r[2]; j.x0 = Math.min(j.x0, r[0]); j.x1 = Math.max(j.x1, r[1]); }
    else joined.push({ x0: r[0], x1: r[1], y0: r[2], yEnd: r[2] });
  }
  for (const s of joined) if (s.yEnd - s.y0 <= 5) segs.push({ dir: "h", x0: s.x0 / scale, x1: s.x1 / scale, y: (s.y0 + s.yEnd) / 2 / scale });
  // vertical runs: only the ones that meet a horizontal line at both ends become box edges
  const cols = [];
  for (let x = 0; x < w; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const d = y < h && dark[y * w + x];
      if (d && start < 0) start = y;
      else if (!d && start >= 0) {
        if (y - start >= minV) cols.push([start, y - 1, x]);
        start = -1;
      }
    }
  }
  const hz = segs.filter((s) => s.dir === "h");
  const near = (y, x) => hz.some((s) => Math.abs(s.y - y) <= 2.5 && x >= s.x0 - 3 && x <= s.x1 + 3);
  const vjoined = [];
  for (const c of cols) {
    const j = vjoined.find((s) => s.xEnd >= c[2] - 1 && Math.abs(s.y0 - c[0]) <= 4 && Math.abs(s.y1 - c[1]) <= 4);
    if (j && c[2] - j.x0 <= 5) { j.xEnd = c[2]; j.y0 = Math.min(j.y0, c[0]); j.y1 = Math.max(j.y1, c[1]); }
    else vjoined.push({ y0: c[0], y1: c[1], x0: c[2], xEnd: c[2] });
  }
  for (const v of vjoined) {
    if (v.xEnd - v.x0 > 5) continue;
    const x = (v.x0 + v.xEnd) / 2 / scale, y0 = v.y0 / scale, y1 = v.y1 / scale;
    if (near(y0, x) && near(y1, x)) segs.push({ dir: "v", y0, y1, x });
  }
  // small squares: check boxes, whose edges are too short for the lines above
  const boxes = [];
  const lo = Math.round(6 * scale), hi = Math.round(22 * scale);
  const darkRow = (y, x0, x1) => { let n = 0; for (let x = x0; x <= x1; x++) n += dark[y * w + x]; return n / (x1 - x0 + 1); };
  const darkCol = (x, y0, y1) => { let n = 0; for (let y = y0; y <= y1; y++) n += dark[y * w + x]; return n / (y1 - y0 + 1); };
  const taken = [];
  for (let y = 1; y < h - lo; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const d = x < w && dark[y * w + x];
      if (d && start < 0) start = x;
      else if (!d && start >= 0) {
        const len = x - start;
        if (len >= lo && len <= hi && !dark[(y - 1) * w + start + (len >> 1)]) {
          const x0 = start, x1 = x - 1;
          // the bottom edge: a row about `len` lower that is dark over the same width
          for (let by = y + Math.round(len * 0.75); by <= Math.min(h - 1, y + Math.round(len * 1.3)); by++) {
            if (darkRow(by, x0 + 1, x1 - 1) < 0.85) continue;
            if (darkCol(x0, y, by) < 0.85 && darkCol(x0 + 1, y, by) < 0.85) break;
            if (darkCol(x1, y, by) < 0.85 && darkCol(x1 - 1, y, by) < 0.85) break;
            // empty inside (or ticked: a few marks are fine)
            let ink = 0, all = 0;
            for (let yy = y + 3; yy < by - 2; yy++) for (let xx = x0 + 3; xx < x1 - 2; xx++) { ink += dark[yy * w + xx]; all++; }
            if (all && ink / all > 0.35) break;
            const r = [x0 / scale, y / scale, (x1 + 1) / scale, (by + 1) / scale];
            if (!taken.some((t) => iou(t, r) > 0.3)) { taken.push(r); boxes.push(r); }
            break;
          }
        }
        start = -1;
      }
    }
  }
  // ink inside a rectangle of points (kept 2 points off its edges, which are often lines): its outline, or null
  const S = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += dark[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; }
  }
  const sum = (x0, y0, x1, y1) => S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0];
  const ink = (r) => {
    const x0 = Math.max(0, Math.round((r[0] + 2) * scale)), y0 = Math.max(0, Math.round((r[1] + 2) * scale));
    const x1 = Math.min(w, Math.round((r[2] - 2) * scale)), y1 = Math.min(h, Math.round((r[3] - 2) * scale));
    if (x1 - x0 < 2 || y1 - y0 < 2 || sum(x0, y0, x1, y1) < 6) return null;
    let top = y0, bottom = y1, left = x0, right = x1;
    while (top < y1 && !sum(x0, top, x1, top + 1)) top++;
    while (bottom > top && !sum(x0, bottom - 1, x1, bottom)) bottom--;
    while (left < x1 && !sum(left, y0, left + 1, y1)) left++;
    while (right > left && !sum(right - 1, y0, right, y1)) right--;
    return [left / scale, top / scale, right / scale, bottom / scale];
  };
  return { segs, checks: boxes, ink };
}
