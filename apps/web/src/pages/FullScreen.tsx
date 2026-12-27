import { useFullScreenDialog } from "../layout";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { useVisuals } from "./context";
import { VersionProblem, Versions } from "./Versions";
import { VisualBody } from "./VisualBody";
import { VisualMenu } from "./VisualMenu";
import { visualName, type Full, type Visuals } from "./visuals";

const growMs = 220;

/** The layer as it looks when its page lies exactly over the page's own place. */
function overPlace(layer: HTMLElement, page: HTMLElement, place: DOMRect): Keyframe {
  const from = page.getBoundingClientRect();
  const scale = place.width / from.width;
  const right = layer.clientWidth - from.right;
  const bottom = Math.max(0, layer.clientHeight - from.top - place.height / scale);
  return {
    transform: `translate(${place.left - from.left * scale}px, ${place.top - from.top * scale}px) scale(${scale})`,
    clipPath: `inset(${from.top}px ${right}px ${bottom}px ${from.left}px)`,
  };
}

const inPlace: Keyframe = { transform: "none", clipPath: "inset(0)" };

function grow(
  layer: HTMLElement | null,
  place: DOMRect | null,
  direction: "normal" | "reverse",
): Animation | undefined {
  const page = layer?.querySelector<HTMLElement>("[data-visual-page]");
  if (
    !layer ||
    !page ||
    !place?.width ||
    typeof layer.animate !== "function" ||
    globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
    return;
  return layer.animate([overPlace(layer, page, place), inPlace], {
    duration: growMs,
    easing: direction === "normal" ? "cubic-bezier(0.2, 0, 0, 1)" : "cubic-bezier(0.8, 0, 1, 1)",
    direction,
    fill: "both",
  });
}

function Content({ visuals, full }: { visuals: Visuals; full: Full }) {
  useFullScreenDialog();
  const content = useRef<HTMLDivElement>(null);
  const { visual, from, closing } = full;
  const layer = () => content.current?.parentElement ?? null;
  useLayoutEffect(() => {
    const growing = grow(layer(), from, "normal");
    growing?.finished.then(
      () => growing.cancel(),
      () => {},
    );
    return () => growing?.cancel();
  }, [from]);
  useLayoutEffect(() => {
    if (!closing) return;
    const done = () => visuals.closeFull();
    const shrinking = grow(layer(), visuals.home(visual), "reverse");
    if (shrinking) shrinking.finished.then(done, () => {});
    else done();
    return () => shrinking?.cancel();
  }, [closing, visuals, visual]);
  return (
    <div ref={content} data-visual={visual.page} className="flex min-h-0 flex-1 flex-col">
      <div
        data-drag-region=""
        className="flex h-(--bar-height) shrink-0 items-center gap-2 border-b border-line px-2"
      >
        <IconButton label="Close" icon={<X />} shortcut="Esc" onClick={() => visuals.leaveFull()} />
        <span className="min-w-0 flex-1 truncate font-semibold">
          <Revealed text={visual.title} />
        </span>
        <Versions visuals={visuals} visual={visual} />
        <VisualMenu visuals={visuals} visual={visual} />
      </div>
      <VersionProblem visual={visual} className="px-3 pt-2" />
      <VisualBody
        visuals={visuals}
        visual={visual}
        place="full"
        className="mx-auto mt-6 w-[min(100%-48px,780px)]"
      >
        {(room) => (
          <div
            data-visual-page=""
            className="relative mx-auto my-5 min-h-0 w-[min(100%-48px,1200px)] flex-1"
          >
            {room}
          </div>
        )}
      </VisualBody>
    </div>
  );
}

/** Shows a visual over the whole window. It is the same running page, moved here and back. */
export function FullScreen() {
  const visuals = useVisuals();
  const full = visuals?.full;
  if (!visuals || !full || full.isReviewed) return null;
  return (
    <Dialog.Root
      key={full.visual.page}
      open
      onOpenChange={(open) => {
        if (!open) visuals.leaveFull();
      }}
    >
      <Dialog.Portal>
        <Dialog.Popup
          initialFocus={() => full.visual.surface?.element ?? true}
          aria-label={visualName(full.visual.title)}
          className="no-drag fixed inset-0 z-50 flex origin-top-left flex-col bg-sheet text-ui text-primary outline-none"
        >
          <Content visuals={visuals} full={full} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
