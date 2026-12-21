# architecture

Design for the tool described in [direction.md](./direction.md). This document covers the
data model, package layout, and the web/VSCode integration strategy. It intentionally
scopes out anything not needed for the "core feature" list; "future development" items are
noted only where they constrain a decision made now.

For "where is constant X defined", see [constants.md](./constants.md) rather than grepping -
several are intentionally kept local to the logic that uses them rather than centralized.

## stack decisions

- Language: TypeScript everywhere.
- UI: React, shared between the web app and the VSCode webview.
- Repo: pnpm workspaces monorepo, three packages (`core`, `web`, `vscode-extension`).
- Web build: Vite. VSCode extension build: esbuild (standard for VSCode extensions).
- Core build: `tsup`, emitting ESM + type declarations, consumed by both `web` (Vite) and
  `vscode-extension` (Node/esbuild).
- Testing: Vitest for `core` (pure logic — brushes, rendering, serialization).

```
dot-paint/
  pnpm-workspace.yaml
  packages/
    core/               @dot-paint/core — framework-agnostic engine
    web/                @dot-paint/web — React SPA
    vscode-extension/   @dot-paint/vscode-extension — custom editor
  docs/
```

## data model (`packages/core`)

Pixels store a **palette index**, not a color. This is the key structural choice: it's what
makes "edit a color -> matching dots repaint" and "apply a theme -> all dots repaint" both
fall out of the same mechanism (re-resolve index -> color) instead of needing two.

```ts
type PixelIndex = number;        // 0 = transparent, always
type ColorHex = string;          // "#rrggbb"

const PALETTE_SIZE = 17;         // index 0 (transparent) + 16 user colors, at creation time

interface Theme {
  id: string;
  name: string;
  colors: ColorHex[];            // length PALETTE_SIZE; colors[i] is the color for pixel
                                  // index i. colors[0] is never rendered (index 0 is
                                  // always transparent) — kept only so pixel index maps
                                  // directly to array index with no off-by-one.
}

interface DotDocument {
  width: number;                 // <= 512
  height: number;                // <= 512
  frames: Uint8Array[];          // one or more frames; each length = width * height, values index into theme.colors
  activeFrameIndex: number;      // which frame is shown/edited; not persisted (files always reopen on frame 0)
  frameIntervalMs: number;       // playback speed, one global rate shared by all frames
  theme: Theme;                  // a self-contained copy — see "themes vs. the theme library" below
}
```

- Index `0` is reserved and always renders as transparent — it is not stored per-theme, so
  it can't drift when the theme changes. `colors[0]`'s content is irrelevant (the renderer
  short-circuits on index 0 before ever reading it); it exists only so every other lookup is
  a direct `colors[pixelIndex]` with no `-1` offset to get wrong.
- 16 is the palette size a new theme starts with (`colors[1..16]`, plus a fixed transparent
  swatch for index 0) — not a hard ceiling. `Document.addThemeColor()` appends further slots
  on request, up to `MAX_PALETTE_SIZE` (64, in `document.ts`); the palette editor UI's own
  "+" button is the usual way to reach that.
- "The color palette" the user paints with **is** `document.theme.colors`. Editing a swatch
  mutates that array in place; every pixel holding that index re-resolves to the new color
  on next render. No separate palette-vs-theme sync needed.
- `Uint8Array` caps the palette at 256 colors (indices 0–255) - well above `MAX_PALETTE_SIZE`
  (64), so the pixel type doesn't need revisiting even if that ceiling is raised later. Pixel
  buffer stays small at 512×512 (256 KB max) either way.

### animation (issue #35)

A document is always an animation, even when it only has one frame — there is no separate
"static image" type. `Document.applyEdit()` writes into `frames[activeFrameIndex]`; every
other operation (undo/redo, render, flood fill, brush strokes) is frame-agnostic and just
takes whichever `Uint8Array` it's handed, so none of that code needed to change.

- `Document` exposes `setActiveFrame`, `addFrame(copyCurrent?)`, `removeFrame()`,
  `moveFrame("left" | "right")`, and `setFrameInterval(ms)` — all undoable except
  `setActiveFrame` (navigation, not an edit). Frame count is capped at `MAX_FRAMES` (256),
  mirroring `MAX_PALETTE_SIZE`'s role for the palette.
- `render(doc, frameIndex?)` takes an explicit frame index (defaulting to
  `doc.activeFrameIndex`) rather than always rendering "the" frame — this is what lets
  `packages/web/src/components/FrameStrip.tsx` draw a thumbnail per frame without disturbing
  which one is actively being edited, and is the seam future per-frame export would use.
