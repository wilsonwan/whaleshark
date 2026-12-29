import type { ProofPicture, ProofShows } from "@whaleshark/protocol";
import { MousePointerClick, Play } from "lucide-react";
import { useContext, useState } from "react";
import { PicturesSession, useNear, usePicture } from "../pictures";
import { useFromSource } from "../sessions";
import type { ProofItem } from "../timeline";
import { Revealed } from "../ui/Revealed";
import { momentText } from "../ui/TimeLine";
import { ProofReview } from "./ProofReview";

export const proofKinds: Record<ProofShows["kind"], string> = {
  picture: "Picture",
  comparison: "Before and after",
  prototype: "Prototype",
  video: "Video",
};

const picturesOf: Record<ProofShows["kind"], readonly ProofPicture[]> = {
  picture: ["picture"],
  comparison: ["before", "after"],
  prototype: [],
  video: ["picture"],
};

function Preview({
  session,
  item,
  picture,
}: {
  session: string;
  item: string;
  picture: ProofPicture;
}) {
  const { place, near } = useNear("continuous");
  const read = usePicture({ kind: "proof", session, item, id: picture }, near && "preview");
  return (
    <span
      ref={place}
      className="block h-28 min-w-0 flex-1 overflow-hidden rounded-mark bg-fill-strong"
    >
      {read.state === "shown" && (
        <img
          alt=""
          draggable={false}
          src={read.url}
          className="size-full object-cover object-top"
        />
      )}
    </span>
  );
}

/** What the agent built and recommends. A press opens it large. */
export function ProofCard({ item }: { item: ProofItem }) {
  const id = useContext(PicturesSession);
  const session = useFromSource((state) => state?.sessions.find((each) => each.id === id));
  const [isOpen, setOpen] = useState(false);
  const { title, advice, shows, state } = item;
  if (state === "gone" || !session)
    return (
      <p className="text-small text-muted wrap-anywhere">
        <Revealed text={title} /> · Not kept any more. Ask the agent to show it again.
      </p>
    );
  const pictures = picturesOf[shows.kind];
  return (
    <>
      <button
        type="button"
        aria-label={`Review ${title}`}
        onClick={() => setOpen(true)}
        className="flex w-full max-w-120 items-center gap-3.5 rounded-card bg-fill p-3.5 text-left transition-colors hover:bg-fill-strong"
      >
        <span className="relative flex w-28 shrink-0 gap-1">
          {pictures.map((picture) => (
            <Preview key={picture} session={session.id} item={item.id} picture={picture} />
          ))}
          {shows.kind === "video" && (
            <span className="absolute inset-0 m-auto flex size-9 items-center justify-center rounded-full bg-primary text-sheet">
              <Play aria-hidden className="size-4 fill-current" />
            </span>
          )}
          {!pictures.length && (
            <span className="flex h-28 flex-1 items-center justify-center rounded-mark bg-fill-strong text-muted [&_svg]:size-6 [&_svg]:stroke-[1.75]">
              <MousePointerClick aria-hidden />
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-medium wrap-anywhere">
            <Revealed text={title} />
          </span>
          <span className="wrap-anywhere">
            <Revealed text={advice} />
          </span>
          <span className="text-small text-muted">
            {proofKinds[shows.kind]}
            {shows.kind === "video" && ` · ${momentText(shows.duration)}`}
          </span>
        </span>
      </button>
      {isOpen && <ProofReview item={item} session={session} close={() => setOpen(false)} />}
    </>
  );
}
