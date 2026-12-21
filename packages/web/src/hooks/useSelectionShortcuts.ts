import { type Document, eraseRect, type Rect } from "@dot-paint/core";
import { useEffect } from "react";
import { isEditableTarget } from "../components/UndoRedoControls";

/**
 * Keyboard shortcuts for the selection (issue #59): Ctrl/Cmd+A selects the
 * whole image, Escape deselects, Delete/Backspace clears the selected cells
 * of the active frame to transparent as one undo step. Left alone while
 * typing in a form field or while a modal dialog is open, so those keys keep
 * their usual meaning there (Escape closing the dialog, Ctrl+A selecting text).
 */
export function useSelectionShortcuts(
  doc: Document,
  selection: Rect | null,
  setSelection: (selection: Rect | null) => void,
): void {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.isComposing || isEditableTarget(e.target)) return;
      if (document.querySelector("dialog[open]") !== null) return;
      const state = doc.getState();

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelection({ x: 0, y: 0, width: state.width, height: state.height });
        return;
      }
      if (!selection || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setSelection(null);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        const diffs = eraseRect(state.frames[state.activeFrameIndex], state.width, state.height, selection);
        if (diffs.length > 0) doc.applyEdit(diffs);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [doc, selection, setSelection]);
}
