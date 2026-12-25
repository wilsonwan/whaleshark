import { useEffect, useRef, useState } from "react";
import { useScrollRoot } from "./keep-in-place";
/** Whether the element was within a screen of what is in view. */
export function useNear<Element extends HTMLElement = HTMLSpanElement>() {
  const place = useRef<Element>(null);
  const root = useScrollRoot();
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !place.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNear(true);
      },
      { root, rootMargin: "100% 0px" },
    );
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [near, root]);
  return { place, near };
}