- File format bumped to **v3**: `pixels: string` became `frames: string[]`, plus
  `frameIntervalMs`. `activeFrameIndex` is not persisted. `deserialize()` migrates v1 and v2
  files by wrapping their single pixel buffer into a one-element `frames` array.
- New document creation lets the user pick **single image** vs. **animation**; animation asks
  for an initial frame count, passed through to `createDocument(width, height, theme,
  frameCount)`.
- A multi-frame document saves as **`.dpaint-anim`** instead of `.dpaint` (same v3 JSON
  schema either way — `deserialize()` doesn't care which extension it came from; the two
  names exist purely so "is this an animation" is visible without opening the file).
  `packages/web/src/io/fileIO.ts`'s `projectFileExtension`/`normalizeProjectFileName` decide
  the extension from `frames.length`; the VSCode custom editor's `filenamePattern` selector
  matches both extensions with the same provider/viewType.
- **APNG export** (`packages/core/src/apng.ts`): `buildApngBytes()` assembles the PNG/APNG
  chunk structure (signature, IHDR, acTL, one fcTL+IDAT/fdAT pair per frame, IEND) from
  already-deflated frame data — pure and dependency-free, so it runs the same in both
  runtimes. What's platform-specific is only the deflate step (PNG's IDAT/fdAT payload is a
  zlib/RFC 1950 stream): `packages/web/src/io/apngExport.ts` uses the browser's
  `CompressionStream("deflate")`, `packages/vscode-extension/src/exportApngCommand.ts` uses
  `node:zlib`'s `deflateSync`. With exactly one frame, `buildApngBytes()` skips acTL/fcTL
  and emits a perfectly ordinary (non-animated) PNG. A single frame is filtered with PNG
  filter type 0 ("None") per scanline — simpler than Sub/Paeth, and pixel art's flat color
  runs still deflate well without it. Verified against Pillow (which decodes APNG) as an
  ad hoc check outside the test suite - core's own tests only assert chunk/CRC structure,
  since parsing/inflating isn't something core needs to do itself.
