import { describe, expect, it } from "vitest";
import { buildGifBytes } from "./gif";

/**
 * A from-scratch, independent GIF LZW decoder used only by these tests - it
 * exists to catch encoder bit-packing/code-width bugs that a purely
 * structural assertion (byte offsets, header fields) would miss. Not
 * exported: nothing in the app needs to decode a GIF.
 */
function lzwDecode(data: Uint8Array, minCodeSize: number): number[] {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;

  let bitPos = 0;
  function readCode(codeSize: number): number {
    let code = 0;
    for (let i = 0; i < codeSize; i++) {
      const byteIndex = bitPos >> 3;
      const bitIndex = bitPos & 7;
      const bit = (data[byteIndex] >> bitIndex) & 1;
      code |= bit << i;
      bitPos++;
    }
    return code;
  }

  let dict: number[][] = [];
  function resetDict(): void {
    dict = [];
    for (let i = 0; i < clearCode; i++) dict.push([i]);
    dict.push([]); // clearCode slot (unused as a sequence)
    dict.push([]); // endCode slot (unused as a sequence)
  }
  resetDict();

  const output: number[] = [];
  let codeSize = minCodeSize + 1;
  let prevEntry: number[] | null = null;

  while (bitPos < data.length * 8) {
    const code = readCode(codeSize);
    if (code === clearCode) {
      resetDict();
      codeSize = minCodeSize + 1;
      prevEntry = null;
      continue;
    }
    if (code === endCode) break;

    let entry: number[];
    if (code < dict.length && dict[code].length > 0) {
      entry = dict[code];
    } else if (code === dict.length && prevEntry) {
      entry = [...prevEntry, prevEntry[0]];
    } else {
      throw new Error(`invalid LZW code ${code} at dict size ${dict.length}`);
    }

    output.push(...entry);

    if (prevEntry && dict.length < 4096) {
      dict.push([...prevEntry, entry[0]]);
      // Same rule as giflib and browser decoders: widen once the table size reaches
      // 1 << codeSize. Keep this matching real decoders, never the encoder under test -
      // a threshold tuned to the encoder would hide exactly the bug this decoder exists to catch.
      if (dict.length >= 1 << codeSize && codeSize < 12) codeSize++;
    }
    prevEntry = entry;
  }

  return output;
}

interface ParsedGif {
  width: number;
  height: number;
  globalColorTable: [number, number, number][];
  frames: { pixels: number[]; delayCentiseconds: number }[];
}

/** Minimal structural GIF89a parser for these tests - not a general-purpose decoder. */
function parseGif(bytes: Uint8Array): ParsedGif {
  expect(String.fromCharCode(...bytes.slice(0, 6))).toBe("GIF89a");
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  const packed = bytes[10];
  expect(packed & 0x80).toBe(0x80); // global color table flag
  const gctSize = 1 << ((packed & 0x07) + 1);

  let offset = 13;
  const globalColorTable: [number, number, number][] = [];
  for (let i = 0; i < gctSize; i++) {
    globalColorTable.push([bytes[offset], bytes[offset + 1], bytes[offset + 2]]);
    offset += 3;
  }

  const frames: ParsedGif["frames"] = [];
  while (bytes[offset] !== 0x3b) {
    if (bytes[offset] === 0x21 && bytes[offset + 1] === 0xff) {
      // application extension (NETSCAPE2.0) - skip over it
      offset += 2;
      while (bytes[offset] !== 0) offset += 1 + bytes[offset];
      offset++;
      continue;
    }

    expect(bytes[offset]).toBe(0x21); // Graphic Control Extension
    expect(bytes[offset + 1]).toBe(0xf9);
    const delayCentiseconds = bytes[offset + 4] | (bytes[offset + 5] << 8);
    offset += 3 + bytes[offset + 2] + 1;

    expect(bytes[offset]).toBe(0x2c); // Image Descriptor
    offset += 10;

    const minCodeSize = bytes[offset];
    offset++;
    const dataBytes: number[] = [];
    while (bytes[offset] !== 0) {
      const len = bytes[offset];
      dataBytes.push(...bytes.slice(offset + 1, offset + 1 + len));
      offset += 1 + len;
    }
    offset++; // block terminator

    const pixels = lzwDecode(Uint8Array.from(dataBytes), minCodeSize);
    frames.push({ pixels, delayCentiseconds });
  }

  return { width, height, globalColorTable, frames };
}

