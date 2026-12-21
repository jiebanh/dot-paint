import { TRANSPARENT_INDEX } from "@dot-paint/core";
import { useEffect, useRef } from "react";
import { isShortcutKeyEvent } from "../shortcutKeys";

/**
 * Digit1..Digit9 and Numpad1..Numpad9 to palette indices 1-9, Digit0/Numpad0
 * to transparent. By `code`, like the other single-key shortcuts, so the
 * digits work with a Japanese IME on (where `key` would be "Process").
 */
function paletteIndexForCode(code: string): number | null {
  const match = /^(?:Digit|Numpad)(\d)$/.exec(code);
  return match ? Number(match[1]) : null;
}

/**
 * Palette shortcuts (issue #65): 1-9 select palette indices 1-9 (ignored past
 * the end of a shorter palette), 0 selects transparent, and X switches
 * between the current color and transparent - back to the color that was in
 * use before, so it works as an eraser toggle.
 */
export function usePaletteKeys(paletteIndex: number, paletteLength: number, onSelect: (paletteIndex: number) => void) {
  // The color X switches back to: the last non-transparent index in use,
  // whichever way it was picked (keys, swatches, eyedropper).
  const lastColorRef = useRef(paletteIndex === TRANSPARENT_INDEX ? 1 : paletteIndex);
  if (paletteIndex !== TRANSPARENT_INDEX) lastColorRef.current = paletteIndex;

  // Read through refs so the listener is registered once, not on every color change.
  const latest = useRef({ paletteIndex, paletteLength, onSelect });
  latest.current = { paletteIndex, paletteLength, onSelect };

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!isShortcutKeyEvent(e)) return;
      const { paletteIndex, paletteLength, onSelect } = latest.current;

      const digit = paletteIndexForCode(e.code);
      if (digit !== null) {
        e.preventDefault();
        if (digit < paletteLength) onSelect(digit);
        return;
      }

      if (e.code === "KeyX") {
        e.preventDefault();
        if (e.repeat) return;
        if (paletteIndex !== TRANSPARENT_INDEX) {
          onSelect(TRANSPARENT_INDEX);
        } else {
          // The remembered color may be gone (a shorter theme applied since).
          onSelect(lastColorRef.current < paletteLength ? lastColorRef.current : 1);
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
