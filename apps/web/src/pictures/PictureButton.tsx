import { type ReactNode, useEffect, useRef, useState } from "react";
import { plainText } from "../git";
import { cx } from "../ui/classes";
import { useScrollRoot } from "../ui/keep-in-place";
import type { PictureRef } from "./store";
import { paperOf, usePicture } from "./use-picture";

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

/** A picture in a message, which opens it. It is read when it comes near what is in view. */
export function PictureButton({
  picture,
  label,
  ready = true,
  otherwise,
  classes,
  open,
}: {
  picture: PictureRef;
  label: string;
  /** Whether the server can have it yet. */
  ready?: boolean;
  /** Stands in its place when it cannot be shown. */
  otherwise: ReactNode;
  classes: { place: string; waiting: string; button: string; image: string };
  open: () => void;
}) {
  const { place, near } = useNear();
  const read = usePicture(picture, near && ready);
  const [broken, setBroken] = useState(false);
  if (read.state === "missing" || broken) return otherwise;
  return (
    <span ref={place} className={cx(classes.place, "max-w-full")}>
      {read.state === "waiting" ? (
        <span
          role="img"
          aria-label={`Loading picture, ${plainText(label)}`}
          className={cx(classes.waiting, "rounded-row bg-fill-strong")}
        />
      ) : (
        <button
          type="button"
          aria-label={`Open picture, ${plainText(label)}`}
          onClick={open}
          className={cx(classes.button, "max-w-full overflow-hidden rounded-row bg-fill-strong")}
        >
          <img
            alt=""
            draggable={false}
            src={read.url}
            onError={() => setBroken(true)}
            style={paperOf(read.url)}
            className={classes.image}
          />
        </button>
      )}
    </span>
  );
}
