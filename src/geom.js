// SPDX-License-Identifier: AGPL-3.0-or-later
// Shapes that the screen and the PDF must draw the same way. Page space: points, y down.

// A cloud around a box: half-circle bumps along every side, bulging outward. Returns cubic Bézier
// segments [ax, ay, c1x, c1y, c2x, c2y, bx, by], clockwise from the top-left corner.
export function cloudSegments(x, y, w, h) {
  const r = Math.max(3, Math.min(10, Math.min(w, h) / 4));
  const out = [];
  // along one side from (ax, ay) to (bx, by), outward normal (nx, ny)
  const side = (ax, ay, bx, by, nx, ny) => {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(len / (2 * r)));
    const k = (4 / 3) * (len / n / 2); // control points of a half circle
    for (let i = 0; i < n; i++) {
      const sx = ax + ((bx - ax) * i) / n, sy = ay + ((by - ay) * i) / n;
      const ex = ax + ((bx - ax) * (i + 1)) / n, ey = ay + ((by - ay) * (i + 1)) / n;
      out.push([sx, sy, sx + nx * k, sy + ny * k, ex + nx * k, ey + ny * k, ex, ey]);
    }
  };
  side(x, y, x + w, y, 0, -1);
  side(x + w, y, x + w, y + h, 1, 0);
  side(x + w, y + h, x, y + h, 0, 1);
  side(x, y + h, x, y, -1, 0);
  return out;
}

// The outside of the cloud: the box grows by the height of a bump on every side.
export function cloudPad(w, h) {
  return Math.max(3, Math.min(10, Math.min(w, h) / 4));
}

// The line of a callout: from the tip it points at, through a short bend, to the middle of the side of the
// box that faces the tip. Returns [[tipX, tipY], [bendX, bendY], [endX, endY]].
export function calloutLine(box, tip) {
  const { x, y, w, h } = box;
  const bend = 14;
  let end, knee;
  if (tip.x < x) { end = [x, y + h / 2]; knee = [x - Math.min(bend, (x - tip.x) / 2), y + h / 2]; }
  else if (tip.x > x + w) { end = [x + w, y + h / 2]; knee = [x + w + Math.min(bend, (tip.x - x - w) / 2), y + h / 2]; }
  else if (tip.y < y) { end = [x + w / 2, y]; knee = [x + w / 2, y - Math.min(bend, (y - tip.y) / 2)]; }
  else { end = [x + w / 2, y + h]; knee = [x + w / 2, y + h + Math.min(bend, Math.max(0, tip.y - y - h) / 2)]; }
  return [[tip.x, tip.y], knee, end];
}

// The small caret mark (^) of an insertion: its box from the line it sits in.
export function caretBox(x, top, bottom) {
  const lh = Math.max(6, bottom - top);
  const w = Math.max(5, lh * 0.55);
  return [x - w / 2, top + lh * 0.5, x + w / 2, bottom + lh * 0.12];
}
