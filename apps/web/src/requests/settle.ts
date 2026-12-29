import { type RefObject, useLayoutEffect, useRef } from "react";

/** How long something has to be in sight before a press may answer it, in milliseconds. */
export const settleTime = 600;

/** When what `key` stands for came on the page, by the clock of `performance.now`. */
export function useShownAt(key: string | boolean): RefObject<number> {
  const at = useRef(0);
  useLayoutEffect(() => {
    at.current = performance.now();
  }, [key]);
  return at;
}

export const hasSettled = (at: number) => performance.now() - at >= settleTime;
