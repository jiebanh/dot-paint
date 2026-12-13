import type { ColorHex } from "./theme";
import { TRANSPARENT_INDEX } from "./theme";

/**
 * Pure GIF89a byte assembly - no DOM/Node dependency, unlike apng.ts there's
 * nothing platform-specific to inject here: GIF's LZW compression has no
 * browser/Node builtin (unlike zlib for PNG), so it's hand-rolled below and
 * runs identically everywhere. Pixels are already palette indices (the same
 * ones DotDocument.frames store), so - unlike a typical PNG/JPEG-to-GIF
 * converter - no RGBA quantization step is needed: theme.colors becomes the
 * GIF global color table directly, index-for-index.
 */

const GIF_TRAILER = 0x3b;
const MAX_LZW_CODE_BITS = 12;

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Exact log2 of a power of two, via shifting rather than Math.log2 - avoids any float-precision doubt. */
function log2(powerOfTwo: number): number {
  let bits = 0;
  let v = powerOfTwo;
  while (v > 1) {
    v >>= 1;
    bits++;
  }
  return bits;
}

/** GIF color tables must be a power of two in size, 2..256. */
function colorTableSizeFor(colorCount: number): number {
  if (colorCount < 1 || colorCount > 256) {
    throw new RangeError(`a GIF color table must have 1-256 colors, got ${colorCount}`);
  }
  let size = 2;
  while (size < colorCount) size *= 2;
  return size;
}

function u16le(n: number): [number, number] {
  return [n & 0xff, (n >>> 8) & 0xff];
}

function asciiBytes(s: string): number[] {
  return [...s].map((c) => c.charCodeAt(0));
}

function concatBytes(parts: (number[] | Uint8Array)[]): Uint8Array<ArrayBuffer> {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

/** Splits a byte stream into GIF's length-prefixed sub-blocks (max 255 bytes each), zero-length-terminated. */
function toSubBlocks(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const blocks: (number[] | Uint8Array)[] = [];
  for (let offset = 0; offset < data.length; offset += 255) {
    const chunkLength = Math.min(255, data.length - offset);
    blocks.push([chunkLength], data.subarray(offset, offset + chunkLength));
  }
  blocks.push([0]);
  return concatBytes(blocks);
}

/**
 * GIF-flavor LZW over a palette-index stream. Codes are packed starting from
 * the least-significant bit of the current byte - the opposite of PNG/Huffman
 * conventions, and the usual source of GIF-encoder bit-order bugs. Code width
 * grows from minCodeSize+1 up to 12 bits as the dictionary fills, resetting
 * (via an explicit Clear code) if it ever reaches the 4096-entry ceiling.
 */
function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array<ArrayBuffer> {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const maxDictSize = 1 << MAX_LZW_CODE_BITS;

  const bytes: number[] = [];
  let bitAccumulator = 0;
  let bitCount = 0;

  function writeCode(code: number, codeSize: number): void {
    bitAccumulator |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitAccumulator & 0xff);
      bitAccumulator >>>= 8;
      bitCount -= 8;
    }
  }

  let dict: Map<string, number> = new Map();
  function resetDict(): void {
    dict = new Map();
    for (let i = 0; i < clearCode; i++) dict.set(String(i), i);
  }

  resetDict();
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  writeCode(clearCode, codeSize);

  if (indices.length > 0) {
    let currentSeq = String(indices[0]);
    for (let i = 1; i < indices.length; i++) {
      const byte = indices[i];
      const candidateSeq = `${currentSeq},${byte}`;
      if (dict.has(candidateSeq)) {
        currentSeq = candidateSeq;
        continue;
      }

      writeCode(dict.get(currentSeq)!, codeSize);

      if (nextCode < maxDictSize) {
        dict.set(candidateSeq, nextCode);
        nextCode++;
        // Widen only once the code just assigned no longer fits (assigned === 1 << codeSize,
        // i.e. nextCode > 1 << codeSize). Decoders add each entry one code behind the encoder
        // and widen when their table size reaches 1 << codeSize; widening here one code earlier
        // (nextCode >= ...) desyncs every standard decoder as soon as codes pass 2^(minCodeSize+1).
        if (nextCode > 1 << codeSize && codeSize < MAX_LZW_CODE_BITS) codeSize++;
      } else {
        writeCode(clearCode, codeSize);
        resetDict();
        codeSize = minCodeSize + 1;
        nextCode = endCode + 1;
      }
      currentSeq = String(byte);
    }
    writeCode(dict.get(currentSeq)!, codeSize);
  }

  writeCode(endCode, codeSize);
  if (bitCount > 0) bytes.push(bitAccumulator & 0xff);
  return Uint8Array.from(bytes);
}

export interface GifFrameInput {
  /** Palette-index pixels (same values a DotDocument frame holds) - length must be width*height. */
  pixels: Uint8Array;
  delayMs: number;
}

/** Assembles a full GIF89a byte stream; with more than one frame it loops forever (NETSCAPE2.0 extension). */
export function buildGifBytes(
  width: number,
  height: number,
  colors: ColorHex[],
  frames: GifFrameInput[],
): Uint8Array<ArrayBuffer> {
  if (frames.length === 0) {
    throw new RangeError("buildGifBytes needs at least one frame");
  }

  const tableSize = colorTableSizeFor(colors.length);
  const minCodeSize = Math.max(2, log2(tableSize));
  const sizeField = log2(tableSize) - 1;

  const globalColorTable = new Uint8Array(tableSize * 3);
  colors.forEach((hex, i) => {
    const [r, g, b] = hexToRgb(hex);
    globalColorTable.set([r, g, b], i * 3);
  });
  // Slots beyond colors.length stay zeroed (black) - never referenced by any pixel index.

  const parts: (number[] | Uint8Array)[] = [
    asciiBytes("GIF89a"),
    [...u16le(width), ...u16le(height), 0x80 | (sizeField << 4) | sizeField, 0x00, 0x00],
    globalColorTable,
  ];

  if (frames.length > 1) {
    parts.push([0x21, 0xff, 0x0b, ...asciiBytes("NETSCAPE2.0"), 0x03, 0x01, ...u16le(0), 0x00]);
  }

  for (const frame of frames) {
    const delayCentiseconds = Math.min(0xffff, Math.round(frame.delayMs / 10));
    parts.push([
      0x21,
      0xf9,
      0x04,
      (1 << 2) | 0x01, // disposal method 1 ("do not dispose" - every frame is fully specified anyway), transparent color flag set
      ...u16le(delayCentiseconds),
      TRANSPARENT_INDEX,
      0x00,
    ]);
    parts.push([0x2c, ...u16le(0), ...u16le(0), ...u16le(width), ...u16le(height), 0x00]);

    parts.push([minCodeSize]);
    parts.push(toSubBlocks(lzwEncode(frame.pixels, minCodeSize)));
  }

  parts.push([GIF_TRAILER]);
  return concatBytes(parts);
}