- **GIF export** (`packages/core/src/gif.ts`): `buildGifBytes()` takes palette-index pixels
  (exactly what a `DotDocument` frame already stores) and `theme.colors` directly as the GIF
  global color table — unlike a typical image-to-GIF converter, no RGBA render step or color
  quantization is needed, since this app's pixels are already indexed. GIF's LZW compression
  has no browser/Node builtin (unlike zlib for PNG), so it's hand-rolled in `lzwEncode()` and
  needed no platform-specific split: `packages/web/src/io/gifExport.ts` and
  `packages/vscode-extension/src/exportGifCommand.ts` both call `buildGifBytes()` directly and
  synchronously. Index 0 (always transparent) is marked as the GIF transparent color index in
  each frame's Graphic Control Extension. Verified with an independent hand-written LZW
  decoder in `gif.test.ts` (the GIF-specific risk is bit-packing/code-width bugs, which a
  purely structural chunk-offset test wouldn't catch) and cross-checked once against macOS's
  `sips` outside the test suite.

### themes vs. the theme library

A document holds exactly **one** `Theme`, embedded and self-contained — a `.dpaint` file
renders correctly on its own, with nothing external to resolve. Reusable named presets
("themes" in the everyday sense — "Night", "Pastel", ...) live in a separate **theme
library**, outside any document (`packages/web/src/io/themeLibrary.ts`, `localStorage`-backed
today). `Document.applyTheme(theme)` copies a library entry's colors into the document,
replacing its current theme wholesale; `pixels` is untouched, so every dot re-resolves to
the new theme's colors. Like a pixel edit or a palette color change, this goes through
`history` and is undoable.

This split (document owns one concrete theme; the library owns reusable presets) is what
lets themes be shared *across* documents without documents needing to reference each other
or a shared file.

### document mutation & undo

`Document` is a plain class (no framework dependency) exposing:

- `subscribe(listener)` / notify-on-change, so `web`'s React layer can bind via
  `useSyncExternalStore` without pulling in a state library (Redux/Zustand aren't needed —
  keeping `core` UI-framework-agnostic matters because `vscode-extension`'s webview reuses
  the same `web` bundle).
- `applyEdit(cellDiffs: {index, prevValue, newValue}[])` — the only mutation path. Every
  brush stroke, palette edit, or resize produces a diff list, not a full-buffer snapshot.
- `HistoryManager` holds a stack of these diff lists for undo/redo. At 512×512 a full
  snapshot is only 256 KB, but diffs are still preferable: most edits touch a handful of
  cells, and diffs are what a future collaborative/animation-frame model would need anyway.
- A full drag stroke (mousedown -> mouseup) batches into one diff list / one undo step, not
  one per stamped cell.

### brushes

`BrushEngine` precomputes a cell-offset mask per `(shape, size)` pair (`circle` | `square`,
integer radius) — cheap to cache since size is bounded and changes infrequently. Painting a
stroke:

1. Bresenham-interpolate the pointer path between the last and current position (so fast
   drags don't leave gaps).
2. Stamp the cached mask at each interpolated point, deduping into a single `Map<index,
   newValue>` for the stroke.
3. Flush as one `applyEdit` on pointer-up.

### selection (issues #59-#61)

The selection is a `Rect` (`{x, y, width, height}` in cells, `packages/core/src/selection.ts`)
held as React state (`packages/web/src/hooks/useSelection.ts`), like zoom - **not** part of
`DotDocument`. It is never
serialized and never pushed to history, so selecting/deselecting is not an undo step; only
what is done *to* the selection is.

- The select tool drags out a rectangle; a click that never leaves its starting cell
  deselects (so "click away" works without a separate hit test). Escape deselects,
  Ctrl/Cmd+A selects the whole image (`packages/web/src/hooks/useSelectionShortcuts.ts`).
- Delete/Backspace erases the selected cells of the active frame to transparent with
  `eraseRect()` - one `applyEdit`, so one undo step.
- While a selection exists, painting is confined to it whichever tool is active: brush and
  line diffs go through `clipDiffsToRect()` (preview and commit alike), and `floodFill()`
  takes the rectangle as `bounds`, treating its edge as a wall rather than clipping a fill
  that already spread outside.
- Switching frames keeps the selection (the same rectangle applies to whichever frame is
  active); replacing the document (new/open/VSCode init) drops it.
- Shown as a display-only "marching ants" SVG overlay in `Canvas.tsx`, drawn in CSS pixels so
  it looks the same at every zoom.

Moving the selection's contents (#60):

- Dragging inside the selection with the select tool, or an arrow key (1 cell; Shift+arrow
  8 cells) with any tool, *lifts* the contents into a `FloatingMove` (`useSelection.ts`): the
  source `Rect`, a `copyRect()` of its cells, the frame's `Uint8Array` and an offset. The
  document is untouched while it floats - `Canvas.tsx` previews `moveDiffs()` on top of the
  frame - so however many drags and key presses a move takes, it lands as **one**
  `applyEdit`, one undo step.
- `moveDiffs()` leaves the source transparent and puts the contents down at the offset.
  Transparent cells of the contents are see-through (they keep what is under them at the
  destination rather than punching a hole), and whatever lands outside the image is dropped.
- Put down by Enter, a click outside the selection, painting with another tool, switching
  tools, or switching frames. Escape cancels; so does Ctrl/Cmd+Z while floating (captured
  before `UndoRedoControls`), since nothing has been written yet to undo. Delete/Backspace
  discards the lifted contents and clears the source.
- The move is written to the frame it was lifted from, found by `frames.indexOf()` of the
  remembered `Uint8Array` (frames are mutated in place and keep their identity when
  reordered) - hence `Document.applyEdit(diffs, frameIndex?)`. A frame switch puts the
  move down there rather than carrying it to the new frame; if that frame was removed
  meanwhile, the move is dropped.

Copy, cut and paste (#61):

- The clipboard is in memory (`useSelection.ts`), holding palette indices - the system
  clipboard has no format for those. There is one per window, so it outlives the document it
  was copied from and pastes into another one (indices as they are, so they take the other
  theme's colors). Copy also puts a unique marker text on the system clipboard, and paste only
  goes ahead while the system clipboard still holds it: copying something else elsewhere in
  between is not answered with stale pixels.
- Wired to the `copy` / `cut` / `paste` DOM events rather than to Ctrl/Cmd+C/X/V keydowns: in a
  VS Code webview those keys are taken by VS Code's own edit commands, which reach the page only
  as these events. Left alone in text fields, with a dialog open, or with page text selected.
- Copy takes what the selection shows (a floating move's contents included). Cut is copy plus
  erase - one undo step.
- A paste is a `FloatingMove` with `pasted: true` (nothing lifted, so no source to clear,
  `placeDiffs()` without `clear`), placed where it was copied from (moved inside the image if
  the document is smaller), and the tool switches to select. From there it is moved, put
  down (one undo step) and cancelled exactly like a move; switching *to* the select tool
  never puts a floating move or paste down, only switching to a painting tool does.

### selection (issues #59-#61)

The selection is a `Rect` (`{x, y, width, height}` in cells, `packages/core/src/selection.ts`)
held as React state (`packages/web/src/hooks/useSelection.ts`), like zoom - **not** part of
`DotDocument`. It is never
serialized and never pushed to history, so selecting/deselecting is not an undo step; only
what is done *to* the selection is.

- The select tool drags out a rectangle; a click that never leaves its starting cell
  deselects (so "click away" works without a separate hit test). Escape deselects,
  Ctrl/Cmd+A selects the whole image (`packages/web/src/hooks/useSelectionShortcuts.ts`).
- Delete/Backspace erases the selected cells of the active frame to transparent with
  `eraseRect()` - one `applyEdit`, so one undo step.
- While a selection exists, painting is confined to it whichever tool is active: brush and
  line diffs go through `clipDiffsToRect()` (preview and commit alike), and `floodFill()`
  takes the rectangle as `bounds`, treating its edge as a wall rather than clipping a fill
  that already spread outside.
- Switching frames keeps the selection (the same rectangle applies to whichever frame is
  active); replacing the document (new/open/VSCode init) drops it.
- Shown as a display-only "marching ants" SVG overlay in `Canvas.tsx`, drawn in CSS pixels so
  it looks the same at every zoom.

Moving the selection's contents (#60):

- Dragging inside the selection with the select tool, or an arrow key (1 cell; Shift+arrow
  8 cells) with any tool, *lifts* the contents into a `FloatingMove` (`useSelection.ts`): the
  source `Rect`, a `copyRect()` of its cells, the frame's `Uint8Array` and an offset. The
  document is untouched while it floats - `Canvas.tsx` previews `floatingDiffs()`
  (`useSelection.ts`, the same diffs `commit()` writes) on top of the frame - so however many
  drags and key presses a move takes, it lands as **one** `applyEdit`, one undo step.
- `moveDiffs()` leaves the source transparent and puts the contents down at the offset.
  Transparent cells of the contents are see-through (they keep what is under them at the
  destination rather than punching a hole), and whatever lands outside the image is dropped.
- Put down by Enter, a click outside the selection, painting with another tool, switching
  to a painting tool (switching to the select tool leaves it floating), or switching frames. Escape cancels; so does Ctrl/Cmd+Z while floating (captured
  before `UndoRedoControls`), since nothing has been written yet to undo. Delete/Backspace
  discards the lifted contents and clears the source.
- The move is written to the frame it was lifted from, found by `frames.indexOf()` of the
  remembered `Uint8Array` (frames are mutated in place and keep their identity when
  reordered) - hence `Document.applyEdit(diffs, frameIndex?)`. A frame switch puts the
  move down there rather than carrying it to the new frame; if that frame was removed
  meanwhile, the move is dropped.

Copy, cut and paste (#61):

- The clipboard is in memory (`useSelection.ts`), holding palette indices - the system
  clipboard has no format for those. There is one per window, so it outlives the document it
  was copied from and pastes into another one (indices as they are, so they take the other
  theme's colors). Copy also puts a unique marker text on the system clipboard, and paste only
  goes ahead while the system clipboard still holds it: copying something else elsewhere in
  between is not answered with stale pixels.
- Wired to the `copy` / `cut` / `paste` DOM events rather than to Ctrl/Cmd+C/X/V keydowns: in a
  VS Code webview those keys are taken by VS Code's own edit commands, which reach the page only
  as these events. Left alone in text fields, with a dialog open, or with page text selected.
- Copy takes what the selection shows (a floating move's contents included). Cut is copy plus
  erase - one undo step.
- A paste is a `FloatingMove` with `pasted: true` (nothing lifted, so no source to clear,
  `placeDiffs()` without `clear`), placed where it was copied from (moved inside the image if
  the document is smaller), and the tool switches to select. From there it is moved, put
  down (one undo step) and cancelled exactly like a move; switching *to* the select tool
  never puts a floating move or paste down, only switching to a painting tool does.

### rendering

`render(doc: DotDocument): Uint8ClampedArray` is a pure function: index buffer + active
theme -> RGBA buffer (`width * height * 4` bytes, straight lookup, index 0 -> `[0,0,0,0]`).
No DOM, no canvas — it runs identically in a browser webview or the Node extension host.
This is also the seam the "webassembly efficiation" future item hooks into: swapping this
function for a WASM implementation later doesn't change its callers.

- **web**: `ImageData` wraps the buffer directly, `putImageData` onto a `<canvas>` with
  `image-rendering: pixelated`, scaled by a zoom factor for editing.
- **PNG export**: the browser has a built-in encoder, so `web` just draws to an offscreen
  canvas and calls `canvas.toBlob('image/png')` — no custom encoder needed there. The
  VSCode extension host has no DOM/canvas, so `vscode-extension` runs `core`'s `render()`
  and feeds the buffer to `pngjs` (a Node dependency of that package only) to encode, then
  writes via `vscode.workspace.fs.writeFile`. `core` itself stays free of a PNG dependency.

### serialization

Project file extension: **`.dpaint`** (JSON body). Chosen over reusing `.json` so VSCode's
custom editor can claim the extension via `contributes.customEditors` without hijacking
generic JSON files.

```json
{
  "version": 2,
  "width": 32,
  "height": 32,
  "pixels": "<base64 of the Uint8Array>",
  "theme": { "id": "default", "name": "Default", "colors": ["#000000", "#ffffff"] }
}
```

`version` guards migrations: v1 files (multiple `themes` + `activeThemeId`, from before the
theme library split) are migrated on read by taking the theme that was active and discarding
the rest — `core`'s `deserialize` does this transparently, so `web` and `vscode-extension`
never see the old shape. Both packages call into `core`'s `serialize`/`deserialize` rather
than each implementing (de)serialization.

## packages/web

React SPA (Vite). Structure:

```
src/
  components/   Canvas, Toolbar, PaletteEditor, ThemeLibraryPanel, BrushSizeControl
  hooks/        useDocument (useSyncExternalStore over core Document)
  io/           file open/save (File System Access API, with download-fallback for
                browsers that lack it), PNG export
  App.tsx, main.tsx
```

Runs standalone (open a `.dpaint` file via the File System Access API / drag-and-drop) and
is also the bundle embedded in the VSCode webview — see below.

Auto-save (the local IndexedDB safety net and its restore UI, web-only) is documented
separately in [autosave.md](./autosave.md).

## packages/vscode-extension

Implements `vscode.CustomEditorProvider<DotPaintDocument>` as a **custom binary editor** for
`.dpaint` files:

- `dotPaintDocument.ts` — wraps a `core.DotDocument`; `openCustomDocument` reads bytes via
  `vscode.workspace.fs.readFile` and calls `core.deserialize`; `saveCustomDocument` reverses
  that.
- `dotPaintEditorProvider.ts` — on `resolveCustomEditor`, creates a webview, points it at
  the **same built `web` bundle** (via `webview.asWebviewUri`), and bridges
  `postMessage`/`onDidReceiveMessage` between the extension host and the webview for: load
  document, apply edit (so undo/redo and dirty-state integrate with VS Code's own save UI),
  and "export PNG" requests (handled host-side per the PNG note above, since that's where
  `pngjs` and filesystem access live).
- The extension manifest (`package.json`) declares `contributes.customEditors` for
  `.dpaint`.

Because `core` has no DOM dependency, the identical document/history/brush/render logic
executes in both the browser webview and, for PNG export, directly in the Node extension
host — there's no fork between "web logic" and "extension logic," only where each step runs.

## sizing & constraints recap

- Canvas: up to 512×512, indexed pixel buffer -> 256 KB worst case, PNG output 512×512 RGBA.
- Palette: a new theme starts with 16 user colors (indices 1–16) + reserved transparent
  (index 0) = 17 slots, growable up to 64 via `Document.addThemeColor()` - well within the
  `Uint8Array` index range (0–255).
- Brushes: circle/square, adjustable integer size, precomputed offset masks.
- Animation: 1 frame at creation, growable up to `MAX_FRAMES` (256); interval clamped to
  `MIN_FRAME_INTERVAL_MS`–`MAX_FRAME_INTERVAL_MS` (20–10000ms).

## deferred (not designed now, flagged so today's choices don't block them)

- **Keyboard-only manipulation**: current design already routes all edits through
  `applyEdit`, so a keyboard-driven cursor + "stamp here" command reuses the same path as
  pointer input — no rework anticipated.
- **APNG import**: only export was built (see "animation" above) - decoding an arbitrary
  third-party APNG back into per-frame pixel data would need a full APNG parser/inflater,
  which is a much bigger task than encoding and wasn't asked for. `.dpaint-anim` import
  (this app's own format) works today via the existing `deserialize()` path.
- **WebAssembly**: the `render()` seam noted above is the intended replacement point; no
  other function is designed with this in mind yet.
