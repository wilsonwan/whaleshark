import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { clamp, handleStep } from "../layout/layout";
import { cx } from "../ui/classes";

export interface ResizeHandleProps {
  label: string;
  /** The orientation of the line the handle sits on. */
  orientation: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  /**
    Called with the new size as it changes. `done` is true when a drag or key press ends,
    which is when the size is stored.
  */
  onResize: (value: number, done: boolean) => void;
  /** Resets the pane to its default size. */
  onReset: () => void;
}

const back: Record<string, boolean> = { ArrowLeft: true, ArrowUp: true };
const keys = {
  vertical: ["ArrowLeft", "ArrowRight"],
  horizontal: ["ArrowUp", "ArrowDown"],
} as const;

/**
  The drag handle on a pane's leading edge: the tools pane's left edge or the bottom
  pane's top edge. Moving it back, left or up, makes the pane larger.
*/
export function ResizeHandle({
  label,
  orientation,
  value,
  min,
  max,
  onResize,
  onReset,
}: ResizeHandleProps) {
  // The limits can change during a drag, when the window is resized. The drag reads the latest.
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
  const vertical = orientation === "vertical";
  const position = (event: PointerEvent) => (vertical ? event.clientX : event.clientY);

  // A pane hidden during a drag unmounts its handle. The drag ends with it.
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
    // A press that never changed the size stores nothing, so the stored size is kept even
    // while the window shows it clamped.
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
    const next = clamp(current.size + current.start - position(event), low, high);
    if (next === current.last) return;
    current.last = next;
    current.moved = true;
    latest.current.onResize(next, false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!(keys[orientation] as readonly string[]).includes(event.key)) return;
    event.preventDefault();
    const next = clamp(value + (back[event.key] ? handleStep : -handleStep), min, max);
    onResize(next, true);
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
          vertical
            ? "inset-y-0 -left-[3px] w-[6px] cursor-col-resize"
            : "inset-x-0 -top-[3px] h-[6px] cursor-row-resize",
        )}
      />
    </div>
  );
}
