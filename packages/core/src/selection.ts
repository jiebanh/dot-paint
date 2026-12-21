import type { CellDiff } from "./document";
import { TRANSPARENT_INDEX } from "./theme";

/**
 * A rectangular region of cells, in document coordinates (issue #59). Used
 * for the selection tool: a display/editing aid that lives outside the
 * document - it is never serialized and never goes through history.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The rectangle spanning two corner cells (inclusive), in either drag direction. */
export function rectFromCorners(ax: number, ay: number, bx: number, by: number): Rect {
  const x = Math.min(ax, bx);
  const y = Math.min(ay, by);
  return { x, y, width: Math.abs(bx - ax) + 1, height: Math.abs(by - ay) + 1 };
}

export function rectContains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

export function rectsEqual(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Keeps only the diffs whose cell lies inside `rect` - how painting is confined to a selection. */
export function clipDiffsToRect(diffs: CellDiff[], width: number, rect: Rect): CellDiff[] {
  return diffs.filter((diff) => rectContains(rect, diff.index % width, Math.floor(diff.index / width)));
}

/**
 * Diffs that set every cell inside `rect` to transparent, skipping cells that
 * already are - meant to be passed straight to Document.applyEdit(), so
 * clearing a selection is one undo step. `rect` is clipped to the image.
 */
export function eraseRect(pixels: Uint8Array, width: number, height: number, rect: Rect): CellDiff[] {
  const diffs: CellDiff[] = [];
  const x0 = Math.max(rect.x, 0);
  const y0 = Math.max(rect.y, 0);
  const x1 = Math.min(rect.x + rect.width, width);
  const y1 = Math.min(rect.y + rect.height, height);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const index = y * width + x;
      const prevValue = pixels[index];
      if (prevValue !== TRANSPARENT_INDEX) diffs.push({ index, prevValue, newValue: TRANSPARENT_INDEX });
    }
  }
  return diffs;
}

/** The part of `rect` that lies inside a width x height image, or null when none of it does. */
export function clipRect(rect: Rect, width: number, height: number): Rect | null {
  const x0 = Math.max(rect.x, 0);
  const y0 = Math.max(rect.y, 0);
  const x1 = Math.min(rect.x + rect.width, width);
  const y1 = Math.min(rect.y + rect.height, height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function translateRect(rect: Rect, dx: number, dy: number): Rect {
  return { ...rect, x: rect.x + dx, y: rect.y + dy };
}

/** Copies the cells under `rect` (which must lie inside the image) into a rect.width x rect.height buffer. */
export function copyRect(pixels: Uint8Array, width: number, rect: Rect): Uint8Array {
  const out = new Uint8Array(rect.width * rect.height);
  for (let y = 0; y < rect.height; y++) {
    const start = (rect.y + y) * width + rect.x;
    out.set(pixels.subarray(start, start + rect.width), y * rect.width);
  }
  return out;
}

/**
 * The diffs for moving a selection's contents (issue #60): `content` (as
 * lifted from `source` by copyRect) is taken out of `source`, leaving it
 * transparent, and put back down `dx`/`dy` cells away. Transparent cells of
 * the content are see-through - they keep whatever is under them at the
 * destination instead of punching a hole. Whatever lands outside the image is
 * dropped. One diff list, so the whole move is one undo step; also what the
 * canvas previews while the move is still floating.
 */
export function moveDiffs(
  pixels: Uint8Array,
  width: number,
  height: number,
  source: Rect,
  content: Uint8Array,
  dx: number,
  dy: number,
): CellDiff[] {
  const result = Uint8Array.from(pixels);
  for (const diff of eraseRect(pixels, width, height, source)) result[diff.index] = diff.newValue;
  for (let cy = 0; cy < source.height; cy++) {
    const y = source.y + cy + dy;
    if (y < 0 || y >= height) continue;
    for (let cx = 0; cx < source.width; cx++) {
      const x = source.x + cx + dx;
      if (x < 0 || x >= width) continue;
      const value = content[cy * source.width + cx];
      if (value !== TRANSPARENT_INDEX) result[y * width + x] = value;
    }
  }
  // Only the cells the move can touch: the source and destination rectangles.
  const diffs: CellDiff[] = [];
  const seen = new Set<number>();
  for (const rect of [source, translateRect(source, dx, dy)]) {
    const clipped = clipRect(rect, width, height);
    if (!clipped) continue;
    for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
      for (let x = clipped.x; x < clipped.x + clipped.width; x++) {
        const index = y * width + x;
        if (seen.has(index)) continue;
        seen.add(index);
        if (result[index] !== pixels[index]) diffs.push({ index, prevValue: pixels[index], newValue: result[index] });
      }
    }
  }
  return diffs;
}
