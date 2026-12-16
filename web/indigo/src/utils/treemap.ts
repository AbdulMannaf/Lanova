/**
 * Squarified treemap layout (Bruls, Huizing, van Wijk): places weighted items in a rectangle so
 * each item's area matches its weight and the rectangles stay as square as possible.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Lays out `weights` (largest first works best) in the rectangle; returns one Rect per weight. */
export function squarify(weights: number[], box: Rect): Rect[] {
  const out: Rect[] = new Array(weights.length);
  const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (!total || box.w <= 0 || box.h <= 0) return weights.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const scale = (box.w * box.h) / total;
  const areas = weights.map((w) => Math.max(0, w) * scale);
  let { x, y, w, h } = box;
  let i = 0;
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, b) => a + b, 0);
    if (!s) return Infinity;
    const max = Math.max(...row);
    const min = Math.min(...row);
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  while (i < areas.length) {
    const side = Math.min(w, h);
    const row: number[] = [areas[i]];
    let j = i + 1;
    while (j < areas.length && worst([...row, areas[j]], side) <= worst(row, side)) row.push(areas[j++]);
    const sum = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      // Column along the left edge.
      const cw = h ? sum / h : 0;
      let cy = y;
      row.forEach((a, k) => {
        const rh = cw ? a / cw : 0;
        out[i + k] = { x, y: cy, w: cw, h: rh };
        cy += rh;
      });
      x += cw;
      w -= cw;
    } else {
      // Row along the top edge.
      const rh = w ? sum / w : 0;
      let cx = x;
      row.forEach((a, k) => {
        const cw = rh ? a / rh : 0;
        out[i + k] = { x: cx, y, w: cw, h: rh };
        cx += cw;
      });
      y += rh;
      h -= rh;
    }
    i = j;
  }
  return out;
}
