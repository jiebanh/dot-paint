import type { BrushShape, CellDiff, Document, Rect } from "@dot-paint/core";
import {
  clipDiffsToRect,
  ellipseDiffs,
  floodFill,
  lineDiffs,
  rectContains,
  rectFromCorners,
  rectsEqual,
  render,
  Stroke,
  snapLine,
  snapSquare,
} from "@dot-paint/core";
import { type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDocument } from "../hooks/useDocument";
import { type FloatingMove, floatingDiffs } from "../hooks/useSelection";
import { isShortcutKeyEvent } from "../shortcutKeys";
import { VIEWPORT_SIZE } from "../zoom";
import type { ColorPreview } from "./PaletteEditor";

export type ToolKind = "brush" | "line" | "ellipse" | "bucket" | "select";

/** Tools that draw with the brush shape and size settings (brush, the line tool from issue #57, the ellipse tool from #58). */
export function usesBrush(kind: ToolKind): boolean {
  return kind === "brush" || kind === "line" || kind === "ellipse";
}

export interface PaintTool {
  kind: ToolKind;
  shape: BrushShape;
  size: number;
  paletteIndex: number;
  /** Ellipse tool (issue #58): paint the inside too, not just the outline. */
  filled: boolean;
}

interface CanvasProps {
  document: Document;
  tool: PaintTool;
  colorPreview?: ColorPreview | null;
  /**
   * The selection rectangle (issue #59), owned by the caller - it is not part
   * of the document and never goes through history. While set, painting is
   * confined to it.
   */
  selection?: Rect | null;
  onSelectionChange?: (selection: Rect | null) => void;
  /** The selection's contents being moved (issue #60) or a paste (#61), previewed here until the caller commits it. */
  floating?: FloatingMove | null;
  /** Dragging inside the selection with the select tool: move its contents to dx/dy cells from where they were lifted. */
  onMoveSelection?: (dx: number, dy: number) => void;
  /** Painting with another tool while a move floats puts the move down first. */
  onCommitMove?: () => void;
  scale?: number;
  /** Options menu settings (issue #38) - all optional so Canvas keeps working with sane defaults on its own. */
  checkerColorA?: string;
  checkerColorB?: string;
  /** Transparency-checker square size, in image pixels. Non-integer by default - see the comment at its use below. */
  checkerUnit?: number;
  viewportBackground?: string;
  /** Breathing room (px) kept around the canvas when scrolled to an edge - see the comment at its use below. */
  scrollMargin?: number;
  /** On-screen size (px) of the scrollable viewport box, margins included (issue #68). Default: zoom.ts's VIEWPORT_SIZE. */
  viewportWidth?: number;
  viewportHeight?: number;
  /** Guide lines (issue #46) - a display-only overlay, never part of the document or its PNG export. */
  showGuides?: boolean;
  /** Equal parts per axis; must be a power of 2 (see settings.ts's GUIDE_DIVISION_OPTIONS). */
  guideDivisions?: number;
  guideColor?: string;
  /** The scrollable viewport box, for a caller that scrolls it (useCanvasNavigationKeys's W/A/S/D). */
  viewportRef?: RefObject<HTMLDivElement>;
  /** Eyedropper (issue #62): Alt/Option+click reports the palette index under the pointer instead of painting. */
  onPickColor?: (paletteIndex: number) => void;
  /** Ctrl/Cmd+wheel over the viewport (issue #64): one zoom preset step in (1) or out (-1). */
  onZoomStep?: (direction: 1 | -1) => void;
}

/**
 * Wheel distance (px, as deltaMode 0 reports it) for one zoom step. A mouse
 * notch is ~100, so one notch is one step; a trackpad pinch (which arrives as
 * a stream of small Ctrl+wheel events) has to travel a little before each step
 * rather than racing through every preset.
 */
const WHEEL_DELTA_PER_ZOOM_STEP = 50;

/** deltaMode 1 (lines, Firefox with a mouse) and 2 (pages, one `pageSize` each) converted to roughly the pixels deltaMode 0 would report. */
function wheelDeltaPixels(e: WheelEvent, pageSize: number): number {
  if (e.deltaMode === 1) return e.deltaY * 16;
  if (e.deltaMode === 2) return e.deltaY * pageSize;
  return e.deltaY;
}

