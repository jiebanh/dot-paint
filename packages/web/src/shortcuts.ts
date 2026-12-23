import type { ToolKind } from "./components/Canvas";

/**
 * Every keyboard shortcut in the app, in one place, for the shortcut list
 * (issue #67) and the tooltips that name a key.
 *
 * The tool keys are the source of truth here: useToolKeys reads its codes
 * from TOOL_SHORTCUTS. The other entries describe keys their own hooks
 * handle (named next to each group) - change both together.
 */

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** "⌘" on macOS, "Ctrl" elsewhere - the modifier the Ctrl/Cmd shortcuts are pressed with. */
export const MOD_LABEL = IS_MAC ? "⌘" : "Ctrl";
export const ALT_LABEL = IS_MAC ? "Option" : "Alt";

/** The key that switches to each tool (issues #66, #24), by `KeyboardEvent.code`, and how it is shown. */
export const TOOL_SHORTCUTS: Record<ToolKind, { code: string; label: string }> = {
  brush: { code: "KeyB", label: "B" },
  line: { code: "KeyT", label: "T" },
  ellipse: { code: "KeyC", label: "C" },
  bucket: { code: "KeyG", label: "G" },
  select: { code: "KeyV", label: "V" },
};

export interface ShortcutEntry {
  /** Each a key or combination as shown, e.g. "W A S D" or "⌘ + Z"; alternatives are listed separately. */
  keys: string[];
  action: string;
}

export interface ShortcutGroup {
  title: string;
  entries: ShortcutEntry[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    // hooks/useCanvasNavigationKeys.ts, components/Canvas.tsx (pan, wheel)
    title: "view",
    entries: [
      { keys: ["W A S D"], action: "scroll (hold)" },
      { keys: ["Q", "E"], action: "zoom out / in (around the pointer when it is over the canvas)" },
      { keys: [`${MOD_LABEL} + wheel`], action: "zoom around the pointer" },
      { keys: ["Space + drag", "middle-button drag"], action: "move the view" },
      { keys: ["Z"], action: "center the picture in the view" },
    ],
  },
  {
    // hooks/useToolKeys.ts, from TOOL_SHORTCUTS
    title: "tools",
    entries: [
      ...(Object.entries(TOOL_SHORTCUTS) as [ToolKind, { label: string }][]).map(([kind, { label }]) => ({
        keys: [label],
        action: kind,
      })),
      { keys: ["R", "F"], action: "brush size up / down" },
    ],
  },
  {
    // hooks/usePaletteKeys.ts, components/Canvas.tsx (eyedropper)
    title: "color",
    entries: [
      { keys: ["1 – 9"], action: "palette color 1 – 9" },
      { keys: ["0"], action: "transparent" },
      { keys: ["X"], action: "switch between the color and transparent (eraser)" },
      { keys: [`${ALT_LABEL} + click`], action: "pick the color under the pointer" },
    ],
  },
  {
    // hooks/useSelectionShortcuts.ts
    title: "selection",
    entries: [
      { keys: [`${MOD_LABEL} + A`], action: "select all" },
      { keys: [`${MOD_LABEL} + C`], action: "copy the selected cells" },
      { keys: [`${MOD_LABEL} + X`], action: "cut the selected cells" },
      { keys: [`${MOD_LABEL} + V`], action: "paste (floats until put down)" },
      { keys: ["arrows", "Shift + arrows"], action: "move the selected cells by 1 / 8" },
      { keys: ["Enter"], action: "put moved cells down" },
      { keys: ["Esc"], action: "cancel the move, or deselect" },
      { keys: ["Delete", "Backspace"], action: "clear the selected cells" },
    ],
  },
  {
    // components/UndoRedoControls.tsx, components/ShortcutHelpDialog.tsx
    title: "general",
    entries: [
      { keys: [`${MOD_LABEL} + Z`], action: "undo" },
      { keys: [`${MOD_LABEL} + Shift + Z`], action: "redo" },
      { keys: ["?"], action: "this list" },
    ],
  },
];
