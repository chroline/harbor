import { useState } from "react";
import { pixelsToRem } from "@/lib/units";
import { ResizeGrip } from "./ui/resizable";

/** One arrow press. Shift moves a larger step. */
const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

/**
 * Kobra grip used by both sidebars. A press that never moves leaves the width
 * alone. Arrow keys follow the divider: the key that points at the column
 * narrows or widens it the way dragging the divider that direction would.
 */
export function ColumnResizeHandle({
  label,
  width,
  setWidth,
  active,
  setActive,
  edge,
  min,
  max,
  onResizing,
  className,
}: {
  /** Names the column this divider sizes, e.g. "Resize chat sidebar". */
  label: string;
  width: number;
  setWidth: (next: string) => void;
  active: boolean;
  setActive: (next: boolean) => void;
  /** `start` grows to the right (left sidebar). `end` grows to the left. */
  edge: "start" | "end";
  min: number;
  max: number | (() => number);
  onResizing?: (resizing: boolean) => void;
  className?: string;
}) {
  const [focused, setFocused] = useState(false);
  const limit = () => (typeof max === "function" ? max() : max);
  return (
    <div
      className={className}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={Math.round(limit())}
      tabIndex={0}
      onFocus={(event) => setFocused(event.currentTarget.matches(":focus-visible"))}
      onBlur={() => setFocused(false)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
        const grow = edge === "end" ? "ArrowLeft" : "ArrowRight";
        const shrink = edge === "end" ? "ArrowRight" : "ArrowLeft";
        const next =
          event.key === grow
            ? width + step
            : event.key === shrink
              ? width - step
              : event.key === "Home"
                ? min
                : event.key === "End"
                  ? limit()
                  : null;
        if (next === null) return;
        // Focus that arrived by pointer or script is being used by keyboard now.
        setFocused(true);
        event.preventDefault();
        setWidth(pixelsToRem(Math.max(min, Math.min(limit(), next))));
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const handle = event.currentTarget;
        const startX = event.clientX;
        const startWidth = width;
        // The browser starts a text selection on this press, and the
        // data-resizing style only arrives after React re-renders. Block it now.
        event.preventDefault();
        window.getSelection()?.removeAllRanges();
        const blockSelect = (select: Event) => select.preventDefault();
        const body = document.body.style;
        const previousSelect = body.userSelect;
        const previousWebkitSelect = body.getPropertyValue("-webkit-user-select");
        const previousCursor = body.cursor;
        body.userSelect = "none";
        body.setProperty("-webkit-user-select", "none");
        body.cursor = "col-resize";
        handle.setPointerCapture?.(event.pointerId);
        handle.dataset.separator = "active";
        setActive(true);
        onResizing?.(true);
        const move = (pointer: PointerEvent) => {
          const delta = edge === "end" ? startX - pointer.clientX : pointer.clientX - startX;
          const next = Math.max(min, Math.min(limit(), startWidth + delta));
          setWidth(pixelsToRem(next));
        };
        const up = () => {
          handle.dataset.separator = "inactive";
          setActive(false);
          onResizing?.(false);
          body.userSelect = previousSelect;
          body.setProperty("-webkit-user-select", previousWebkitSelect);
          body.cursor = previousCursor;
          document.removeEventListener("selectstart", blockSelect);
          document.removeEventListener("pointermove", move, true);
          document.removeEventListener("pointerup", up, true);
          document.removeEventListener("pointercancel", up, true);
        };
        document.addEventListener("selectstart", blockSelect);
        document.addEventListener("pointermove", move, true);
        document.addEventListener("pointerup", up, true);
        document.addEventListener("pointercancel", up, true);
      }}
    >
      <ResizeGrip active={active} focused={focused} className="pointer-events-none absolute inset-0" />
    </div>
  );
}
