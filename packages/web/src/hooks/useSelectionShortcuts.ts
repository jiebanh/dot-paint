import { useEffect } from "react";
import { isEditableTarget } from "../components/UndoRedoControls";
import type { SelectionActions } from "./useSelection";

/** Cells a Shift+arrow moves the selection by; a plain arrow moves it by one. */
const LARGE_MOVE_STEP = 8;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * Keyboard shortcuts for the selection (issues #59-#61):
 * - Ctrl/Cmd+A selects the whole image
 * - Ctrl/Cmd+C / X / V copy, cut and paste (a paste floats like a move, and `onPaste` runs after one)
 * - arrows move the selection's contents by one cell, Shift+arrows by LARGE_MOVE_STEP
 * - Enter puts a moved selection down; Escape cancels the move, or deselects when nothing floats
 * - Ctrl/Cmd+Z while a move floats cancels it instead of undoing the edit before it
 * - Delete/Backspace clears the selected cells to transparent as one undo step
 *
 * Left alone while typing in a form field or while a modal dialog is open, so
 * those keys keep their usual meaning there (Escape closing the dialog,
 * Ctrl+A selecting text).
 *
 * Copy/cut/paste listen for the `copy`/`cut`/`paste` events, not for the keys:
 * in a VS Code webview Cmd/Ctrl+C/X/V are taken by VS Code's own edit
 * commands, which reach the page only as those events. Browsers fire them for
 * the keys and the Edit menu alike.
 */
export function useSelectionShortcuts(
  hasSelection: boolean,
  floating: boolean,
  actions: SelectionActions,
  onPaste?: () => void,
): void {
  useEffect(() => {
    function ownsClipboardEvent(e: ClipboardEvent): boolean {
      if (isEditableTarget(e.target) || document.querySelector("dialog[open]") !== null) return false;
      return true;
    }
    /** Text selected on the page (a label, the file name) is copied the usual way. */
    function pageTextSelected(): boolean {
      const selection = window.getSelection();
      return selection !== null && !selection.isCollapsed;
    }
    function handleCopyOrCut(e: ClipboardEvent) {
      if (!ownsClipboardEvent(e) || pageTextSelected()) return;
      const marker = e.type === "cut" ? actions.cut() : actions.copy();
      if (marker === null) return;
      e.preventDefault();
      e.clipboardData?.setData("text/plain", marker);
    }
    function handlePaste(e: ClipboardEvent) {
      if (!ownsClipboardEvent(e)) return;
      if (actions.paste(e.clipboardData?.getData("text/plain") ?? "")) {
        e.preventDefault();
        onPaste?.();
      }
    }
    document.addEventListener("copy", handleCopyOrCut);
    document.addEventListener("cut", handleCopyOrCut);
    document.addEventListener("paste", handlePaste);
    return () => {
      document.removeEventListener("copy", handleCopyOrCut);
      document.removeEventListener("cut", handleCopyOrCut);
      document.removeEventListener("paste", handlePaste);
    };
  }, [actions, onPaste]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.isComposing || isEditableTarget(e.target)) return;
      if (document.querySelector("dialog[open]") !== null) return;
      const mod = e.ctrlKey || e.metaKey;

      if (mod && !e.altKey && e.key.toLowerCase() === "z" && floating) {
        // Registered in the capture phase, so this runs before
        // UndoRedoControls' listener and keeps it from undoing as well.
        e.preventDefault();
        e.stopImmediatePropagation();
        actions.cancel();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        actions.selectAll();
        return;
      }
      if (!hasSelection || mod || e.altKey) return;

      const arrow = ARROWS[e.key];
      if (arrow) {
        e.preventDefault();
        const step = e.shiftKey ? LARGE_MOVE_STEP : 1;
        actions.moveBy(arrow[0] * step, arrow[1] * step);
        return;
      }
      if (e.key === "Enter" && floating) {
        e.preventDefault();
        actions.commit();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (floating) actions.cancel();
        else actions.select(null);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        actions.erase();
      }
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [hasSelection, floating, actions]);
}
