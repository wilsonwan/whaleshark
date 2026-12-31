import type { Attachment } from "@whaleshark/protocol";
import { useContext, useState } from "react";
import { AttachmentChips, uploaded } from "../composer";
import { PictureButton } from "./PictureButton";
import { PictureViewer } from "./PictureViewer";
import { PicturesSession } from "./session";

const tile = {
  place: "inline-flex",
  waiting: "size-22",
  button: "size-22",
  image: "h-full w-full object-cover",
};
const alone = {
  place: "inline-flex",
  waiting: "h-50 w-37.5",
  button: "h-50",
  image: "h-full max-w-full min-w-7 object-cover",
};

/** What the person sent with the message `item`: the pictures, and other files as chips. */
export function SentFiles({ item, files }: { item: string; files: readonly Attachment[] }) {
  const session = useContext(PicturesSession);
  const [open, setOpen] = useState<number | null>(null);
  if (session === null) return <AttachmentChips sent chips={uploaded(files)} />;
  const sent = files.filter((file) => file.kind === "image");
  const others = files.filter((file) => file.kind !== "image");
  const pictures = sent.map(({ id, name }) => ({ session, kind: "sent" as const, item, id, name }));
  return (
    <div className="flex flex-col gap-1 not-first:mt-1.5">
      {pictures.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {pictures.map((picture, index) => (
            <PictureButton
              key={picture.id}
              picture={picture}
              label={picture.name}
              otherwise={<AttachmentChips sent chips={uploaded([sent[index]!])} />}
              classes={pictures.length === 1 ? alone : tile}
              open={() => setOpen(index)}
            />
          ))}
        </div>
      )}
      <AttachmentChips sent chips={uploaded(others)} />
      {open !== null && (
        <PictureViewer pictures={pictures} start={open} close={() => setOpen(null)} />
      )}
    </div>
  );
}
