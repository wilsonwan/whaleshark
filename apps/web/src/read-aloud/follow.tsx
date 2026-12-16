import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { usePlayerState } from "./context";

const reading = "data-reading";
const awayKeys = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "]);

/**
 * Marks the block being read in the conversation, and keeps it in view until the person scrolls
 * away. A new reading follows again.
 */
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
  const following = useRef(true);
  const item = state?.target?.session === session ? state.target.item : null;
  const leaf = state?.status === "idle" ? null : (state?.leaf ?? null);

  useEffect(() => {
    following.current = true;
  }, [item]);

  useEffect(() => {
    const element = scroller.current;
    if (!element || item === null) return;
    const away = () => {
      following.current = false;
    };
    const onKey = (event: KeyboardEvent) => {
      if (awayKeys.has(event.key)) away();
    };
    element.addEventListener("wheel", away, { passive: true });
    element.addEventListener("touchmove", away, { passive: true });
    element.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("wheel", away);
      element.removeEventListener("touchmove", away);
      element.removeEventListener("keydown", onKey);
    };
  }, [scroller, item]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || item === null || leaf === null) return;
    const article = [...element.querySelectorAll<HTMLElement>("[data-item]")].find(
      (candidate) => candidate.dataset.item === item,
    );
    const block = article?.querySelectorAll<HTMLElement>("[data-body] [data-leaf]")[leaf];
    if (!block) return;
    block.setAttribute(reading, "");
    if (following.current) {
      leaveEnd();
      const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      block.scrollIntoView?.({ block: "center", behavior: reduced ? "auto" : "smooth" });
    }
    return () => block.removeAttribute(reading);
  }, [scroller, item, leaf, leaveEnd]);

  return null;
}
