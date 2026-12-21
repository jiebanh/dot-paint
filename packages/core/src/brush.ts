export type BrushShape = "circle" | "square";

export interface BrushOffset {
  dx: number;
  dy: number;
}

const maskCache = new Map<string, BrushOffset[]>();

export function getBrushMask(shape: BrushShape, size: number): BrushOffset[] {
  if (size < 1) throw new RangeError("brush size must be >= 1");
  const key = `${shape}:${size}`;
  const cached = maskCache.get(key);
  if (cached) return cached;

  const radius = (size - 1) / 2;
  const extent = Math.ceil(radius);
  const offsets: BrushOffset[] = [];
  for (let dy = -extent; dy <= extent; dy++) {
    for (let dx = -extent; dx <= extent; dx++) {
      const inShape =
        shape === "square"
          ? Math.abs(dx) <= radius + 0.5 && Math.abs(dy) <= radius + 0.5
          : dx * dx + dy * dy <= (radius + 0.5) * (radius + 0.5);
      if (inShape) offsets.push({ dx: dx || 0, dy: dy || 0 });
    }
  }
  maskCache.set(key, offsets);
  return offsets;
}

export function stampBrush(
  centerX: number,
  centerY: number,
  shape: BrushShape,
  size: number,
  width: number,
  height: number,
  out: Set<number>,
): void {
  for (const { dx, dy } of getBrushMask(shape, size)) {
    const x = centerX + dx;
    const y = centerY + dy;
    if (x >= 0 && x < width && y >= 0 && y < height) {
      out.add(y * width + x);
    }
  }
}

