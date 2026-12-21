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
