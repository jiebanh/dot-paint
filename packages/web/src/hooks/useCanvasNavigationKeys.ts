import { type Dispatch, type RefObject, type SetStateAction, useEffect } from "react";
import { isShortcutKeyEvent } from "../shortcutKeys";
import { stepZoom } from "../zoom";

/** How fast a held W/A/S/D key scrolls the canvas viewport. */
const SCROLL_SPEED_PX_PER_SEC = 720;

/** Longest frame gap counted toward one scroll step, so a stalled frame doesn't jump the view. */
const MAX_FRAME_SECONDS = 0.05;

/**
 * Matched by `KeyboardEvent.code` (the physical key), not `key`: the keys are
 * chosen for where they sit on the keyboard, and `code` stays the same with a
 * non-QWERTY layout or a Japanese IME on, where `key` would not.
 */
const SCROLL_DIRECTIONS = new Map<string, readonly [number, number]>([
  ["KeyW", [0, -1]],
  ["KeyA", [-1, 0]],
  ["KeyS", [0, 1]],
  ["KeyD", [1, 0]],
]);

/**
 * Scrolls the viewport so the picture's center is at the viewport's center,
 * keeping the zoom (issue #69). Canvas centers the picture inside its
 * scrolled content (the same scroll margin on every side), so the picture's
 * center is the middle of the scroll range - no need to know the viewport,
 * margin or canvas size. When nothing scrolls the range is 0 and this does
 * nothing, as the picture is already centered then.
 */
export function centerViewport(el: HTMLElement): void {
  el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
}

/**
 * Mouse-assist keys (issue #24): W/A/S/D scroll the canvas viewport while
 * held, Q/E zoom out/in one preset, Z centers the picture (issue #69).
 * Listens on window, so they work wherever focus is, except in a text field
 * or while a dialog is open.
 */
export function useCanvasNavigationKeys(viewportRef: RefObject<HTMLElement>, setZoom: Dispatch<SetStateAction<number>>) {
  useEffect(() => {
    const held = new Set<string>();
    let frame = 0;
    let lastTime = 0;

    function tick(now: number) {
      const seconds = Math.min((now - lastTime) / 1000, MAX_FRAME_SECONDS);
      lastTime = now;
      let dx = 0;
      let dy = 0;
      for (const code of held) {
        const [x, y] = SCROLL_DIRECTIONS.get(code) ?? [0, 0];
        dx += x;
        dy += y;
      }
      const distance = SCROLL_SPEED_PX_PER_SEC * seconds;
      viewportRef.current?.scrollBy(dx * distance, dy * distance);
      frame = held.size > 0 ? requestAnimationFrame(tick) : 0;
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (!isShortcutKeyEvent(e)) return;

      if (SCROLL_DIRECTIONS.has(e.code)) {
        e.preventDefault();
        held.add(e.code);
        if (frame === 0) {
          lastTime = performance.now();
          frame = requestAnimationFrame(tick);
        }
        return;
      }

      if (e.code === "KeyQ" || e.code === "KeyE") {
        e.preventDefault();
        // A held key would race through every preset in a blink; one press is one step.
        if (e.repeat) return;
        const direction = e.code === "KeyE" ? 1 : -1;
        setZoom((zoom) => stepZoom(zoom, direction));
        return;
      }

      if (e.code === "KeyZ") {
        e.preventDefault();
        if (viewportRef.current) centerViewport(viewportRef.current);
      }
    }

    // Not filtered like keydown: a key released after focus moved into a text
    // field must still stop the scroll.
    function handleKeyUp(e: KeyboardEvent) {
      held.delete(e.code);
    }

    // The keyup of a key held while the window loses focus never arrives.
    function handleBlur() {
      held.clear();
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
      cancelAnimationFrame(frame);
    };
  }, [viewportRef, setZoom]);
}