export function walkLine(x0: number, y0: number, x1: number, y1: number, visit: (x: number, y: number) => void): void {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    visit(x, y);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

/**
 * Accumulates one pointer drag (mousedown -> mouseup) into a single diff list,
 * so a whole stroke becomes one undo step regardless of how many cells it touched.
 */
export class Stroke {
  private touched = new Map<number, number>();
  private lastPoint: { x: number; y: number } | null = null;

  constructor(
    private pixels: Uint8Array,
    private width: number,
    private height: number,
    private shape: BrushShape,
    private size: number,
    private paletteIndex: number,
  ) {}

  addPoint(x: number, y: number): void {
    const cells = new Set<number>();
    if (this.lastPoint) {
      walkLine(this.lastPoint.x, this.lastPoint.y, x, y, (lx, ly) => {
        stampBrush(lx, ly, this.shape, this.size, this.width, this.height, cells);
      });
    } else {
      stampBrush(x, y, this.shape, this.size, this.width, this.height, cells);
    }
    for (const index of cells) {
      if (!this.touched.has(index)) {
        this.touched.set(index, this.pixels[index]);
      }
    }
    this.lastPoint = { x, y };
  }

  finish(): { index: number; prevValue: number; newValue: number }[] {
    const diffs: { index: number; prevValue: number; newValue: number }[] = [];
    for (const [index, prevValue] of this.touched) {
      if (prevValue !== this.paletteIndex) {
        diffs.push({ index, prevValue, newValue: this.paletteIndex });
      }
    }
    return diffs;
  }
}

/**
 * The diffs for one straight line from (x0, y0) to (x1, y1) drawn with the
 * given brush (line tool, issue #57). A single call covers the whole line,
 * so committing it is one undo step. Endpoints may lie outside the canvas:
 * cells that fall off the edge are simply clipped.
 */
export function lineDiffs(
  pixels: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  shape: BrushShape,
  size: number,
  paletteIndex: number,
): { index: number; prevValue: number; newValue: number }[] {
  // walkLine breaks ties toward its starting end, so dragging the same two
  // points in opposite directions would give different lines. Always walking
  // from the same end makes the result depend only on the two points.
  if (x1 < x0 || (x1 === x0 && y1 < y0)) {
    [x0, y0, x1, y1] = [x1, y1, x0, y0];
  }
  const stroke = new Stroke(pixels, width, height, shape, size, paletteIndex);
  stroke.addPoint(x0, y0);
  stroke.addPoint(x1, y1);
  return stroke.finish();
}

/** tan(22.5°): the boundary between snapping to an axis and snapping to a diagonal. */
const SNAP_AXIS_RATIO = Math.tan(Math.PI / 8);

/**
 * Moves (x1, y1) so the line from (x0, y0) is horizontal, vertical or at 45°,
 * whichever direction is nearest (Shift while drawing a line, issue #57). A diagonal
 * takes the longer of the two distances, so the end follows the pointer.
 */
export function snapLine(x0: number, y0: number, x1: number, y1: number): { x: number; y: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  if (ady <= adx * SNAP_AXIS_RATIO) return { x: x1, y: y0 };
  if (adx <= ady * SNAP_AXIS_RATIO) return { x: x0, y: y1 };
  const d = Math.max(adx, ady);
  return { x: x0 + Math.sign(dx) * d, y: y0 + Math.sign(dy) * d };
}

/**
 * Moves (x1, y1) so the rectangle from (x0, y0) to it is a square, taking the
 * longer side so the corner follows the pointer (Shift while drawing an
 * ellipse makes a circle, issue #58).
 */
export function snapSquare(x0: number, y0: number, x1: number, y1: number): { x: number; y: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = Math.max(Math.abs(dx), Math.abs(dy));
  // A zero-length side has no sign; it grows the same way as the other one.
  const sx = Math.sign(dx) || Math.sign(dy) || 1;
  const sy = Math.sign(dy) || Math.sign(dx) || 1;
  return { x: x0 + sx * d, y: y0 + sy * d };
}

/**
 * The diffs for the ellipse inscribed in the rectangle with corners (x0, y0)
 * and (x1, y1), both inclusive, in any order (ellipse tool, issue #58).
 *
 * A cell belongs to the ellipse when its center is inside the ellipse whose
 * edge touches the outer edges of the rectangle. That rule works the same for
 * odd and even sizes, always reaches all four sides of the rectangle, and is
 * symmetric, so small ellipses come out as clean pixel art. The outline is
 * the cells of that region with a 4-neighbor outside it, which keeps it one
 * cell thin and closed; a brush larger than 1 is stamped along it. `filled`
 * paints the inside too. One call is one undo step; cells off the canvas are
 * clipped.
 */
export function ellipseDiffs(
  pixels: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  shape: BrushShape,
  size: number,
  paletteIndex: number,
  filled: boolean,
): { index: number; prevValue: number; newValue: number }[] {
  const left = Math.min(x0, x1);
  const top = Math.min(y0, y1);
  const w = Math.abs(x1 - x0) + 1;
  const h = Math.abs(y1 - y0) + 1;
  const a = w / 2;
  const b = h / 2;

  // Rows are symmetric about the center, so each row of the region is one
  // span [left + inset, left + w - 1 - inset] around the middle.
  const insets: number[] = [];
  for (let row = 0; row < h; row++) {
    const ny = (row + 0.5 - b) / b;
    const halfSpan = a * Math.sqrt(Math.max(0, 1 - ny * ny));
    // The leftmost cell whose center (col + 0.5) is within halfSpan of the middle (a).
    insets.push(Math.max(0, Math.ceil(a - halfSpan - 0.5)));
  }
  const inside = (col: number, row: number) =>
    row >= 0 && row < h && col >= insets[row] && col <= w - 1 - insets[row];

  const cells = new Set<number>();
  const add = (col: number, row: number) => {
    const x = left + col;
    const y = top + row;
    if (x >= 0 && x < width && y >= 0 && y < height) cells.add(y * width + x);
  };
  for (let row = 0; row < h; row++) {
    for (let col = insets[row]; col <= w - 1 - insets[row]; col++) {
      const edge = !inside(col - 1, row) || !inside(col + 1, row) || !inside(col, row - 1) || !inside(col, row + 1);
      if (edge) {
        if (size === 1) add(col, row);
        else stampBrush(left + col, top + row, shape, size, width, height, cells);
      } else if (filled) {
        add(col, row);
      }
    }
  }

  const diffs: { index: number; prevValue: number; newValue: number }[] = [];
  for (const index of cells) {
    if (pixels[index] !== paletteIndex) diffs.push({ index, prevValue: pixels[index], newValue: paletteIndex });
  }
  return diffs;
}

