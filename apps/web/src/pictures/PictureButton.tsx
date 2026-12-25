import { type ReactNode, useState } from "react";
import { plainText } from "../git";
import { cx } from "../ui/classes";
import { useNear } from "../ui/use-near";
import type { PictureRef } from "./store";
import { paperOf, usePicture } from "./use-picture";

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