describe("buildGifBytes", () => {
  it("rejects an empty frame list", () => {
    expect(() => buildGifBytes(1, 1, ["#000000"], [])).toThrow(RangeError);
  });

  it("round-trips a single flat-color frame", () => {
    const pixels = new Uint8Array(16).fill(1);
    const bytes = buildGifBytes(4, 4, ["#000000", "#ff0000"], [{ pixels, delayMs: 100 }]);

    const gif = parseGif(bytes);
    expect(gif.width).toBe(4);
    expect(gif.height).toBe(4);
    expect(gif.frames).toHaveLength(1);
    expect(gif.frames[0].pixels).toEqual([...pixels]);
    expect(gif.globalColorTable[1]).toEqual([255, 0, 0]);
  });

  it("round-trips varied, repetitive pixel data (exercises dictionary growth and resets)", () => {
    const width = 32;
    const height = 32;
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 7 + Math.floor(i / 5)) % 5;

    const colors = ["#000000", "#ff0000", "#00ff00", "#0000ff", "#ffff00"];
    const bytes = buildGifBytes(width, height, colors, [{ pixels, delayMs: 100 }]);

    const gif = parseGif(bytes);
    expect(gif.frames[0].pixels).toEqual([...pixels]);
  });

  it("round-trips a 17-color, 160x90 frame whose codes reach 12 bits and force dictionary resets", () => {
    // A default-sized theme (17 slots -> 32-entry table, minCodeSize 5) on a canvas big and
    // noisy enough to walk the code width from 6 to 12 bits and fill the 4096-entry table.
    const width = 160;
    const height = 90;
    const colors = Array.from({ length: 17 }, (_, i) => `#${(i * 15).toString(16).padStart(2, "0").repeat(3)}`);
    const pixels = new Uint8Array(width * height);
    let seed = 12345;
    for (let i = 0; i < pixels.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      pixels[i] = seed % 17;
    }

    const gif = parseGif(buildGifBytes(width, height, colors, [{ pixels, delayMs: 100 }]));
    expect(gif.frames[0].pixels).toEqual([...pixels]);
  });

  it("round-trips multiple frames with distinct delays and adds the NETSCAPE loop extension", () => {
    const framePixels = [new Uint8Array(4).fill(1), new Uint8Array(4).fill(2), new Uint8Array(4).fill(1)];
    const bytes = buildGifBytes(2, 2, ["#000000", "#ff0000", "#00ff00"], [
      { pixels: framePixels[0], delayMs: 100 },
      { pixels: framePixels[1], delayMs: 250 },
      { pixels: framePixels[2], delayMs: 100 },
    ]);

    const gif = parseGif(bytes);
    expect(gif.frames).toHaveLength(3);
    expect(gif.frames.map((f) => f.delayCentiseconds)).toEqual([10, 25, 10]);
    gif.frames.forEach((f, i) => expect(f.pixels).toEqual([...framePixels[i]]));
  });

  it("rounds a color table up to the next power of two and leaves unused slots zeroed", () => {
    const pixels = new Uint8Array(4).fill(0);
    const colors = ["#111111", "#222222", "#333333"]; // 3 colors -> table size 4
    const bytes = buildGifBytes(2, 2, colors, [{ pixels, delayMs: 100 }]);

    const gif = parseGif(bytes);
    expect(gif.globalColorTable).toHaveLength(4);
    expect(gif.globalColorTable[3]).toEqual([0, 0, 0]);
  });

  it("rejects a color table with more than 256 colors", () => {
    const colors = Array.from({ length: 257 }, () => "#000000");
    expect(() => buildGifBytes(1, 1, colors, [{ pixels: new Uint8Array(1), delayMs: 100 }])).toThrow(RangeError);
  });
});
