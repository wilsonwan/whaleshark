import { type ReactNode, useState } from "react";
import { plainText } from "../git";
import { cx } from "../ui/classes";
import { useNear } from "../ui/use-near";
import { PictureActions, usePictureActions } from "./PictureActions";
import type { PictureRef } from "./store";
import { paperOf, usePicture } from "./use-picture";

/** A picture in a message, which opens it. It is read when it comes near what is in view. */
export function PictureButton({
  picture,
  label,
  name = label,
  ready = true,
  otherwise,
  classes,
  open,
}: {
  picture: PictureRef;
  label: string;
  name?: string;
  /** Whether the server can have it yet. */
  ready?: boolean;
  /** Stands in its place when it cannot be shown. */
  otherwise: ReactNode;
  classes: { place: string; waiting: string; button: string; image: string };
  open: () => void;
}) {
  const actions = usePictureActions(picture, name);
  const { place, near } = useNear("continuous");
  const priority = picture.kind === "file" ? "open" : "preview";
  const read = usePicture(picture, near && ready && priority);
  const [small, setSmall] = useState(false);
  const [broken, setBroken] = useState(false);
  if (read.state === "missing" || broken)
    return picture.kind === "reply" ? (
      <span ref={place} {...actions.events}>
        {otherwise}
        {actions.button}
        {actions.controls}
      </span>
    ) : (
      <span ref={place}>{otherwise}</span>
    );
  return (
    <span
      {...actions.events}
      ref={place}
      data-reading-length={picture.kind === "reply" ? label.length : undefined}
      className={cx(
        classes.place,
        picture.kind === "reply" && "w-fit",
        "group/picture relative max-w-full",
        small && "flex-wrap items-center gap-1",
      )}
    >
      {read.state === "waiting" ? (
        <span
          role="img"
          aria-label={`Loading picture, ${plainText(label)}`}
          className={cx(classes.waiting, "rounded-row bg-fill-strong")}
        />
      ) : (
        <>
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
              onLoad={({ currentTarget }) =>
                setSmall(currentTarget.width < 96 || currentTarget.height < 64)
              }
              onError={() => setBroken(true)}
              style={paperOf(read.url)}
              className={classes.image}
            />
          </button>
          <span
            className={cx(
              "flex group-focus-within/picture:opacity-100 group-hover/picture:opacity-100 [@media(hover:hover)]:opacity-0",
              !small && "absolute top-1 right-1 rounded-row bg-window",
            )}
          >
            <PictureActions actions={actions} name={name} url={read.url} />
          </span>
        </>
      )}
    </span>
  );
}
