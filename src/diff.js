// SPDX-License-Identifier: AGPL-3.0-or-later
// Word-by-word comparison of two documents (Myers' difference algorithm, as used by `git diff`).
// Runs in the PDF worker. Input: the words of both documents with their position on the page.

// Shortest edit script between two token arrays. Returns runs [{ op: "eq"|"del"|"ins", a0, a1, b0, b1 }]
// over index ranges, or null when the documents differ in more than `maxD` places.
export function diffTokens(a, b, maxD = 2500) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let ea = a.length, eb = b.length;
  while (ea > pre && eb > pre && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const N = ea - pre, M = eb - pre;
  const at = (i) => a[pre + i], bt = (j) => b[pre + j];
  const edits = []; // [op, i, j] on the trimmed middle, in reverse order

  if (N > 0 || M > 0) {
    const MAX = N + M;
    const off = MAX + 1;
    const V = new Int32Array(2 * MAX + 3);
    const trace = [];
    let found = -1;
    for (let d = 0; d <= Math.min(MAX, maxD); d++) {
      trace.push(V.slice(off - d, off + d + 1));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && at(x) === bt(y)) { x++; y++; }
        V[off + k] = x;
        if (x >= N && y >= M) { found = d; break; }
      }
      if (found >= 0) break;
    }
    if (found < 0) return null;
    let x = N, y = M;
    for (let d = found; d > 0; d--) {
      const v = trace[d];
      const get = (k) => v[k + d];
      const k = x - y;
      const prevK = k === -d || (k !== d && get(k - 1) < get(k + 1)) ? k + 1 : k - 1;
      const px = get(prevK), py = px - prevK;
      while (x > px && y > py) { edits.push(["eq", x - 1, y - 1]); x--; y--; }
      if (x === px) edits.push(["ins", x, py]); else edits.push(["del", px, y]);
      x = px; y = py;
    }
    while (x > 0 && y > 0) { edits.push(["eq", x - 1, y - 1]); x--; y--; }
  }

  // Runs over the full arrays (prefix and suffix are equal).
  const runs = [];
  const push = (op, a0, a1, b0, b1) => {
    const last = runs[runs.length - 1];
    if (last && last.op === op && last.a1 === a0 && last.b1 === b0) { last.a1 = a1; last.b1 = b1; }
    else runs.push({ op, a0, a1, b0, b1 });
  };
  if (pre) push("eq", 0, pre, 0, pre);
  for (let i = edits.length - 1; i >= 0; i--) {
    const [op, x, y] = edits[i];
    if (op === "eq") push("eq", pre + x, pre + x + 1, pre + y, pre + y + 1);
    else if (op === "del") push("del", pre + x, pre + x + 1, pre + y, pre + y);
    else push("ins", pre + x, pre + x, pre + y, pre + y + 1);
  }
  if (ea < a.length) push("eq", ea, a.length, eb, b.length);
  return runs;
}