/** A pipette with its tip at the hotspot (bottom-left), for Alt held over the canvas - CSS has no built-in eyedropper cursor. */
const EYEDROPPER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>" +
    "<path d='M2 22l2-5 9-9 3 3-9 9z' fill='white' stroke='black' stroke-width='1.5' stroke-linejoin='round'/>" +
    "<path d='M12.5 7.5l3.5-3.5a2.1 2.1 0 0 1 3 3l-3.5 3.5z' fill='black'/></svg>",
)}") 2 22, crosshair`;

/** Whether Alt/Option is held right now - for the eyedropper cursor, which has to change before any click. */
function useAltHeld(): boolean {
  const [altHeld, setAltHeld] = useState(false);
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      setAltHeld(e.altKey);
    }
    // A key released while the window is in the background never reports its keyup.
    function handleBlur() {
      setAltHeld(false);
    }
    window.addEventListener("keydown", handleKey);
    window.addEventListener("keyup", handleKey);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("keyup", handleKey);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);
  return altHeld;
}

/**
 * Whether Space is held for panning (issue #63). Only taken while the pointer
 * is over the canvas viewport: elsewhere Space keeps its usual meaning
 * (pressing the focused button, scrolling the page). While taken, its default
 * is prevented on both keydown and keyup - a focused button clicks on keyup.
 */
