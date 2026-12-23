import type { Attachment } from "@whaleshark/protocol";
import { useContext, useEffect, useRef, useState } from "react";
import { AttachmentChips, uploaded } from "../composer";
import { cx } from "../ui/classes";
import { useScrollRoot } from "../ui/keep-in-place";
import { plainText } from "../git";
import { PictureViewer } from "./PictureViewer";
import { PicturesSession } from "./session";
import { usePicture } from "./use-picture";

/** Whether the element was within a screen of what is in view. */
function useNear() {
  const place = useRef<HTMLSpanElement>(null);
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

function SentPicture({
  session,
  item,
  file,
  alone,
  open,
}: {
  session: string;
  item: string;
  file: Attachment;
  alone: boolean;
  open: () => void;
}) {
  const { place, near } = useNear();
  const picture = usePicture({ session, item, attachment: file.id }, near);
  const [broken, setBroken] = useState(false);
  if (picture.state === "missing" || broken) return <AttachmentChips chips={uploaded([file])} />;
  const height = alone ? "h-50" : "size-22";
  return (
    <span ref={place} className="inline-flex max-w-full">
      {picture.state === "waiting" ? (
        <span
          role="img"
          aria-label={`Loading picture, ${plainText(file.name)}`}
          className={cx(height, alone && "w-37.5", "rounded-row bg-fill-strong")}
        />
      ) : (
        <button
          type="button"
          aria-label={`Open picture, ${plainText(file.name)}`}
          onClick={open}
          className={cx(height, "max-w-full overflow-hidden rounded-row bg-fill-strong")}
        >
          <img
            alt=""
            draggable={false}
            src={picture.url}
            onError={() => setBroken(true)}
            className={cx("h-full object-cover", alone ? "max-w-full min-w-7" : "w-full")}
          />
        </button>
      )}
    </span>
  );
}

/** What the person sent with the message `item`: the pictures, and other files as chips. */
export function SentFiles({ item, files }: { item: string; files: readonly Attachment[] }) {
  const session = useContext(PicturesSession);
  const [open, setOpen] = useState<number | null>(null);
  if (session === null) return <AttachmentChips chips={uploaded(files)} />;
  const pictures = files.filter((file) => file.kind === "image");
  const others = files.filter((file) => file.kind !== "image");
  return (
    <div className="flex flex-col gap-1 not-first:mt-1.5">
      {pictures.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {pictures.map((file, index) => (
            <SentPicture
              key={file.id}
              session={session}
              item={item}
              file={file}
              alone={pictures.length === 1}
              open={() => setOpen(index)}
            />
          ))}
        </div>
      )}
      <AttachmentChips chips={uploaded(others)} />
      {open !== null && (
        <PictureViewer
          session={session}
          item={item}
          files={pictures}
          start={open}
          close={() => setOpen(null)}
        />
      )}
    </div>
  );
}
