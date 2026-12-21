import type { BrushShape, CellDiff, Document } from "@dot-paint/core";
import { floodFill, render, Stroke } from "@dot-paint/core";
import { type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDocument } from "../hooks/useDocument";
import { VIEWPORT_SIZE } from "../zoom";
import type { ColorPreview } from "./PaletteEditor";

export type ToolKind = "brush" | "bucket";

export interface PaintTool {
  kind: ToolKind;
  shape: BrushShape;
  size: number;
  paletteIndex: number;
}

interface CanvasProps {
  document: Document;
  tool: PaintTool;
  colorPreview?: ColorPreview | null;
  scale?: number;
  /** Options menu settings (issue #38) - all optional so Canvas keeps working with sane defaults on its own. */
  checkerColorA?: string;
  checkerColorB?: string;
  /** Transparency-checker square size, in image pixels. Non-integer by default - see the comment at its use below. */
  checkerUnit?: number;
  viewportBackground?: string;
  /** Breathing room (px) kept around the canvas when scrolled to an edge - see the comment at its use below. */
  scrollMargin?: number;
  /** Guide lines (issue #46) - a display-only overlay, never part of the document or its PNG export. */
  showGuides?: boolean;
  /** Equal parts per axis; must be a power of 2 (see settings.ts's GUIDE_DIVISION_OPTIONS). */
  guideDivisions?: number;
  guideColor?: string;
  /** The scrollable viewport box, for a caller that scrolls it (useCanvasNavigationKeys's W/A/S/D). */
  viewportRef?: RefObject<HTMLDivElement>;
}

/** Fractional positions (0..1) of the dividing lines for splitting an axis into `divisions` equal parts. */
function guideFractions(divisions: number): number[] {
  const fractions: number[] = [];
  for (let k = 1; k < divisions; k++) fractions.push(k / divisions);
  return fractions;
}