function useSpaceHeld(pointerOverViewport: RefObject<boolean>): boolean {
  const [spaceHeld, setSpaceHeld] = useState(false);
  useEffect(() => {
    let held = false;
    function set(next: boolean) {
      held = next;
      setSpaceHeld(next);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.code !== "Space") return;
      if (held) {
        e.preventDefault();
        return;
      }
      if (!pointerOverViewport.current || !isShortcutKeyEvent(e)) return;
      e.preventDefault();
      set(true);
    }
    function handleKeyUp(e: KeyboardEvent) {
      if (e.code !== "Space" || !held) return;
      e.preventDefault();
      set(false);
    }
    function handleBlur() {
      if (held) set(false);
    }
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [pointerOverViewport]);
  return spaceHeld;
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
  selection = null,
  onSelectionChange,
  floating = null,
  onMoveSelection,
  onCommitMove,
  scale = 16,
  checkerColorA = "#cccccc",
  checkerColorB = "#ffffff",
  checkerUnit = 0.5,
  viewportBackground = "#e5e5e5",
  scrollMargin = 128,
  viewportWidth = VIEWPORT_SIZE,
  viewportHeight = VIEWPORT_SIZE,
  showGuides = false,
  guideDivisions = 2,
  guideColor = "#ff0000",
  viewportRef,
  onPickColor,
  onZoomStep,
}: CanvasProps) {
  const altHeld = useAltHeld();
  const pointerOverViewportRef = useRef(false);
  /** The pointer's last client position while over the viewport, null once it leaves - the anchor a zoom keeps in place. */
  const pointerInViewportRef = useRef<{ x: number; y: number } | null>(null);
  const spaceHeld = useSpaceHeld(pointerOverViewportRef);
  /** The pan drag in progress (issue #63): where the pointer and the scroll offset were when it started. */
  const panRef = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ownViewportRef = useRef<HTMLDivElement>(null);
  const viewport = viewportRef ?? ownViewportRef;
  // The point a zoom keeps in place: where it is on the canvas (x, y, as a
  // fraction of the canvas size) and where it sits in the viewport (viewX,
  // viewY, px from the viewport's top-left; null for the viewport's middle).
  // It is the pointer while that is over the viewport (Ctrl+wheel, Q/E -
  // issue #64), else the viewport's middle (the zoom buttons and slider), so
  // a zoom change scrolls back to the same point instead of leaving the old
  // scroll offset pointing somewhere else on a canvas of a different size.
  // See the comment where it is measured.
  const viewAnchorRef = useRef<{ x: number; y: number; viewX: number | null; viewY: number | null }>({
    x: 0.5,
    y: 0.5,
    viewX: null,
    viewY: null,
  });
  /** The layout the viewport's scroll offset was last set for. */
  const viewLayoutRef = useRef<{
    doc: Document;
    width: number;
    height: number;
    margin: number;
    viewportWidth: number;
    viewportHeight: number;
  } | null>(null);
  const state = useDocument(doc);
  const strokeRef = useRef<Stroke | null>(null);
  // Line tool (issue #57) and ellipse tool (issue #58): where the drag started,
  // and the shape as last previewed, which is exactly what gets committed on release.
  const shapeDragRef = useRef<{ x: number; y: number; diffs: CellDiff[] } | null>(null);
  const [previewDiffs, setRawPreviewDiffs] = useState<CellDiff[] | null>(null);
  /** The selection drag in progress: its anchor cell, and whether the pointer has left that cell yet. */
  const selectDragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  /** The move drag in progress (issue #60): the cell it started on and the move's offset at that moment. */
  const moveDragRef = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);

  /** While there is a selection, painting only reaches the cells inside it - previews and commits alike. */
  function confine(diffs: CellDiff[]): CellDiff[] {
    return selection ? clipDiffsToRect(diffs, state.width, selection) : diffs;
  }
  function setPreviewDiffs(diffs: CellDiff[] | null) {
    setRawPreviewDiffs(diffs && confine(diffs));
  }
  function applyEdit(diffs: CellDiff[]) {
    const confined = confine(diffs);
    if (confined.length > 0) doc.applyEdit(confined);
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const activeFrameIndex = state.activeFrameIndex;
    let frames = state.frames;
    // A floating move or paste (above this frame) is shown as if put down already.
    const activeFrame = state.frames[activeFrameIndex];
    const floatDiffs =
      floating && floating.frame === activeFrame ? floatingDiffs(floating, activeFrame, state.width, state.height) : null;
    if (previewDiffs || floatDiffs) {
      const pixels = Uint8Array.from(activeFrame);
      for (const diff of floatDiffs ?? []) pixels[diff.index] = diff.newValue;
      for (const diff of previewDiffs ?? []) pixels[diff.index] = diff.newValue;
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
  }, [state, previewDiffs, colorPreview, floating]);

  function cellFromPointer(e: PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * state.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * state.height);
    return {
      x: Math.min(Math.max(x, 0), state.width - 1),
      y: Math.min(Math.max(y, 0), state.height - 1),
    };
  }

  /** Like cellFromPointer but not clamped to the image - a move may carry contents past its edge. */
  function unclampedCellFromPointer(e: PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.floor(((e.clientX - rect.left) / rect.width) * state.width),
      y: Math.floor(((e.clientY - rect.top) / rect.height) * state.height),
    };
  }

  /** The line or ellipse (whichever the tool is) from (x0, y0) to (x1, y1), on the active frame. */
  function shapeDiffs(x0: number, y0: number, x1: number, y1: number): CellDiff[] {
    const pixels = state.frames[state.activeFrameIndex];
    const { shape, size, paletteIndex } = tool;
    return tool.kind === "ellipse"
      ? ellipseDiffs(pixels, state.width, state.height, x0, y0, x1, y1, shape, size, paletteIndex, tool.filled)
      : lineDiffs(pixels, state.width, state.height, x0, y0, x1, y1, shape, size, paletteIndex);
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    const { x, y } = cellFromPointer(e);

    const activePixels = state.frames[state.activeFrameIndex];

    // Before any tool: the eyedropper works the same whichever tool is active,
    // and only picks - no paint, no fill, no selection change.
    if (e.altKey && e.button === 0 && onPickColor) {
      onPickColor(activePixels[y * state.width + x]);
      return;
    }

    if (tool.kind === "select") {
      e.currentTarget.setPointerCapture(e.pointerId);
      // Inside the selection: drag its contents. Elsewhere: a new selection
      // (which puts down a floating move first, see useSelection's select()).
      if (selection && onMoveSelection && rectContains(selection, x, y)) {
        moveDragRef.current = { x, y, dx: floating?.dx ?? 0, dy: floating?.dy ?? 0 };
        return;
      }
      selectDragRef.current = { x, y, moved: false };
      return;
    }

    // Painting with any other tool lands on the frame as it will be once the move is down.
    if (floating) onCommitMove?.();

    if (tool.kind === "bucket") {
      // Click to confirm, not drag: one fill is one undo step, no stroke to track.
      // A selection walls the fill in rather than clipping it afterwards.
      const diffs = floodFill(activePixels, state.width, state.height, x, y, tool.paletteIndex, selection ?? undefined);
      if (diffs.length > 0) doc.applyEdit(diffs);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);

    if (tool.kind === "line" || tool.kind === "ellipse") {
      const diffs = shapeDiffs(x, y, x, y);
      shapeDragRef.current = { x, y, diffs };
      setPreviewDiffs(diffs);
      return;
    }

    const stroke = new Stroke(activePixels, state.width, state.height, tool.shape, tool.size, tool.paletteIndex);
    stroke.addPoint(x, y);
    strokeRef.current = stroke;
    setPreviewDiffs(stroke.finish());
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const moveDrag = moveDragRef.current;
    if (moveDrag) {
      const { x, y } = unclampedCellFromPointer(e);
      onMoveSelection?.(moveDrag.dx + x - moveDrag.x, moveDrag.dy + y - moveDrag.y);
      return;
    }

    const drag = selectDragRef.current;
    if (drag) {
      const { x, y } = cellFromPointer(e);
      if (!drag.moved && x === drag.x && y === drag.y) return;
      drag.moved = true;
      const next = rectFromCorners(drag.x, drag.y, x, y);
      if (!rectsEqual(next, selection)) onSelectionChange?.(next);
      return;
    }

    const shapeDrag = shapeDragRef.current;
    if (shapeDrag) {
      const pointer = cellFromPointer(e);
      // Shift snaps a line to horizontal / vertical / 45° and makes an ellipse
      // a circle; the snapped end may leave the canvas, and the shape is
      // clipped to it.
      const snap = tool.kind === "line" ? snapLine : snapSquare;
      const end = e.shiftKey ? snap(shapeDrag.x, shapeDrag.y, pointer.x, pointer.y) : pointer;
      shapeDrag.diffs = shapeDiffs(shapeDrag.x, shapeDrag.y, end.x, end.y);
      setPreviewDiffs(shapeDrag.diffs);
      return;
    }

    const stroke = strokeRef.current;
    if (!stroke) return;
    const { x, y } = cellFromPointer(e);
    stroke.addPoint(x, y);
    setPreviewDiffs(stroke.finish());
  }

  function commitStroke() {
    // A move stays floating after the drag ends: more drags or arrow keys can
    // follow, and Enter / a click outside / a tool switch puts it down.
    if (moveDragRef.current) {
      moveDragRef.current = null;
      return;
    }

    const drag = selectDragRef.current;
    if (drag) {
      selectDragRef.current = null;
      // A click that never left its cell is a "click away": it deselects
      // rather than making a 1x1 selection.
      if (!drag.moved) onSelectionChange?.(null);
      return;
    }

    const shapeDrag = shapeDragRef.current;
    if (shapeDrag) {
      shapeDragRef.current = null;
      setPreviewDiffs(null);
      applyEdit(shapeDrag.diffs);
      return;
    }

    const stroke = strokeRef.current;
    strokeRef.current = null;
    if (!stroke) return;
    const diffs = stroke.finish();
    setPreviewDiffs(null);
    applyEdit(diffs);
  }

  const canvasWidth = state.width * scale;
  const canvasHeight = state.height * scale;

  /** Where the canvas starts inside the scrolled content, along one axis - mirrors the centering layer's sizing below. */
  function canvasOffset(canvasSize: number, margin: number, viewportSize: number): number {
    return (Math.max(viewportSize, canvasSize + margin * 2) - canvasSize) / 2;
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
      viewLayout.margin !== scrollMargin ||
      viewLayout.viewportWidth !== viewportWidth ||
      viewLayout.viewportHeight !== viewportHeight)
  ) {
    if (viewLayout.doc !== doc) {
      // A different document starts centered rather than at the old one's spot.
      viewAnchorRef.current = { x: 0.5, y: 0.5, viewX: null, viewY: null };
    } else {
      const pointer = pointerInViewportRef.current;
      let viewX = viewportEl.clientWidth / 2;
      let viewY = viewportEl.clientHeight / 2;
      if (pointer) {
        const rect = viewportEl.getBoundingClientRect();
        viewX = pointer.x - rect.left - viewportEl.clientLeft;
        viewY = pointer.y - rect.top - viewportEl.clientTop;
      }
      viewAnchorRef.current = {
        x:
          (viewportEl.scrollLeft + viewX - canvasOffset(viewLayout.width, viewLayout.margin, viewLayout.viewportWidth)) /
          viewLayout.width,
        y:
          (viewportEl.scrollTop + viewY - canvasOffset(viewLayout.height, viewLayout.margin, viewLayout.viewportHeight)) /
          viewLayout.height,
        viewX: pointer ? viewX : null,
        viewY: pointer ? viewY : null,
      };
    }
  }

  // Runs before paint, so a zoom never shows a frame scrolled to the wrong place.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    viewLayoutRef.current = {
      doc,
      width: canvasWidth,
      height: canvasHeight,
      margin: scrollMargin,
      viewportWidth,
      viewportHeight,
    };
    const anchor = viewAnchorRef.current;
    const viewX = anchor.viewX ?? el.clientWidth / 2;
    const viewY = anchor.viewY ?? el.clientHeight / 2;
    el.scrollLeft = anchor.x * canvasWidth + canvasOffset(canvasWidth, scrollMargin, viewportWidth) - viewX;
    el.scrollTop = anchor.y * canvasHeight + canvasOffset(canvasHeight, scrollMargin, viewportHeight) - viewY;
  }, [doc, canvasWidth, canvasHeight, scrollMargin, viewportWidth, viewportHeight, viewport]);

  // Ctrl/Cmd+wheel zoom (issue #64). A native listener, because React
  // registers wheel listeners as passive and so could not stop the browser's
  // own page zoom. Outside the viewport Ctrl+wheel stays the page zoom.
  const onZoomStepRef = useRef(onZoomStep);
  onZoomStepRef.current = onZoomStep;
  const viewportHeightRef = useRef(viewportHeight);
  viewportHeightRef.current = viewportHeight;
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    let accumulated = 0;
    function handleWheel(e: WheelEvent) {
      if (!(e.ctrlKey || e.metaKey) || !onZoomStepRef.current) return;
      e.preventDefault();
      pointerInViewportRef.current = { x: e.clientX, y: e.clientY };
      const delta = wheelDeltaPixels(e, viewportHeightRef.current);
      // Turning back the other way starts over rather than first unwinding what was left.
      if (Math.sign(delta) !== Math.sign(accumulated)) accumulated = 0;
      accumulated += delta;
      if (Math.abs(accumulated) < WHEEL_DELTA_PER_ZOOM_STEP) return;
      onZoomStepRef.current(accumulated < 0 ? 1 : -1);
      accumulated = 0;
    }
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [viewport]);

  // Pan (issue #63): Space+drag or a middle-button drag, anywhere in the
  // viewport (margins included). Taken in the capture phase so the canvas
  // below never sees the press and nothing gets painted.
  function handleViewportPointerDownCapture(e: PointerEvent<HTMLDivElement>) {
    if (!(e.button === 1 || (e.button === 0 && spaceHeld))) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    panRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    setPanning(true);
  }

  function handleViewportPointerMove(e: PointerEvent<HTMLDivElement>) {
    pointerInViewportRef.current = { x: e.clientX, y: e.clientY };
    const pan = panRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    e.currentTarget.scrollLeft = pan.left - (e.clientX - pan.x);
    e.currentTarget.scrollTop = pan.top - (e.clientY - pan.y);
  }

  function endPan(e: PointerEvent<HTMLDivElement>) {
    if (panRef.current?.pointerId !== e.pointerId) return;
    panRef.current = null;
    setPanning(false);
  }

  const panCursor = panning ? "grabbing" : spaceHeld ? "grab" : undefined;

  return (
    <div
      ref={viewport}
      onPointerEnter={(e) => {
        pointerOverViewportRef.current = true;
        pointerInViewportRef.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerLeave={() => {
        pointerOverViewportRef.current = false;
        pointerInViewportRef.current = null;
      }}
      onPointerDownCapture={handleViewportPointerDownCapture}
      onPointerMove={handleViewportPointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      // The pointerdown's preventDefault does not reach a middle button's
      // mousedown default everywhere (autoscroll on Windows, paste on Linux).
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      style={{
        cursor: panCursor,
        width: viewportWidth,
        height: viewportHeight,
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
          width: Math.max(viewportWidth, canvasWidth + scrollMargin * 2),
          height: Math.max(viewportHeight, canvasHeight + scrollMargin * 2),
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
              cursor:
                panCursor ??
                (altHeld && onPickColor ? EYEDROPPER_CURSOR : tool.kind === "bucket" ? "cell" : "crosshair"),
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
          {selection && (
            // Marching ants: a solid white line under an animated dashed black
            // one, so the outline stays visible over any color. Drawn in CSS
            // pixels (not a viewBox in image cells) so the dashes and line
            // width stay the same at every zoom.
            <svg
              width={canvasWidth}
              height={canvasHeight}
              // overflow: a moved selection may stick out past the image edge.
              style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "visible" }}
            >
              <rect
                x={selection.x * scale + 0.5}
                y={selection.y * scale + 0.5}
                width={Math.max(selection.width * scale - 1, 0)}
                height={Math.max(selection.height * scale - 1, 0)}
                fill="none"
                stroke="#fff"
              />
              <rect
                x={selection.x * scale + 0.5}
                y={selection.y * scale + 0.5}
                width={Math.max(selection.width * scale - 1, 0)}
                height={Math.max(selection.height * scale - 1, 0)}
                fill="none"
                stroke="#000"
                strokeDasharray="4 4"
              >
                <animate attributeName="stroke-dashoffset" from="0" to="8" dur="0.6s" repeatCount="indefinite" />
              </rect>
            </svg>
          )}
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
