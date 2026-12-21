import { type Dispatch, type SetStateAction, useEffect } from "react";
import { type PaintTool, type ToolKind, usesBrush } from "../components/Canvas";
import { BRUSH_SIZE_PRESETS, stepPreset } from "../limits";
import { isShortcutKeyEvent } from "../shortcutKeys";
import { TOOL_SHORTCUTS } from "../shortcuts";

/** TOOL_SHORTCUTS turned around: `KeyboardEvent.code` to the tool it selects. */
const TOOL_KEYS = new Map<string, ToolKind>(
  (Object.entries(TOOL_SHORTCUTS) as [ToolKind, { code: string }][]).map(([kind, { code }]) => [code, kind]),
);

/**
 * Tool shortcuts (issue #66): the left-hand keys in TOOL_SHORTCUTS (B / T / C
 * / G / V for brush / line / ellipse / bucket / select), and R / F to step
 * the brush size one BRUSH_SIZE_PRESETS step up / down - next to Q / E, which
 * do the same for the zoom.
 */
export function useToolKeys(setTool: Dispatch<SetStateAction<PaintTool>>) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!isShortcutKeyEvent(e)) return;

      const kind = TOOL_KEYS.get(e.code);
      if (kind) {
        e.preventDefault();
        setTool((t) => (t.kind === kind ? t : { ...t, kind }));
        return;
      }

      if (e.code === "KeyR" || e.code === "KeyF") {
        e.preventDefault();
        // A held key would race through every preset; one press is one step.
        if (e.repeat) return;
        const direction = e.code === "KeyR" ? 1 : -1;
        // Like the size control, which is disabled for tools without a brush.
        setTool((t) => (usesBrush(t.kind) ? { ...t, size: stepPreset(BRUSH_SIZE_PRESETS, t.size, direction) } : t));
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [setTool]);
}