export function Canvas({
  document: doc,
  tool,
  colorPreview = null,
  scale = 16,
  checkerColorA = "#cccccc",
  checkerColorB = "#ffffff",
  checkerUnit = 0.5,
  viewportBackground = "#e5e5e5",
  scrollMargin = 128,
  showGuides = false,
  guideDivisions = 2,
  guideColor = "#ff0000",
  viewportRef,
}: CanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ownViewportRef = useRef<HTMLDivElement>(null);
  const viewport = viewportRef ?? ownViewportRef;
  // The point of the canvas at the middle of the viewport, as a fraction of
  // the canvas size, so a zoom change can scroll back to the same point
  // instead of leaving the old scroll offset pointing somewhere else on a
  // canvas of a different size. See the comment where it is measured.
  const viewCenterRef = useRef({ x: 0.5, y: 0.5 });
  /** The layout the viewport's scroll offset was last set for. */
  const viewLayoutRef = useRef<{ doc: Document; width: number; height: number; margin: number } | null>(null);
  const state = useDocument(doc);
  const strokeRef = useRef<Stroke | null>(null);
  const [previewDiffs, setPreviewDiffs] = useState<CellDiff[] | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const activeFrameIndex = state.activeFrameIndex;
    let frames = state.frames;
    if (previewDiffs) {
      const pixels = Uint8Array.from(state.frames[activeFrameIndex]);
      for (const diff of previewDiffs) pixels[diff.index] = diff.newValue;
      frames = state.frames.map((f, i) => (i === activeFrameIndex ? pixels : f));
    }

    // A palette color being dragged live (not yet committed to the theme, so
    // rendering it here - without touching Document - keeps a drag from
    // producing anything undo-able until it's actually released.
    let theme = state.theme;
    if (colorPreview) {
      theme = {
        ...theme,
        colors: theme.colors.map((c, i) => (i === colorPreview.paletteIndex ? colorPreview.color : c)),
      };
    }

    const rgba = render({ ...state, frames, theme }, activeFrameIndex);
    ctx.putImageData(new ImageData(rgba, state.width, state.height), 0, 0);
  }, [state, previewDiffs, colorPreview]);

  function cellFromPointer(e: PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * state.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * state.height);
    return {
      x: Math.min(Math.max(x, 0), state.width - 1),
      y: Math.min(Math.max(y, 0), state.height - 1),
    };
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    const { x, y } = cellFromPointer(e);

    const activePixels = state.frames[state.activeFrameIndex];

    if (tool.kind === "bucket") {
      // Click to confirm, not drag: one fill is one undo step, no stroke to track.
      const diffs = floodFill(activePixels, state.width, state.height, x, y, tool.paletteIndex);
      if (diffs.length > 0) doc.applyEdit(diffs);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const stroke = new Stroke(activePixels, state.width, state.height, tool.shape, tool.size, tool.paletteIndex);
    stroke.addPoint(x, y);
    strokeRef.current = stroke;
    setPreviewDiffs(stroke.finish());
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const stroke = strokeRef.current;
    if (!stroke) return;
    const { x, y } = cellFromPointer(e);
    stroke.addPoint(x, y);
    setPreviewDiffs(stroke.finish());
  }

  function commitStroke() {
    const stroke = strokeRef.current;
    strokeRef.current = null;
    if (!stroke) return;
    const diffs = stroke.finish();
    setPreviewDiffs(null);
    if (diffs.length > 0) doc.applyEdit(diffs);
  }

  const canvasWidth = state.width * scale;
  const canvasHeight = state.height * scale;

  /** Where the canvas starts inside the scrolled content, along one axis - mirrors the centering layer's sizing below. */
  function canvasOffset(canvasSize: number, margin: number): number {
    return (Math.max(VIEWPORT_SIZE, canvasSize + margin * 2) - canvasSize) / 2;
  }

  // Measured here, while rendering, because this is the last moment the DOM
  // still has the old size: by the layout effect below the new size is in,
  // and a shrunk canvas has already had its scroll offset clamped by the
  // browser. A scroll listener is no substitute - scroll events arrive a
  // frame late, so a zoom pressed while W/A/S/D is held would land off-center.
  // Rendering twice before a commit reads the same DOM twice, so it is safe.
  const viewLayout = viewLayoutRef.current;
  const viewportEl = viewport.current;
  if (
    viewLayout &&
    viewportEl &&
    (viewLayout.doc !== doc ||
      viewLayout.width !== canvasWidth ||
      viewLayout.height !== canvasHeight ||
      viewLayout.margin !== scrollMargin)
  ) {
    viewCenterRef.current =
      viewLayout.doc !== doc
        ? // A different document starts centered rather than at the old one's spot.
          { x: 0.5, y: 0.5 }
        : {
            x:
              (viewportEl.scrollLeft + viewportEl.clientWidth / 2 - canvasOffset(viewLayout.width, viewLayout.margin)) /
              viewLayout.width,
            y:
              (viewportEl.scrollTop + viewportEl.clientHeight / 2 - canvasOffset(viewLayout.height, viewLayout.margin)) /
              viewLayout.height,
          };
  }

  // Runs before paint, so a zoom never shows a frame scrolled to the wrong place.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    viewLayoutRef.current = { doc, width: canvasWidth, height: canvasHeight, margin: scrollMargin };
    const center = viewCenterRef.current;
    el.scrollLeft = center.x * canvasWidth + canvasOffset(canvasWidth, scrollMargin) - el.clientWidth / 2;
    el.scrollTop = center.y * canvasHeight + canvasOffset(canvasHeight, scrollMargin) - el.clientHeight / 2;
  }, [doc, canvasWidth, canvasHeight, scrollMargin, viewport]);

  return (
    <div
      ref={viewport}
      style={{
        width: VIEWPORT_SIZE,
        height: VIEWPORT_SIZE,
        overflow: "auto",
        border: "1px solid #ccc",
        background: viewportBackground,
      }}
    >
      {/*
        This inner layer does the centering (not the scrollable box above):
        flex centering on a scroll container itself is a well-known CSS trap -
        when content overflows, the centered item's "start" offset goes
        negative and overflow:auto can't scroll into it, so some edges become
        unreachable. Sizing this layer to never be smaller than its content
        (content + scrollMargin on each side) means centering only ever
        applies in the no-scroll-needed case; once scrolling is needed, this
        layer's size exactly matches its content, so the outer box scrolls it
        with ordinary top-left-anchored behavior and every edge (plus a
        margin, so a space-reserving scrollbar never overlaps the canvas's
        last row/column) is reachable.
      */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: Math.max(VIEWPORT_SIZE, canvasWidth + scrollMargin * 2),
          height: Math.max(VIEWPORT_SIZE, canvasHeight + scrollMargin * 2),
        }}
      >
        <div
          style={{
            position: "relative",
            width: canvasWidth,
            height: canvasHeight,
            border: "1px solid #666",
            boxShadow: "0 0 0 1px #fff",
            flexShrink: 0,
          }}
        >
          <canvas
            ref={canvasRef}
            width={state.width}
            height={state.height}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={commitStroke}
            onPointerCancel={commitStroke}
            style={{
              display: "block",
              width: "100%",
              height: "100%",
              imageRendering: "pixelated",
              touchAction: "none",
              cursor: tool.kind === "bucket" ? "cell" : "crosshair",
              // putImageData writes real alpha into the canvas bitmap, so a
              // transparent cell shows whatever is behind the element - this CSS
              // checkerboard (same colors as the transparent swatch in
              // PaletteEditor). A non-integer multiple of the pixel grid
              // (checkerUnit) is deliberate: a checker aligned to a clean 1x/2x
              // pixel multiple tends to blend into the art's own grid at a
              // glance, whereas an off-grid size reads unambiguously as a UI
              // pattern. background-size below is one full 2x2 checker tile, so
              // each individual square ends up at half that.
              background: `repeating-conic-gradient(${checkerColorA} 0% 25%, ${checkerColorB} 0% 50%) 0 0 / ${scale * checkerUnit * 2}px ${scale * checkerUnit * 2}px`,
            }}
          />
          {showGuides && (
            <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
              {guideFractions(guideDivisions).map((f) => (
                <div
                  key={`v-${f}`}
                  style={{ position: "absolute", left: `${f * 100}%`, top: 0, bottom: 0, width: 1, background: guideColor }}
                />
              ))}
              {guideFractions(guideDivisions).map((f) => (
                <div
                  key={`h-${f}`}
                  style={{ position: "absolute", top: `${f * 100}%`, left: 0, right: 0, height: 1, background: guideColor }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
