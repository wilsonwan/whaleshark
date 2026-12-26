import { LoaderCircle } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { useDesktop } from "../connection";
import { elsewhereMessage, QuietLine, useVisuals, VisualBody } from "../pages";
import { SegmentedControl } from "../ui/SegmentedControl";
import { MarkedPicture } from "./MarkedPicture";
import type { StageProps } from "./PictureStage";
import type { Mark, Note } from "./reviews";

const ways = [
  { value: "try", label: "Try it" },
  { value: "mark", label: "Mark it" },
] as const;

/** A page of the session, which the person tries, and marks on a picture of how it stands. */
export function PrototypeStage({
  close,
  page,
  title,
  chosen,
  pinsOn,
  onMark,
  onElement,
  onChoose,
  box,
}: Omit<StageProps, "onMark"> & {
  close: () => void;
  page: string;
  chosen: Note | undefined;
  onMark: (mark: Mark) => Note | undefined;
  onElement: (note: Note, element: string) => void;
}) {
  const visuals = useVisuals();
  const { pages } = useDesktop();
  const visual = pages && visuals?.hold({ page, title, removed: false });
  const [frame, setFrame] = useState<string>();
  const [isTaking, setTaking] = useState(false);
  const [hasFailed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (visuals && visual) return visuals.review(visual);
  }, [visuals, visual]);
  if (!pages || !visuals || !visual) return <QuietLine>{elsewhereMessage}</QuietLine>;
  const earlier = chosen && chosen.frame !== frame ? chosen.frame : undefined;
  const shown = earlier ?? frame;
  async function choose(way: "try" | "mark") {
    onChoose(-1);
    setFrame(undefined);
    setFailed(false);
    if (way === "try" || !pages || !visual?.key || isTaking) return;
    setTaking(true);
    const picture = await pages.capture(visual.key).catch(() => null);
    setTaking(false);
    if (picture) setFrame(picture);
    else setFailed(true);
  }
  async function mark(place: { x: number; y: number }) {
    if (!shown) return;
    const note = onMark({ ...place, frame: shown });
    if (!note || earlier || !pages || !visual?.key) return;
    const element = await pages.element(visual.key, place).catch(() => null);
    if (element) onElement(note, element);
  }
  return (
    <div className="flex h-full w-full flex-col items-center gap-3">
      <SegmentedControl
        aria-label="What a press does"
        options={ways.map((way) => ({ ...way, disabled: !visual.shown }))}
        value={shown || isTaking ? "mark" : "try"}
        onValueChange={(way) => void choose(way)}
      />
      {hasFailed && (
        <p role="alert" className="text-small text-error">
          The page could not be marked. Try again.
        </p>
      )}
      <VisualBody
        close={close}
        visuals={visuals}
        visual={visual}
        place="full"
        className="w-[min(100%,780px)]"
      >
        {(room) => (
          <div className="relative min-h-0 w-full max-w-300 flex-1">
            <div inert={!!shown} className="absolute inset-0">
              {room}
            </div>
            {isTaking && (
              <LoaderCircle
                role="img"
                aria-label="Loading picture"
                className="absolute inset-0 m-auto size-6 animate-spin text-muted"
              />
            )}
            {shown && (
              <MarkedPicture
                className="absolute! inset-0 bg-sheet"
                pins={pinsOn((mark) => mark.frame === shown)}
                onMark={(place) => void mark(place)}
                onChoose={onChoose}
                box={box}
              >
                <img alt={title} draggable={false} src={shown} className="size-full rounded-row" />
              </MarkedPicture>
            )}
          </div>
        )}
      </VisualBody>
    </div>
  );
}
