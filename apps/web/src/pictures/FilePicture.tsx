import { useState } from "react";
import type { FilePictureProps } from "../files";
import { splitPath } from "../git";
import { PictureButton } from "./PictureButton";
import { PictureViewer } from "./PictureViewer";

const classes = {
  place: "flex min-h-0 flex-1 items-center justify-center p-2",
  waiting: "h-40 w-60",
  button: "flex max-h-full",
  image: "max-h-full max-w-full object-contain",
};

/** A picture of the session's folder, as it was at `version`. */
export function FilePicture({ session, path, version, otherwise }: FilePictureProps) {
  const [open, setOpen] = useState(false);
  const { name } = splitPath(path);
  const picture = { kind: "file" as const, session, item: version, id: path };
  return (
    <>
      <PictureButton
        picture={picture}
        label={name}
        otherwise={otherwise}
        classes={classes}
        open={() => setOpen(true)}
      />
      {open ? (
        <PictureViewer pictures={[{ ...picture, name }]} start={0} close={() => setOpen(false)} />
      ) : null}
    </>
  );
}
