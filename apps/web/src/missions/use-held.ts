import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { heldOrder, type CardOrder } from "./arrange";

/**
 * Keeps the cards where they are while the pointer is on them, or while something of theirs is open.
 * `let go` moves them at once, and follows one of them.
 */
export function useHeld(
  now: CardOrder,
  isOpen: boolean,
  list: RefObject<HTMLElement | null>,
  follow: (wanted: { key: string; control: string }) => HTMLElement | undefined,
) {
  const [held, hold] = useState<CardOrder>();
  const [isHovered, setHovered] = useState(false);
  const isHeld = isHovered || isOpen;
  if (isHeld && !held) hold(now);
  if (!isHeld && held) hold(undefined);

  const isBusy = useRef(isOpen);
  useLayoutEffect(() => {
    isBusy.current = isOpen;
  });
  useEffect(() => {
    if (!isHovered) return;
    const leave = () => {
      if (!isBusy.current) setHovered(false);
    };
    const onMove = (event: PointerEvent) => {
      if (!list.current?.contains(event.target as Node)) leave();
    };
    window.addEventListener("pointermove", onMove);
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", leave);
    };
  }, [isHovered, list]);

  const wanted = useRef<{ key: string; control: string }>(undefined);
  const order = held ? heldOrder(held, now) : now;
  const shape = JSON.stringify(order);
  useLayoutEffect(() => {
    if (!wanted.current) return;
    const element = follow(wanted.current);
    wanted.current = undefined;
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only a new order moves a card.
  }, [shape]);

  return {
    order,
    letGo: (key: string, control: string) => {
      wanted.current = { key, control };
      setHovered(false);
    },
    onPointerMove: (event: { pointerType: string }) => {
      if (event.pointerType !== "touch" && !isHovered) setHovered(true);
    },
  };
}
