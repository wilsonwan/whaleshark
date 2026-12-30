import { useEffect, useRef, useState, type RefObject } from "react";
import type { ListTarget } from "./list-actions";
import type { QuickAction } from "./selection";

export interface ActionRange {
  action: QuickAction;
  ids: ReadonlySet<string>;
  targets: readonly ListTarget[];
}

type RangeFrom = (end: string) => ActionRange | undefined;

export function useActionDrag(
  root: RefObject<HTMLElement | null>,
  start: (action: QuickAction, ids: string[], first: string) => RangeFrom | undefined,
  apply: (range: ActionRange) => void,
) {
  const [preview, setPreview] = useState<ActionRange>();
  const latest = useRef({ start, apply });
  latest.current = { start, apply };
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let gesture:
      | {
          pointer: number;
          button: HTMLButtonElement;
          list: HTMLUListElement;
          rangeFrom: RangeFrom;
          range?: ActionRange;
          end: string;
        }
      | undefined;
    let suppress = false;

    function clear() {
      if (!gesture) return;
      const { button, pointer } = gesture;
      gesture = undefined;
      setPreview(undefined);
      if (button.hasPointerCapture?.(pointer)) button.releasePointerCapture(pointer);
    }
    function cancel() {
      if (gesture) suppress = true;
      clear();
    }
    function press(event: PointerEvent) {
      suppress = false;
      if (gesture) {
        cancel();
        return;
      }
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>("button[data-quick]");
      if (!button || button.disabled || !element?.contains(button)) return;
      const action = button.dataset.quick;
      if (action !== "archive" && action !== "unarchive" && action !== "wake") return;
      const list = button.closest("ul");
      const first = button.closest<HTMLElement>("[data-row-item]")?.dataset.session;
      if (!list || !first) return;
      const ids = Array.from(
        list.querySelectorAll<HTMLElement>("[data-row-item]"),
        (row) => row.dataset.session!,
      );
      const rangeFrom = latest.current.start(action, ids, first);
      if (!rangeFrom) return;
      gesture = { pointer: event.pointerId, button, list, end: first, rangeFrom };
      try {
        button.setPointerCapture?.(event.pointerId);
      } catch {
        cancel();
      }
    }
    function point(event: PointerEvent) {
      if (typeof document.elementFromPoint === "function")
        return document.elementFromPoint(event.clientX, event.clientY);
      return event.target instanceof Element ? event.target : null;
    }
    function move(event: PointerEvent) {
      if (!gesture || gesture.pointer !== event.pointerId) return;
      if (!(event.buttons & 1) || !gesture.button.isConnected) return cancel();
      const hit = point(event);
      if (!hit || hit.closest("ul") !== gesture.list) return;
      const end = hit.closest<HTMLElement>("[data-row-item]")?.dataset.session;
      if (!end || end === gesture.end) return;
      gesture.end = end;
      gesture.range = gesture.rangeFrom(end);
      if (!gesture.range) return cancel();
      setPreview(gesture.range);
    }
    function release(event: PointerEvent) {
      if (!gesture || gesture.pointer !== event.pointerId) return;
      const { button, list, range } = gesture;
      const hit = point(event);
      if (!button.isConnected || !hit || hit.closest("ul") !== list) return cancel();
      if (!range) {
        if (!button.contains(hit) || !gesture.rangeFrom(gesture.end)?.ids.has(gesture.end))
          return cancel();
        clear();
        return;
      }
      cancel();
      if (range.targets.length) latest.current.apply(range);
    }
    function lost(event: PointerEvent) {
      if (gesture?.pointer === event.pointerId) cancel();
    }
    function key(event: KeyboardEvent) {
      if (event.key === "Escape" && gesture) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      } else if (event.key === "Enter" || event.key === " ") suppress = false;
    }
    function click(event: MouseEvent) {
      if (!suppress || !(event.target instanceof Node) || !element?.contains(event.target)) return;
      suppress = false;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", lost, true);
    window.addEventListener("lostpointercapture", lost, true);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    window.addEventListener("keydown", key, true);
    window.addEventListener("click", click, true);
    return () => {
      clear();
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", lost, true);
      window.removeEventListener("lostpointercapture", lost, true);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("click", click, true);
    };
  }, [root]);
  return preview;
}
