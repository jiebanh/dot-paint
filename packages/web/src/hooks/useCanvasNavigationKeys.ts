import { type Dispatch, type RefObject, type SetStateAction, useEffect } from "react";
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

/** Input types that take no typed text, so a letter key pressed while one has focus is still ours. */
const NON_TEXT_INPUT_TYPES = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"]);

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable;
}

function isModalOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

/**
 * Mouse-assist keys (issue #24): W/A/S/D scroll the canvas viewport while
 * held, Q/E zoom out/in one preset. Listens on window, so they work wherever
 * focus is, except in a text field or while a dialog is open.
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
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (isTextEntryTarget(e.target) || isModalOpen()) return;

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
