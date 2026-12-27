import { Maximize2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useDesktop } from "../connection";
import { plainText } from "../git/paths";
import { inSentence, useNoticeMachine } from "../machines/name";
import type { PageItem } from "../timeline/model";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { useScrollRoot } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { useVisuals } from "./context";
import { isCut } from "./reply-height";
import { VersionProblem, Versions } from "./Versions";
import { elsewhereMessage, QuietLine, removedMessage, VisualBody } from "./VisualBody";
import { VisualMenu } from "./VisualMenu";
import { visualName, type Visual, type Visuals } from "./visuals";

/** Tells the visuals when this one's place is within a screen of what is in view. */
function useNear(visuals: Visuals, visual: Visual, idle: boolean) {
  const place = useRef<HTMLDivElement>(null);
  const root = useScrollRoot();
  useEffect(() => {
    const element = place.current;
    if (!element || idle) return;
    if (typeof IntersectionObserver === "undefined") {
      visuals.near(visual, element);
      return () => visuals.near(visual, undefined);
    }
    const near = new IntersectionObserver(
      ([entry]) => visuals.near(visual, entry?.isIntersecting ? element : undefined),
      { root, rootMargin: "100% 0px" },
    );
    const inView = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) visuals.near(visual, element);
      },
      { root },
    );
    near.observe(element);
    inView.observe(element);
    return () => {
      near.disconnect();
      inView.disconnect();
      visuals.near(visual, undefined);
    };
  }, [visuals, visual, root, idle]);
  return place;
}

function Frame({ visuals, visual, children }: ReplyProps & { children: ReactNode }) {
  const cut = visual.shown && isCut(visual.height.content);
  return (
    <div
      className="relative overflow-hidden transition-[height] duration-(--motion-panel) ease-out"
      style={{ height: visual.height.frame }}
    >
      <div
        className={cx("absolute inset-x-0 top-0", cut && "visual-cut")}
        style={{ height: visual.height.frame }}
      >
        {children}
      </div>
      {cut && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button
            className="pointer-events-auto rounded-full px-4 shadow-float"
            onClick={() => visuals.openFull(visual)}
          >
            Show all
          </Button>
        </div>
      )}
    </div>
  );
}

interface ReplyProps {
  visuals: Visuals;
  visual: Visual;
}

function Reply({ visuals, visual }: ReplyProps) {
  const place = useNear(visuals, visual, visual.beside);
  if (visual.beside)
    return (
      <div className="flex min-h-9 items-center gap-3 rounded-card border border-line px-3 text-small">
        <span className="min-w-0 flex-1 text-muted">Open beside the conversation</span>
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => visuals.bringBack(visual)}
        >
          Bring it back
        </button>
      </div>
    );
  return (
    <div ref={place} className="flex min-w-0 flex-col gap-1">
      <VisualBody visuals={visuals} visual={visual} place="reply">
        {(room) => (
          <Frame visuals={visuals} visual={visual}>
            {room}
          </Frame>
        )}
      </VisualBody>
      <figcaption className="flex min-h-7 items-center gap-1 text-small text-muted">
        <span className="min-w-0 flex-1 truncate">
          <Revealed text={visual.title} />
        </span>
        <Versions visuals={visuals} visual={visual} />
        <span data-visual-controls="" className="flex shrink-0">
          <IconButton
            label="Full screen"
            icon={<Maximize2 />}
            onClick={() => visuals.openFull(visual)}
          />
          <VisualMenu visuals={visuals} visual={visual} />
        </span>
      </figcaption>
      <VersionProblem visual={visual} />
    </div>
  );
}

export function VisualItem({ item }: { item: PageItem }) {
  const visuals = useVisuals();
  const { pages } = useDesktop();
  const machine = useNoticeMachine(undefined);
  const unavailable = item.removed
    ? removedMessage
    : !pages
      ? elsewhereMessage
      : visuals
        ? null
        : `Not connected to ${plainText(inSentence(machine.name))}.`;
  const visual = unavailable === null && visuals?.hold(item);
  useLayoutEffect(() => {
    if (visual && visuals) visuals.reconcile(visual, item);
  }, [visuals, visual, item]);
  const title = visual && visual.earlier !== undefined ? visual.title : item.title;
  return (
    <figure data-visual={item.page} aria-label={visualName(title)} className="min-w-0">
      {!visual || !visuals ? (
        <QuietLine>
          <Revealed text={item.title} /> · {unavailable}
        </QuietLine>
      ) : (
        <Reply visuals={visuals} visual={visual} />
      )}
    </figure>
  );
}
