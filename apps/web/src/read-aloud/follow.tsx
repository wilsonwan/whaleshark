import { useEffect, useLayoutEffect, type RefObject } from "react";
import { usePlayerState, useReadAloud } from "./context";
import { pointedWord, wordRange } from "./positions";

const awayKeys = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "]);

function answer(element: HTMLElement, item: string) {
  return [...element.querySelectorAll<HTMLElement>("article[data-item]")].find(
    (candidate) => candidate.dataset.item === item,
  );
}

function highlight(name: string, range?: Range) {
  if (!range || typeof Highlight === "undefined" || !globalThis.CSS?.highlights) return;
  const mark = new Highlight(range);
  CSS.highlights.set(name, mark);
  return () => {
    if (CSS.highlights.get(name) === mark) CSS.highlights.delete(name);
  };
}

function reveal(element: HTMLElement, block: HTMLElement, range?: Range) {
  const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const behavior = reduced ? "instant" : "smooth";
  const rect = range?.getBoundingClientRect?.();
  if (!rect || !element.scrollBy) {
    block.scrollIntoView?.({ block: "center", behavior });
    return;
  }
  const view = element.getBoundingClientRect();
  if (rect.top < view.top || rect.bottom > view.bottom) {
    element.scrollBy({ top: (rect.top + rect.bottom - view.top - view.bottom) / 2, behavior });
  }
}

export function ReadingFollower({
  scroller,
  session,
  leaveEnd,
}: {
  scroller: RefObject<HTMLElement | null>;
  session: string;
  /** Stops the conversation keeping its end in view, which would pull the view away. */
  leaveEnd: () => void;
}) {
  const state = usePlayerState();
  const player = useReadAloud()?.player;
  const item =
    state?.status !== "idle" && state?.target?.session === session ? state.target.item : null;
  const leaf = state?.leaf;
  const started = leaf != null;
  const word = state?.word;
  const following = state?.following;

  useEffect(() => {
    const element = scroller.current;
    if (!element || item === null || !player) return;
    const away = () => player.follow(false);
    const onKey = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        (event.target.closest("input,textarea,select,[contenteditable]") ||
          (event.key === " " && event.target.closest("button,[role=button]")))
      )
        return;
      if (awayKeys.has(event.key)) away();
    };
    let down: PointerEvent | undefined;
    let dragged = false;
    const press = (event: PointerEvent) => {
      down = event;
      dragged = false;
      if (event.target === element && event.offsetX >= element.clientWidth) away();
    };
    const pointed = (event: MouseEvent) => {
      const current = player.current();
      const article = answer(element, item);
      if (!started || !article || !current || current.target.item !== item) return;
      return pointedWord(article, current.units, event);
    };
    let clear: (() => void) | undefined;
    const move = (event: PointerEvent) => {
      clear?.();
      if (
        down &&
        event.buttons &&
        Math.hypot(down.clientX - event.clientX, down.clientY - event.clientY) > 3
      )
        dragged = true;
      if (!event.buttons) clear = highlight("reading-pointer", pointed(event)?.range);
    };
    const leave = () => clear?.();
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || dragged || document.getSelection()?.isCollapsed === false)
        return;
      const picked = pointed(event);
      if (picked) {
        leave();
        player.jump(picked.start);
      }
    };
    element.addEventListener("wheel", away, { passive: true });
    element.addEventListener("touchmove", away, { passive: true });
    element.addEventListener("keydown", onKey);
    element.addEventListener("pointerdown", press);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("click", click);
    return () => {
      leave();
      element.removeEventListener("wheel", away);
      element.removeEventListener("touchmove", away);
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("pointerdown", press);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("click", click);
    };
  }, [scroller, item, player, started]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || item === null || leaf == null) return;
    const block = answer(element, item)?.querySelectorAll<HTMLElement>("[data-body] [data-leaf]")[
      leaf
    ];
    if (!block) return;
    block.setAttribute("data-reading", "");
    const range = word ? wordRange(block, word) : undefined;
    const clear = highlight("spoken-word", range);
    if (following) {
      leaveEnd();
      reveal(element, block, range);
    }
    return () => {
      clear?.();
      block.removeAttribute("data-reading");
    };
  }, [scroller, item, leaf, word, following, leaveEnd]);

  return null;
}
