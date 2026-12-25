import type { ProofPicture } from "@whaleshark/protocol";
import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { usePicture } from "../pictures";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { MarkedPicture, type Pin } from "./MarkedPicture";
import type { Mark } from "./reviews";

export interface StageProps {
  session: string;
  item: string;
  title: string;
  pinsOn: (isShown: (mark: Mark) => boolean) => Pin[];
  onMark: (mark: Mark) => void;
  onChoose: (id: number) => void;
  box: ReactNode;
}

export function PictureStage({
  session,
  item,
  title,
  picture,
  pinsOn,
  onMark,
  onChoose,
  box,
}: StageProps & { picture: ProofPicture }) {
  const read = usePicture({ kind: "proof", session, item, id: picture });
  if (read.state === "waiting")
    return (
      <LoaderCircle
        role="img"
        aria-label="Loading picture"
        className="size-6 animate-spin text-muted"
      />
    );
  if (read.state === "missing")
    return (
      <div className="flex flex-col items-center gap-3">
        <p role="alert">
          <Revealed text={read.message} />
        </p>
        <Button onClick={read.retry}>Try again</Button>
      </div>
    );
  const side = picture === "picture" ? undefined : picture;
  return (
    <MarkedPicture
      pins={pinsOn((mark) => mark.picture === side)}
      onMark={(place) => onMark({ ...place, ...(side && { picture: side }), frame: read.url })}
      onChoose={onChoose}
      box={box}
    >
      <img
        alt={side ? `${title}, ${side}` : title}
        draggable={false}
        src={read.url}
        className="block max-h-[100cqh] max-w-[100cqw] rounded-row"
      />
    </MarkedPicture>
  );
}
