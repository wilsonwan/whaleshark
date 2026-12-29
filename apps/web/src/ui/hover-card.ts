import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** How long the pointer or the focus rests on a row before its card opens, in milliseconds. */
export const cardDelay = 500;
/** How long after a card closed the next one opens at once, in milliseconds. */
const warmFor = 300;
/** How long the pointer may be on neither the row nor the card, in milliseconds. */
const leaveDelay = 120;

const covering = '[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"]';

export interface ShownCard {
  id: string;
  anchor: HTMLElement;
}

const rowAt = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-card]") : null;

const isButtonOfCard = (target: EventTarget | null) =>
  target instanceof Element && target.closest("[data-hover-card] button") !== null;

/**
  Which row of the list shows its card, by the row's `data-card`. It opens after a rest on a row, or at once from another row's
  card, and closes on a scroll, a key, a press, and when anything opens above the page.
*/
export function useHoverCard(list: RefObject<HTMLElement | null>) {
  const [shown, setShown] = useState<ShownCard | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const open = useRef(false);
  const closedAt = useRef(-Infinity);
  const row = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    clearTimeout(timer.current);
    if (open.current) closedAt.current = performance.now();
    open.current = false;
    setShown(null);
  }, []);
  const show = useCallback((anchor: HTMLElement) => {
    if (!anchor.isConnected || document.querySelector(covering)) return;
    open.current = true;
    setShown({ id: anchor.dataset.card!, anchor });
  }, []);
  const rest = useCallback(
    (anchor: HTMLElement) => {
      clearTimeout(timer.current);
      const warm = open.current || performance.now() - closedAt.current < warmFor;
      if (warm) show(anchor);
      else timer.current = setTimeout(() => show(anchor), cardDelay);
    },
    [show],
  );
  const leave = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, leaveDelay);
  }, [close]);
  const stay = useCallback(() => clearTimeout(timer.current), []);

  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const over = (event: PointerEvent) => {
      const next = rowAt(event.target);
      if (next === row.current) return;
      row.current = next;
      if (!next) leave();
      else if (event.pointerType !== "touch" && event.buttons === 0) rest(next);
    };
    const out = () => {
      row.current = null;
      leave();
    };
    const focus = (event: FocusEvent) => {
      const next = rowAt(event.target);
      if (next && event.target instanceof HTMLElement && event.target.matches(":focus-visible"))
        rest(next);
    };
    const press = (event?: Event) => {
      if (event?.type === "pointerdown" && isButtonOfCard(event.target)) return;
      close();
      closedAt.current = -Infinity;
    };
    element.addEventListener("pointerover", over);
    element.addEventListener("pointerleave", out);
    element.addEventListener("focusin", focus);
    element.addEventListener("focusout", press);
    const scroll = () => {
      if (open.current) press();
    };
    const always = { capture: true, passive: true };
    element.addEventListener("scroll", scroll, always);
    for (const kind of ["keydown", "pointerdown", "dragstart", "blur"])
      window.addEventListener(kind, press, always);
    return () => {
      clearTimeout(timer.current);
      element.removeEventListener("pointerover", over);
      element.removeEventListener("pointerleave", out);
      element.removeEventListener("focusin", focus);
      element.removeEventListener("focusout", press);
      element.removeEventListener("scroll", scroll, always);
      for (const kind of ["keydown", "pointerdown", "dragstart", "blur"])
        window.removeEventListener(kind, press, always);
    };
  }, [list, rest, leave, close]);

  useEffect(() => {
    if (!shown) return;
    const watch = new MutationObserver(() => {
      if (!shown.anchor.isConnected || document.querySelector(covering)) close();
    });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [shown, close]);

  return { shown, stay, leave, close };
}
