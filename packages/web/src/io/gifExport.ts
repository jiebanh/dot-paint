import type { DotDocument } from "@dot-paint/core";
import { buildGifBytes, upscaleIndices } from "@dot-paint/core";
import { downloadBlob, pickSaveHandle, supportsFileSystemAccess, writeToHandle } from "./fileIO";

const GIF_PICKER_TYPES: FilePickerAcceptType[] = [{ description: "GIF image", accept: { "image/gif": [".gif"] } }];

/**
 * Unlike PNG/APNG, no render()/RGBA step is needed: GIF is itself an
 * indexed-color format, and core.buildGifBytes takes palette-index pixels
 * (exactly what a DotDocument frame already stores) plus theme.colors
 * directly as its color table - no quantization. Also synchronous (GIF's
 * LZW compression is hand-rolled in core, not a platform API), unlike the
 * CompressionStream-based APNG export.
 */
export function renderToGifBlob(doc: DotDocument, scaleFactor = 1): Blob {
  const frames = doc.frames.map((frame) => ({
    pixels: upscaleIndices(frame, doc.width, doc.height, scaleFactor),
    delayMs: doc.frameIntervalMs,
  }));
  const bytes = buildGifBytes(doc.width * scaleFactor, doc.height * scaleFactor, doc.theme.colors, frames);
  return new Blob([bytes], { type: "image/gif" });
}

export async function exportGif(doc: DotDocument, suggestedName: string, scaleFactor = 1): Promise<void> {
  const name = suggestedName.endsWith(".gif") ? suggestedName : `${suggestedName}.gif`;
  const blob = renderToGifBlob(doc, scaleFactor);

  if (supportsFileSystemAccess()) {
    const handle = await pickSaveHandle(name, GIF_PICKER_TYPES);
    if (!handle) return; // user cancelled
    await writeToHandle(handle, blob);
    return;
  }

  downloadBlob(blob, name);
}
