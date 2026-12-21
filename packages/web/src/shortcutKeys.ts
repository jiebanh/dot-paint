/**
 * Shared rules for the single-key shortcuts of issue #24 (W/A/S/D, Q/E,
 * Space, ...): when a key press belongs to them and when it belongs to
 * whatever else has focus.
 */

/** Input types that take no typed text, so a letter key pressed while one has focus is still a shortcut. */
const NON_TEXT_INPUT_TYPES = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"]);

/**
 * Whether a key press goes to text being typed. Deliberately narrower than
 * UndoRedoControls's isEditableTarget: a radio button or slider keeps focus
 * after a click, and the shortcuts should keep working right after picking a
 * tool or a zoom.
 */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable;
}

function isModalOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

/**
 * Whether a key press should be taken as a single-key shortcut: not while
 * typing in a text field, not while a dialog is open, not with Ctrl/Cmd/Alt
 * (those combinations belong to the browser and other shortcuts), and not in
 * the middle of an IME composition.
 */
export function isShortcutKeyEvent(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
  return !isTextEntryTarget(e.target) && !isModalOpen();
}
