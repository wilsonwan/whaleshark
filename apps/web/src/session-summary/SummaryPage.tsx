import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSavedSetting } from "../saved-settings";
import type { Session } from "../sessions";
import { SessionSummary } from "./SessionSummary";

const cardWidth = 264;
const cardEdge = 16;
const cardRoom = cardWidth + 2 * cardEdge;
/** What the conversation needs for lines of about 60 letters, its own margins included. */
const narrowestText = 500;
const widestContent = 1000;

/** Where the card goes on a page of a width in pixels: beside the text, or over the page. */
export function placeFor(width: number) {
  if (width < narrowestText + cardRoom) return "over";
  return width < widestContent + 2 * cardRoom ? "beside, text moved" : "beside";
}

function usePlace() {
  const page = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<ReturnType<typeof placeFor>>("beside");
  useLayoutEffect(() => {
    const element = page.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => setPlace(placeFor(element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { page, place };
}

/** The page of a session: its conversation, and its summary beside it or behind a button. `children` gets whether there is no room for the card beside it. */
export function SummaryPage({
  session,
  children,
}: {
  session: Session;
  children: (narrow: boolean) => ReactNode;
}) {
  const { page, place } = usePlace();
  const [wanted, setWanted] = useSavedSetting("session.summary");
  return (
    <div ref={page} data-view="session" className="relative flex min-h-0 flex-1">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:size]"
        style={place === "beside, text moved" && wanted ? { marginRight: cardRoom } : undefined}
      >
        {children(place === "over")}
      </div>
      <SessionSummary
        key={session.id}
        session={session}
        beside={place !== "over"}
        wanted={wanted}
        setWanted={setWanted}
      />
    </div>
  );
}
