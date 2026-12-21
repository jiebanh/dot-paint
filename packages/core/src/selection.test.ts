import { describe, expect, it } from "vitest";
import { createDocument, Document } from "./document";
import { floodFill } from "./fill";
import {
  clipDiffsToRect,
  clipRect,
  copyRect,
  eraseRect,
  moveDiffs,
  placeDiffs,
  rectContains,
  rectFromCorners,
  rectsEqual,
} from "./selection";
import { createTheme } from "./theme";

describe("rectFromCorners", () => {
  it("spans both corners inclusively, whichever direction the drag went", () => {
    expect(rectFromCorners(1, 2, 3, 5)).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(rectFromCorners(3, 5, 1, 2)).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(rectFromCorners(4, 4, 4, 4)).toEqual({ x: 4, y: 4, width: 1, height: 1 });
  });
});

describe("rectContains / rectsEqual", () => {
  it("treats the right/bottom edges as exclusive", () => {
    const rect = { x: 1, y: 1, width: 2, height: 2 };
    expect(rectContains(rect, 1, 1)).toBe(true);
    expect(rectContains(rect, 2, 2)).toBe(true);
    expect(rectContains(rect, 3, 2)).toBe(false);
    expect(rectContains(rect, 0, 1)).toBe(false);
  });

  it("compares by value, with null only equal to null", () => {
    expect(rectsEqual({ x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 1, height: 1 })).toBe(true);
    expect(rectsEqual({ x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 2, height: 1 })).toBe(false);
    expect(rectsEqual(null, null)).toBe(true);
    expect(rectsEqual(null, { x: 0, y: 0, width: 1, height: 1 })).toBe(false);
  });
});

describe("clipDiffsToRect", () => {
  it("drops diffs outside the rectangle", () => {
    // 4 wide; rect covers (1,1)-(2,2)
    const diffs = [0, 5, 6, 9, 10, 11].map((index) => ({ index, prevValue: 0, newValue: 1 }));
    const clipped = clipDiffsToRect(diffs, 4, { x: 1, y: 1, width: 2, height: 2 });
    expect(clipped.map((d) => d.index)).toEqual([5, 6, 9, 10]);
  });
});

describe("eraseRect", () => {
  it("makes every non-transparent cell in the rectangle transparent", () => {
    // 3x3:
    // 1 2 3
    // 4 0 5
    // 6 7 8
    const pixels = Uint8Array.from([1, 2, 3, 4, 0, 5, 6, 7, 8]);
    const diffs = eraseRect(pixels, 3, 3, { x: 1, y: 0, width: 2, height: 2 });
    expect(diffs).toEqual([
      { index: 1, prevValue: 2, newValue: 0 },
      { index: 2, prevValue: 3, newValue: 0 },
      { index: 5, prevValue: 5, newValue: 0 },
    ]); // index 4 was already transparent
  });

  it("clips a rectangle that sticks out of the image", () => {
    const pixels = new Uint8Array(4).fill(1);
    const diffs = eraseRect(pixels, 2, 2, { x: 1, y: 1, width: 5, height: 5 });
    expect(diffs.map((d) => d.index)).toEqual([3]);
  });
});

describe("floodFill with bounds", () => {
  it("does not spread outside the bounds", () => {
    const pixels = new Uint8Array(9); // 3x3, all 0
    const diffs = floodFill(pixels, 3, 3, 0, 0, 1, { x: 0, y: 0, width: 2, height: 2 });
    expect(diffs.map((d) => d.index).sort((a, b) => a - b)).toEqual([0, 1, 3, 4]);
  });

  it("fills nothing when started outside the bounds", () => {
    const pixels = new Uint8Array(9);
    expect(floodFill(pixels, 3, 3, 2, 2, 1, { x: 0, y: 0, width: 2, height: 2 })).toEqual([]);
  });
});

