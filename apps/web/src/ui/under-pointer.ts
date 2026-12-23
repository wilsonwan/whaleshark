import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";

interface Held {
  button: HTMLElement;
  /** Where the pointer is in the window, in the screen's own pixels, which a zoom leaves alone. */
  x: number;
  y: number;
  /** Where the pointer is in the button, as parts of its size. */
  across: number;
  down: number;
}

/**
 * Keeps a pressed button of `root` under the pointer while the page changes size around it. From
 * `hold` until the pointer leaves, `root` has to be a manual popover, which nothing clips, and
 * `place` is the size of the gap it leaves.
 */
export function useUnderPointer(root: RefObject<HTMLElement | null>) {
  const held = useRef<Held>(undefined);
  const [place, setPlace] = useState<{ width: number; height: number }>();

  const release = useCallback(() => {
    held.current = undefined;
    setPlace(undefined);
    if (root.current) Object.assign(root.current.style, { left: "", top: "" });
  }, [root]);

  const follow = useCallback(() => {
    if (!held.current || !root.current) return;
    const { button, x, y, across, down } = held.current;
    const outer = root.current.getBoundingClientRect();
    const inner = button.getBoundingClientRect();
    const left = x / devicePixelRatio - (inner.left - outer.left) - across * inner.width;
    const top = y / devicePixelRatio - (inner.top - outer.top) - down * inner.height;
    Object.assign(root.current.style, { left: `${left}px`, top: `${top}px` });
  }, [root]);

  const hold = (event: MouseEvent<HTMLElement>) => {
    const byMouse = event.detail > 0 && (event.nativeEvent as PointerEvent).pointerType !== "touch";
    if (!byMouse || !root.current?.showPopover) return;
    const button = event.currentTarget;
    const { left, top, width, height } = button.getBoundingClientRect();
    held.current = {
      button,
      x: event.clientX * devicePixelRatio,
      y: event.clientY * devicePixelRatio,
      across: (event.clientX - left) / width,
      down: (event.clientY - top) / height,
    };
    const size = root.current.getBoundingClientRect();
    setPlace((before) => before ?? { width: size.width, height: size.height });
  };

  const pinned = !!place;
  useLayoutEffect(() => {
    if (pinned) root.current?.showPopover();
  }, [pinned, root]);
  useLayoutEffect(follow);
  useEffect(() => {
    if (!pinned) return;
    const leave = (event: PointerEvent) => {
      const box = root.current?.getBoundingClientRect();
      const inside =
        box &&
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom;
      if (!inside) release();
    };
    addEventListener("resize", follow);
    addEventListener("pointermove", leave);
    addEventListener("pointerdown", leave, true);
    addEventListener("wheel", release);
    return () => {
      removeEventListener("resize", follow);
      removeEventListener("pointermove", leave);
      removeEventListener("pointerdown", leave, true);
      removeEventListener("wheel", release);
    };
  }, [pinned, root, follow, release]);

  return { place, hold, release };
}
