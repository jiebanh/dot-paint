import { describe, expect, it } from "vitest";
import { floodFill } from "./fill";
import { clipDiffsToRect, eraseRect, rectContains, rectFromCorners, rectsEqual } from "./selection";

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
