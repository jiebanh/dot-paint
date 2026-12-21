import { describe, expect, it } from "vitest";
import { ellipseDiffs, getBrushMask, lineDiffs, snapLine, snapSquare, Stroke } from "./brush";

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


/** The changed cells drawn as rows of "#" and ".", for checking a shape by eye. */
function picture(diffs: { index: number }[], width: number, height: number): string[] {
  const grid = Array.from({ length: height }, () => Array<string>(width).fill("."));
  for (const { index } of diffs) grid[Math.floor(index / width)][index % width] = "#";
  return grid.map((row) => row.join(""));
}

describe("ellipseDiffs", () => {
  const draw = (w: number, h: number, filled: boolean, size = 1) =>
    picture(ellipseDiffs(new Uint8Array(w * h), w, h, 0, 0, w - 1, h - 1, "square", size, 1, filled), w, h);

  it("draws a closed one-cell outline touching all four sides", () => {
    expect(draw(5, 5, false)).toEqual([".###.", "#...#", "#...#", "#...#", ".###."]);
    expect(draw(7, 4, false)).toEqual([".#####.", "#.....#", "#.....#", ".#####."]);
    expect(draw(11, 11, false)).toEqual([
      "...#####...",
      "..#.....#..",
      ".#.......#.",
      "#.........#",
      "#.........#",
      "#.........#",
      "#.........#",
      "#.........#",
      ".#.......#.",
      "..#.....#..",
      "...#####...",
    ]);
  });

  it("fills the inside when filled", () => {
    expect(draw(5, 5, true)).toEqual([".###.", "#####", "#####", "#####", ".###."]);
  });

  it("handles the smallest sizes", () => {
    expect(draw(1, 1, false)).toEqual(["#"]);
    expect(draw(2, 2, false)).toEqual(["##", "##"]);
    expect(draw(4, 1, false)).toEqual(["####"]);
    expect(draw(1, 3, false)).toEqual(["#", "#", "#"]);
  });

  it("is symmetric", () => {
    for (const [w, h] of [
      [8, 5],
      [9, 6],
      [12, 12],
      [13, 7],
    ]) {
      const rows = draw(w, h, false);
      expect(rows).toEqual([...rows].reverse());
      expect(rows.map((r) => [...r].reverse().join(""))).toEqual(rows);
    }
  });

  it("is the same ellipse whichever corners are given", () => {
    const pixels = new Uint8Array(100);
    const a = cells(ellipseDiffs(pixels, 10, 10, 1, 2, 8, 6, "square", 1, 1, false), 10);
    expect(cells(ellipseDiffs(pixels, 10, 10, 8, 6, 1, 2, "square", 1, 1, false), 10)).toEqual(a);
    expect(cells(ellipseDiffs(pixels, 10, 10, 1, 6, 8, 2, "square", 1, 1, false), 10)).toEqual(a);
  });

  it("stamps a larger brush along the outline", () => {
    expect(draw(7, 7, false, 3)).toEqual(["#######", "#######", "###.###", "##...##", "###.###", "#######", "#######"]);
  });

  it("clips cells outside the canvas", () => {
    const diffs = ellipseDiffs(new Uint8Array(9), 3, 3, -2, -2, 4, 4, "square", 1, 1, false);
    expect(diffs.every((d) => d.index >= 0 && d.index < 9)).toBe(true);
  });

  it("skips cells that already have the color", () => {
    expect(ellipseDiffs(new Uint8Array(25).fill(1), 5, 5, 0, 0, 4, 4, "square", 1, 1, true)).toEqual([]);
  });
});

describe("snapSquare", () => {
  it("makes both sides as long as the longer one, keeping the direction", () => {
    expect(snapSquare(0, 0, 5, 2)).toEqual({ x: 5, y: 5 });
    expect(snapSquare(0, 0, -2, 7)).toEqual({ x: -7, y: 7 });
    expect(snapSquare(4, 4, 1, 0)).toEqual({ x: 0, y: 0 });
  });

  it("grows a zero-length side the same way as the other", () => {
    expect(snapSquare(3, 3, 6, 3)).toEqual({ x: 6, y: 6 });
    expect(snapSquare(3, 3, 3, 0)).toEqual({ x: 0, y: 0 });
  });
});

