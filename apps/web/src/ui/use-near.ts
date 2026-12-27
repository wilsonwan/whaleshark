import { useEffect, useRef, useState } from "react";
import { useScrollRoot } from "./keep-in-place";
/** Tracks proximity within one screen, stopping at the first intersection by default. */
export function useNear<Element extends HTMLElement = HTMLSpanElement>(
  mode: "once" | "continuous" = "once",
) {
  const place = useRef<Element>(null);
  const root = useScrollRoot();
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  const done = near && mode === "once";
  useEffect(() => {
    if (done || !place.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting ?? false),
      { root, rootMargin: "100% 0px" },
    );
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [done, root]);
  return { place, near };
}
