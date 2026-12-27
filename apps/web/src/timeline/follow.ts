/*
  Only the user's own scrolling stops following.
  Content that grows never does.
*/

/** Within this distance of the end, the user's scrolling starts following again. */
export const followDistance = 48;

export type FollowInput =
  | { kind: "grow" }
  /** The user began to scroll towards the start: with the wheel, the scrollbar, a touch or a key. */
  | { kind: "user-away" }
  /** The user scrolled: with the wheel, the scrollbar, a touch or a key. */
  | { kind: "user-scroll"; previousTop: number; top: number; distanceFromEnd: number }
  | { kind: "jump" };

export function nextFollowing(following: boolean, input: FollowInput): boolean {
  switch (input.kind) {
    case "grow":
      return following;
    case "jump":
      return true;
    case "user-away":
      return false;
    case "user-scroll":
      if (input.top < input.previousTop) return false;
      return following || input.distanceFromEnd <= followDistance;
  }
}

export function distanceFromEnd(scroller: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}) {
  return Math.max(0, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
}

const writingIn = (target: EventTarget | null) =>
  target instanceof Element && target.closest("input, textarea, [role=radio]") !== null;

const awayKeys = new Set(["ArrowUp", "PageUp", "Home"]);
const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export function watchScrollIntent(
  element: HTMLElement,
  towardEnd: () => void,
  away?: () => void,
  intend?: () => void,
) {
  let touchY = 0;
  const onWheel = (event: WheelEvent) => {
    intend?.();
    if (event.deltaY < 0) away?.();
    else if (event.deltaY > 0) towardEnd();
  };
  const onKey = (event: KeyboardEvent) => {
    if (!scrollKeys.has(event.key) || writingIn(event.target)) return;
    intend?.();
    if (awayKeys.has(event.key) || (event.key === " " && event.shiftKey)) away?.();
    else towardEnd();
  };
  const onTouchStart = (event: TouchEvent) => {
    touchY = event.touches[0]?.clientY ?? 0;
    intend?.();
  };
  const onTouchMove = (event: TouchEvent) => {
    intend?.();
    const y = event.touches[0]?.clientY ?? touchY;
    if (y > touchY) away?.();
    else if (y < touchY) towardEnd();
    touchY = y;
  };
  element.addEventListener("wheel", onWheel, { passive: true });
  element.addEventListener("keydown", onKey);
  element.addEventListener("touchstart", onTouchStart, { passive: true });
  element.addEventListener("touchmove", onTouchMove, { passive: true });
  return () => {
    element.removeEventListener("wheel", onWheel);
    element.removeEventListener("keydown", onKey);
    element.removeEventListener("touchstart", onTouchStart);
    element.removeEventListener("touchmove", onTouchMove);
  };
}
