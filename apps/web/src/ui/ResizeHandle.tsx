import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { cx } from "./classes";
import { clamp, handleStep } from "./size";

export interface ResizeHandleProps {
  label: string;
  /** The orientation of the gap the handle fills. */
  orientation: "vertical" | "horizontal";
  /** The side of the pane it resizes. At a leading edge it fills the gap in front of the sheet. */
  edge?: "leading" | "trailing";
  value: number;
  min: number;
  max: number;
  /**
    Called with the new size as it changes. `done` is true when a drag or key press ends,
    which is when the size is stored.
  */
  onResize: (value: number, done: boolean) => void;
  onReset: () => void;
}

const back: Record<string, boolean> = { ArrowLeft: true, ArrowUp: true };
const keys = {
  vertical: ["ArrowLeft", "ArrowRight"],
  horizontal: ["ArrowUp", "ArrowDown"],
} as const;

export function ResizeHandle({
  label,
  orientation,
  edge = "leading",
  value,
  min,
  max,
  onResize,
  onReset,
}: ResizeHandleProps) {
  const latest = useRef({ min, max, onResize });
  useLayoutEffect(() => {
    latest.current = { min, max, onResize };
  });
  const drag = useRef<{
    pointer: number;
    start: number;
    size: number;
    last: number;
    moved: boolean;
  } | null>(null);
  const direction = edge === "trailing" ? 1 : -1;
  const vertical = orientation === "vertical";
  const position = (event: PointerEvent) => (vertical ? event.clientX : event.clientY);

  useEffect(
    () => () => {
      if (!drag.current) return;
      drag.current = null;
      delete document.documentElement.dataset.resizing;
    },
    [],
  );

  function end() {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    delete document.documentElement.dataset.resizing;
    if (current.moved) latest.current.onResize(current.last, true);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      start: position(event),
      size: value,
      last: value,
      moved: false,
    };
    document.documentElement.dataset.resizing = orientation;
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const { min: low, max: high } = latest.current;
    const next = clamp(current.size + direction * (position(event) - current.start), low, high);
    if (next === current.last) return;
    current.last = next;
    current.moved = true;
    latest.current.onResize(next, false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey)
      return;
    if (!(keys[orientation] as readonly string[]).includes(event.key)) return;
    event.preventDefault();
    const delta = back[event.key] ? -handleStep : handleStep;
    const next = clamp(value + direction * delta, min, max);
    if (next !== value) onResize(next, true);
  }

  return (
    <div className={cx("relative z-10 shrink-0", vertical ? "w-0" : "h-0")}>
      <div
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-orientation={orientation}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={Math.max(min, max)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onDoubleClick={onReset}
        onKeyDown={onKeyDown}
        className={cx(
          "absolute touch-none outline-offset-0",
          vertical ? "inset-y-0 w-2 cursor-col-resize" : "inset-x-0 h-2 cursor-row-resize",
          edge === "leading" ? (vertical ? "left-0" : "top-0") : vertical ? "-left-1" : "-top-1",
        )}
      />
    </div>
  );
}
