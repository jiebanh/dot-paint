import {
  clipRect,
  copyRect,
  type Document,
  eraseRect,
  moveDiffs,
  type Rect,
  translateRect,
} from "@dot-paint/core";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * A selection's contents lifted to be moved (issue #60), not yet written back.
 * Until it is committed the document is untouched: the canvas only previews
 * the move, so a whole drag/arrow-key move ends up as one undo step.
 */
export interface FloatingMove {
  /** Where the contents were lifted from; always inside the image. */
  source: Rect;
  /** The lifted cells, source.width x source.height. */
  content: Uint8Array;
  /**
   * The frame they were lifted from. Frames are mutated in place and keep
   * their identity when reordered, so this still finds the right frame (by
   * `frames.indexOf`) after a frame switch, move or insert.
   */
  frame: Uint8Array;
  dx: number;
  dy: number;
}

export interface SelectionActions {
  /** Replaces the selection (null deselects), committing a floating move first. */
  select(rect: Rect | null): void;
  selectAll(): void;
  /** Moves the selection's contents to `dx`/`dy` cells from where they were lifted, lifting them first if needed. */
  moveTo(dx: number, dy: number): void;
  moveBy(ddx: number, ddy: number): void;
  /** Writes a floating move into its frame as one undo step; the selection follows it, clipped to the image. */
  commit(): void;
  /** Drops a floating move, leaving the document as it was and the selection back on the source. */
  cancel(): void;
  /** Clears the selection to transparent (a floating move's contents are discarded and its source cleared). */
  erase(): void;
}

interface SelectionState {
  /** What is shown as selected: while a move floats, its source shifted by dx/dy (may stick out of the image). */
  selection: Rect | null;
  floating: FloatingMove | null;
}

const EMPTY: SelectionState = { selection: null, floating: null };

/**
 * The selection (issues #59, #60) is view state, like zoom: outside the
 * document, never saved and never undone - only what is done to it (erase,
 * move) is an edit. It survives switching frames and tools, and is dropped
 * when the document is replaced.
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
      return { source, content: copyRect(frame, state.width, source), frame, dx: 0, dy: 0 };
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
      const { source, content, dx, dy } = floating;
      // State first: applyEdit notifies subscribers synchronously, and the
      // frame-switch listener below must already see the move as committed.
      set({ selection: frameIndex >= 0 ? clipRect(translateRect(source, dx, dy), width, height) : null, floating: null });
      // A frame removed while the move floated takes the move with it.
      if (frameIndex >= 0) doc.applyEdit(moveDiffs(floating.frame, width, height, source, content, dx, dy), frameIndex);
    }

    function select(rect: Rect | null) {
      commit();
      set({ selection: rect, floating: null });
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
        if (floating) set({ selection: floating.source, floating: null });
      },
      erase() {
        const { selection, floating } = ref.current;
        const { width, height, frames, activeFrameIndex } = doc.getState();
        if (floating) {
          set({ selection, floating: null });
          const frameIndex = frames.indexOf(floating.frame);
          if (frameIndex >= 0) doc.applyEdit(eraseRect(floating.frame, width, height, floating.source), frameIndex);
          return;
        }
        if (selection) doc.applyEdit(eraseRect(frames[activeFrameIndex], width, height, selection));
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