// An insertion or removal between equal words can often sit in several places ("x The rent ... The y"):
// slide it to where it reads best, ending at a sentence end and starting with a capital.
function slideRuns(runs, a, b) {
  const nice = (toks, i0, i1) => {
    if (i1 <= i0) return 0;
    let s = 0;
    if (/[.!?:;]["')\]]?$/.test(toks[i1 - 1])) s += 2;
    if (/^\p{Lu}/u.test(toks[i0])) s += 1;
    return s;
  };
  for (let i = 1; i < runs.length - 1; i++) {
    const r = runs[i], prev = runs[i - 1], next = runs[i + 1];
    if (prev.op !== "eq" || next.op !== "eq" || (r.op !== "ins" && r.op !== "del")) continue;
    const toks = r.op === "ins" ? b : a;
    const lo = r.op === "ins" ? "b0" : "a0", hi = r.op === "ins" ? "b1" : "a1";
    let best = 0, bestScore = nice(toks, r[lo], r[hi]);
    // left: the word before the run equals the run's last word
    for (let s = 1; s <= prev[hi] - prev[lo] && toks[r[lo] - s] === toks[r[hi] - s]; s++) {
      const sc = nice(toks, r[lo] - s, r[hi] - s);
      if (sc > bestScore) { bestScore = sc; best = -s; }
    }
    // right: the word after the run equals the run's first word
    for (let s = 1; s <= next[hi] - next[lo] && toks[r[lo] + s - 1] === toks[r[hi] + s - 1]; s++) {
      const sc = nice(toks, r[lo] + s, r[hi] + s);
      if (sc > bestScore) { bestScore = sc; best = s; }
    }
    if (!best) continue;
    for (const k of ["a0", "a1", "b0", "b1"]) r[k] += best;
    prev.a1 += best; prev.b1 += best;
    next.a0 += best; next.b0 += best;
  }
  return runs.filter((r) => r.a1 > r.a0 || r.b1 > r.b0);
}

// Comparable form of a word: same letters in Unicode's composed form, typographic quotes and dashes alike.
export const norm = (t) => t.normalize("NFC").replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[‐‑‒–—]/g, "-");

// Boxes of a run of words, merged per line: [{ page, x0, y0, x1, y1 }]
function boxes(words, i0, i1) {
  const out = [];
  for (let i = i0; i < i1; i++) {
    const w = words[i];
    const last = out[out.length - 1];
    if (last && last.page === w.page && last.line === w.line && w.x0 >= last.x1 - 1 && w.x0 - last.x1 < 3 * (w.y1 - w.y0)) {
      last.x1 = Math.max(last.x1, w.x1); last.y0 = Math.min(last.y0, w.y0); last.y1 = Math.max(last.y1, w.y1);
    } else {
      out.push({ page: w.page, line: w.line, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 });
    }
  }
  return out.map(({ page, x0, y0, x1, y1 }) => ({ page, x0, y0, x1, y1 }));
}

// Where something was taken out or put in: just after the word before it (or before the word after it).
function anchor(words, i) {
  const w = words[i - 1] || words[i];
  if (!w) return null;
  const after = Boolean(words[i - 1]);
  return { page: w.page, x: after ? w.x1 + 1 : w.x0 - 1, y0: w.y0, y1: w.y1 };
}

const textOf = (words, i0, i1) => words.slice(i0, i1).map((w) => w.t).join(" ");

// wordsA / wordsB: [{ t, page, line, x0, y0, x1, y1 }] in reading order.
// Returns { mode, changes: [{ type: "changed"|"removed"|"added", a: { text, boxes, anchor }, b: {...} }] }.
export function compareWords(wordsA, wordsB) {
  const ta = wordsA.map((w) => norm(w.t)), tb = wordsB.map((w) => norm(w.t));
  let runs = diffTokens(ta, tb);
  if (runs) runs = slideRuns(runs, ta, tb);
  let mode = "words";
  let A = wordsA, B = wordsB;
  if (!runs) {
    // Too many differences for a word-by-word comparison: compare whole lines instead.
    const lines = (ws) => {
      const out = [];
      for (const w of ws) {
        const last = out[out.length - 1];
        if (last && last.page === w.page && last.line === w.line) { last.t += " " + w.t; last.x1 = Math.max(last.x1, w.x1); last.y0 = Math.min(last.y0, w.y0); last.y1 = Math.max(last.y1, w.y1); }
        else out.push({ ...w });
      }
      return out;
    };
    A = lines(wordsA); B = lines(wordsB);
    runs = diffTokens(A.map((w) => norm(w.t)), B.map((w) => norm(w.t)), 4000);
    mode = "lines";
    if (!runs) return { mode: "different", changes: [] };
  }
  const changes = [];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.op === "eq") continue;
    // a removal followed by an addition (or the other way round) is one replacement
    const n = runs[i + 1];
    if (n && n.op !== "eq" && n.op !== r.op) {
      const del = r.op === "del" ? r : n, ins = r.op === "ins" ? r : n;
      changes.push({ type: "changed", a: { text: textOf(A, del.a0, del.a1), boxes: boxes(A, del.a0, del.a1) }, b: { text: textOf(B, ins.b0, ins.b1), boxes: boxes(B, ins.b0, ins.b1) } });
      i++;
    } else if (r.op === "del") {
      changes.push({ type: "removed", a: { text: textOf(A, r.a0, r.a1), boxes: boxes(A, r.a0, r.a1) }, b: { text: "", boxes: [], anchor: anchor(B, r.b0) } });
    } else {
      changes.push({ type: "added", a: { text: "", boxes: [], anchor: anchor(A, r.a0) }, b: { text: textOf(B, r.b0, r.b1), boxes: boxes(B, r.b0, r.b1) } });
    }
  }
  return { mode, changes };
}
