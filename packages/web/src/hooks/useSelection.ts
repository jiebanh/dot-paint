import {
  type CellDiff,
  clipRect,
  copyRect,
  type Document,
  eraseRect,
  placeDiffs,
  type Rect,
  translateRect,
} from "@dot-paint/core";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Cells floating above a frame, not yet written into it: a selection's
 * contents lifted to be moved (issue #60), or a paste (issue #61). Until it is
 * committed the document is untouched - the canvas only previews it - so a
 * whole drag/arrow-key move or paste ends up as one undo step.
 */
export interface FloatingMove {
  /** Where the contents were lifted from (always inside the image), or where a paste first lands. */
  source: Rect;
  /** The floating cells, source.width x source.height. */
  content: Uint8Array;
  /**
   * The frame they float above. Frames are mutated in place and keep their
   * identity when reordered, so this still finds the right frame (by
   * `frames.indexOf`) after a frame switch, move or insert.
   */
  frame: Uint8Array;
  dx: number;
  dy: number;
  /** A paste: nothing was lifted, so `source` is not cleared when it is put down. */
  pasted: boolean;
}

/** What putting `floating` down on `pixels` (its frame) changes: also what the canvas previews. */
export function floatingDiffs(floating: FloatingMove, pixels: Uint8Array, width: number, height: number): CellDiff[] {
  const { source, content, dx, dy, pasted } = floating;
  return placeDiffs(pixels, width, height, content, translateRect(source, dx, dy), pasted ? undefined : source);
}

/**
 * The copied cells (issue #61). Kept here rather than on the system clipboard,
 * which has no format for palette indices; one per window, so it outlives the
 * document it was copied from and can be pasted into another one. Indices are
 * pasted as they are, so with a different theme they take that theme's colors.
 */
interface Clip {
  /** Where it was copied from: a paste lands there (moved inside the image if needed). */
  rect: Rect;
  content: Uint8Array;
  /**
   * The text put on the system clipboard with it. A paste only happens while
   * the system clipboard still holds this text, so copying something else in
   * another app in between is not answered with old pixels.
   */
  marker: string;
}

let clipboard: Clip | null = null;

export interface SelectionActions {
  /** Replaces the selection (null deselects), committing a floating move first. */
  select(rect: Rect | null): void;
  selectAll(): void;
  /** Moves the selection's contents to `dx`/`dy` cells from where they were lifted, lifting them first if needed. */
  moveTo(dx: number, dy: number): void;
  moveBy(ddx: number, ddy: number): void;
  /** Writes a floating move or paste into its frame as one undo step; the selection follows it, clipped to the image. */
  commit(): void;
  /** Drops a floating move or paste, leaving the document as it was (a move's selection goes back to its source). */
  cancel(): void;
  /** Clears the selection to transparent (a floating move's contents are discarded and its source cleared; a paste is just dropped). */
  erase(): void;
  /** Copies the selected cells (as shown, a floating move included); returns the text for the system clipboard, or null with no selection. */
  copy(): string | null;
  /** copy(), then erase() - one undo step. */
  cut(): string | null;
  /**
   * Pastes the copied cells as a floating selection, if `systemClipboardText`
   * is still what the copy put on the system clipboard. Returns whether it did.
   */
  paste(systemClipboardText: string): boolean;
}

interface SelectionState {
  /** What is shown as selected: while a move floats, its source shifted by dx/dy (may stick out of the image). */
  selection: Rect | null;
  floating: FloatingMove | null;
}

const EMPTY: SelectionState = { selection: null, floating: null };

/**
 * The selection (issues #59-#61) is view state, like zoom: outside the
 * document, never saved and never undone - only what is done to it (erase,
 * move, cut, paste) is an edit. It survives switching frames and tools, and is
 * dropped when the document is replaced.
 */
export function useSelection(doc: Document): SelectionState & { actions: SelectionActions } {
  const [value, setValue] = useState<SelectionState>(EMPTY);
  // Read by the actions, which have to see each other's updates at once (select() commits, then selects).
  const ref = useRef(value);

  const actions = useMemo<SelectionActions>(() => {
    function set(next: SelectionState) {
      ref.current = next;
      setValue(next);
    }

    function lift(): FloatingMove | null {
      const { selection, floating } = ref.current;
      if (floating) return floating;
      if (!selection) return null;
      const state = doc.getState();
      const source = clipRect(selection, state.width, state.height);
      if (!source) return null;
      const frame = state.frames[state.activeFrameIndex];
      return { source, content: copyRect(frame, state.width, source), frame, dx: 0, dy: 0, pasted: false };
    }

    function moveTo(dx: number, dy: number) {
      const floating = lift();
      if (!floating) return;
      if (floating === ref.current.floating && floating.dx === dx && floating.dy === dy) return;
      set({ selection: translateRect(floating.source, dx, dy), floating: { ...floating, dx, dy } });
    }

    function commit() {
      const { floating } = ref.current;
      if (!floating) return;
      const { width, height, frames } = doc.getState();
      const frameIndex = frames.indexOf(floating.frame);
      const dest = translateRect(floating.source, floating.dx, floating.dy);
      // State first: applyEdit notifies subscribers synchronously, and the
      // frame-switch listener below must already see the move as committed.
      set({ selection: frameIndex >= 0 ? clipRect(dest, width, height) : null, floating: null });
      // A frame removed while the move floated takes the move with it.
      if (frameIndex >= 0) doc.applyEdit(floatingDiffs(floating, floating.frame, width, height), frameIndex);
    }

    function select(rect: Rect | null) {
      commit();
      set({ selection: rect, floating: null });
    }

    function erase() {
      const { selection, floating } = ref.current;
      const { width, height, frames, activeFrameIndex } = doc.getState();
      if (floating) {
        set({ selection, floating: null });
        const frameIndex = frames.indexOf(floating.frame);
        if (!floating.pasted && frameIndex >= 0) {
          doc.applyEdit(eraseRect(floating.frame, width, height, floating.source), frameIndex);
        }
        return;
      }
      if (selection) doc.applyEdit(eraseRect(frames[activeFrameIndex], width, height, selection));
    }

    function copy(): string | null {
      const { selection, floating } = ref.current;
      if (floating) {
        clipboard = { rect: translateRect(floating.source, floating.dx, floating.dy), content: floating.content, marker: "" };
      } else {
        if (!selection) return null;
        const state = doc.getState();
        const rect = clipRect(selection, state.width, state.height);
        if (!rect) return null;
        clipboard = { rect, content: copyRect(state.frames[state.activeFrameIndex], state.width, rect), marker: "" };
      }
      // Unique per copy (and per window), so an older copy's text never matches a newer clip.
      const { width, height } = clipboard.rect;
      clipboard.marker = `[dot-paint selection ${width}x${height} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}]`;
      return clipboard.marker;
    }

    return {
      select,
      selectAll() {
        const { width, height } = doc.getState();
        select({ x: 0, y: 0, width, height });
      },
      moveTo,
      moveBy(ddx, ddy) {
        const floating = ref.current.floating;
        moveTo((floating?.dx ?? 0) + ddx, (floating?.dy ?? 0) + ddy);
      },
      commit,
      cancel() {
        const { floating } = ref.current;
        if (floating) set({ selection: floating.pasted ? null : floating.source, floating: null });
      },
      erase,
      copy,
      cut() {
        const marker = copy();
        if (marker !== null) erase();
        return marker;
      },
      paste(systemClipboardText) {
        const clip = clipboard;
        if (!clip || systemClipboardText !== clip.marker) return false;
        commit();
        const state = doc.getState();
        const { rect, content } = clip;
        // Where it was copied from, moved inside the image if this one is smaller.
        const x = Math.max(0, Math.min(rect.x, state.width - rect.width));
        const y = Math.max(0, Math.min(rect.y, state.height - rect.height));
        const source = { x, y, width: rect.width, height: rect.height };
        const frame = state.frames[state.activeFrameIndex];
        set({ selection: source, floating: { source, content, frame, dx: 0, dy: 0, pasted: true } });
        return true;
      },
    };
  }, [doc]);

  // A different document: nothing of the old selection applies to it.
  useEffect(() => {
    ref.current = EMPTY;
    setValue(EMPTY);
  }, [doc]);

  // Switching frames puts a floating move down where it was lifted from, so
  // it never silently travels to another frame.
  useEffect(
    () =>
      doc.subscribe(() => {
        const { floating } = ref.current;
        if (!floating) return;
        const state = doc.getState();
        if (state.frames[state.activeFrameIndex] !== floating.frame) actions.commit();
      }),
    [doc, actions],
  );

  return { ...value, actions };
}
