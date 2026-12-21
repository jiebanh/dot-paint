import { describe, expect, it } from "vitest";
import { getBrushMask, lineDiffs, snapLine, Stroke } from "./brush";

describe("getBrushMask", () => {
  it("a size-1 square/circle is a single cell", () => {
    expect(getBrushMask("square", 1)).toEqual([{ dx: 0, dy: 0 }]);
    expect(getBrushMask("circle", 1)).toEqual([{ dx: 0, dy: 0 }]);
  });

  it("a square brush is denser than a circle brush of the same size", () => {
    const square = getBrushMask("square", 5);
    const circle = getBrushMask("circle", 5);
    expect(square.length).toBeGreaterThan(circle.length);
  });

  it("caches masks by (shape, size)", () => {
    expect(getBrushMask("circle", 3)).toBe(getBrushMask("circle", 3));
  });
});

describe("Stroke", () => {
  it("batches a whole drag into one diff per touched cell, keyed off the original value", () => {
    const pixels = new Uint8Array(9); // 3x3, all 0
    const stroke = new Stroke(pixels, 3, 3, "square", 1, 5);

    stroke.addPoint(0, 0);
    stroke.addPoint(1, 0); // revisits column edges but each cell's prevValue must stay 0
    const diffs = stroke.finish();

    expect(diffs.every((d) => d.prevValue === 0 && d.newValue === 5)).toBe(true);
    const indices = diffs.map((d) => d.index).sort((a, b) => a - b);
    expect(new Set(indices).size).toBe(indices.length); // no duplicate cells
  });

  it("produces no diff when painting the same color that's already there", () => {
    const pixels = new Uint8Array(9).fill(5);
    const stroke = new Stroke(pixels, 3, 3, "square", 1, 5);
    stroke.addPoint(1, 1);
    expect(stroke.finish()).toEqual([]);
  });
});

/** The changed cells as sorted "x,y" strings, for readable assertions. */
function cells(diffs: { index: number }[], width: number): string[] {
  return diffs.map((d) => `${d.index % width},${Math.floor(d.index / width)}`).sort();
}

describe("lineDiffs", () => {
  it("draws every cell between the two endpoints, inclusive", () => {
    const diffs = lineDiffs(new Uint8Array(25), 5, 5, 0, 0, 4, 4, "square", 1, 3);
    expect(cells(diffs, 5)).toEqual(["0,0", "1,1", "2,2", "3,3", "4,4"]);
    expect(diffs.every((d) => d.prevValue === 0 && d.newValue === 3)).toBe(true);
  });

  it("is the same line whichever end it starts from", () => {
    const pixels = new Uint8Array(25);
    expect(cells(lineDiffs(pixels, 5, 5, 0, 1, 4, 3, "square", 1, 3), 5)).toEqual(
      cells(lineDiffs(pixels, 5, 5, 4, 3, 0, 1, "square", 1, 3), 5),
    );
  });

  it("a zero-length line is a single stamp of the brush", () => {
    const diffs = lineDiffs(new Uint8Array(25), 5, 5, 2, 2, 2, 2, "square", 3, 1);
    expect(diffs).toHaveLength(9);
  });

  it("applies the brush size along the line", () => {
    const diffs = lineDiffs(new Uint8Array(25), 5, 5, 0, 2, 4, 2, "square", 3, 1);
    expect(diffs).toHaveLength(15); // rows 1..3, every column
  });

  it("clips cells outside the canvas", () => {
    const diffs = lineDiffs(new Uint8Array(9), 3, 3, -2, 1, 5, 1, "square", 1, 1);
    expect(cells(diffs, 3)).toEqual(["0,1", "1,1", "2,1"]);
  });

  it("skips cells that already have the color", () => {
    const pixels = new Uint8Array(3).fill(1);
    pixels[1] = 0;
    expect(cells(lineDiffs(pixels, 3, 1, 0, 0, 2, 0, "square", 1, 1), 3)).toEqual(["1,0"]);
  });
});

describe("snapLine", () => {
  it("snaps a nearly horizontal or vertical line to the axis", () => {
    expect(snapLine(0, 0, 10, 2)).toEqual({ x: 10, y: 0 });
    expect(snapLine(0, 0, -10, -2)).toEqual({ x: -10, y: 0 });
    expect(snapLine(0, 0, 2, 10)).toEqual({ x: 0, y: 10 });
    expect(snapLine(5, 5, 4, -5)).toEqual({ x: 5, y: -5 });
  });

  it("snaps a line near 45° to the diagonal, keeping the longer distance", () => {
    expect(snapLine(0, 0, 10, 8)).toEqual({ x: 10, y: 10 });
    expect(snapLine(0, 0, -6, 9)).toEqual({ x: -9, y: 9 });
    expect(snapLine(3, 3, 0, 0)).toEqual({ x: 0, y: 0 });
  });

  it("leaves a zero-length line where it is", () => {
    expect(snapLine(2, 2, 2, 2)).toEqual({ x: 2, y: 2 });
  });
});