describe("clipRect / copyRect", () => {
  it("clips to the image, or returns null when nothing is left", () => {
    expect(clipRect({ x: -1, y: 2, width: 3, height: 5 }, 4, 4)).toEqual({ x: 0, y: 2, width: 2, height: 2 });
    expect(clipRect({ x: 4, y: 0, width: 2, height: 2 }, 4, 4)).toBeNull();
  });

  it("copies the cells under a rectangle row by row", () => {
    // 1 2 3
    // 4 5 6
    const pixels = Uint8Array.from([1, 2, 3, 4, 5, 6]);
    expect(Array.from(copyRect(pixels, 3, { x: 1, y: 0, width: 2, height: 2 }))).toEqual([2, 3, 5, 6]);
  });
});

describe("moveDiffs", () => {
  function apply(pixels: Uint8Array, diffs: { index: number; newValue: number }[]): number[] {
    const out = Uint8Array.from(pixels);
    for (const d of diffs) out[d.index] = d.newValue;
    return Array.from(out);
  }

  it("leaves the source transparent and puts the content down at the offset", () => {
    // 1 2 0 0
    // 3 4 0 0
    const pixels = Uint8Array.from([1, 2, 0, 0, 3, 4, 0, 0]);
    const source = { x: 0, y: 0, width: 2, height: 2 };
    const diffs = moveDiffs(pixels, 4, 2, source, copyRect(pixels, 4, source), 2, 0);
    expect(apply(pixels, diffs)).toEqual([0, 0, 1, 2, 0, 0, 3, 4]);
  });

  it("handles a destination overlapping its source", () => {
    const pixels = Uint8Array.from([1, 2, 0]);
    const source = { x: 0, y: 0, width: 2, height: 1 };
    const diffs = moveDiffs(pixels, 3, 1, source, copyRect(pixels, 3, source), 1, 0);
    expect(apply(pixels, diffs)).toEqual([0, 1, 2]);
  });

  it("lets transparent content cells show what is under them at the destination", () => {
    // content: 5 0   destination already holds 7 7
    const pixels = Uint8Array.from([5, 0, 7, 7]);
    const source = { x: 0, y: 0, width: 2, height: 1 };
    const diffs = moveDiffs(pixels, 4, 1, source, copyRect(pixels, 4, source), 2, 0);
    expect(apply(pixels, diffs)).toEqual([0, 0, 5, 7]);
  });

  it("drops whatever lands outside the image", () => {
    const pixels = Uint8Array.from([1, 2, 0]);
    const source = { x: 0, y: 0, width: 2, height: 1 };
    const diffs = moveDiffs(pixels, 3, 1, source, copyRect(pixels, 3, source), 2, 0);
    expect(apply(pixels, diffs)).toEqual([0, 0, 1]);
  });

  it("returns no diffs for a move that ends where it started", () => {
    const pixels = Uint8Array.from([1, 0, 2, 3]);
    const source = { x: 0, y: 0, width: 2, height: 2 };
    expect(moveDiffs(pixels, 2, 2, source, copyRect(pixels, 2, source), 0, 0)).toEqual([]);
  });
});

describe("placeDiffs (paste)", () => {
  it("puts content down without clearing anything, see-through and clipped to the image", () => {
    // 1 1 1
    const pixels = Uint8Array.from([1, 1, 1]);
    const content = Uint8Array.from([5, 0, 6]);
    const diffs = placeDiffs(pixels, 3, 1, content, { x: 1, y: 0, width: 3, height: 1 });
    // 5 lands on x=1, the transparent cell keeps x=2's 1, 6 falls off the edge
    expect(diffs).toEqual([{ index: 1, prevValue: 1, newValue: 5 }]);
  });
});

describe("Document.applyEdit with a frame index", () => {
  it("writes into that frame, and undo restores it there", () => {
    const doc = new Document(createDocument(2, 1, createTheme("t", "t"), 2));
    doc.applyEdit([{ index: 0, prevValue: 0, newValue: 3 }], 1);
    expect(Array.from(doc.getState().frames[0])).toEqual([0, 0]);
    expect(Array.from(doc.getState().frames[1])).toEqual([3, 0]);
    doc.setActiveFrame(0);
    doc.undo();
    expect(Array.from(doc.getState().frames[1])).toEqual([0, 0]);
  });
});
