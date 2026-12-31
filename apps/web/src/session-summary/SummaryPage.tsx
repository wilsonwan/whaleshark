import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSavedSetting } from "../saved-settings";
import { useHeaderLayout } from "../shell";
import { useLayout } from "../layout";
import { useAppearance, windowZooms } from "../theme";
import type { Session } from "../sessions";
import { SessionSummary } from "./SessionSummary";

const cardWidth = 264;
const cardEdge = 16;
const cardRoom = cardWidth + 2 * cardEdge;
/** What the conversation needs for lines of about 60 letters, its own margins included. */
const narrowestText = 500;
const widestContent = 1000;

/** Where the card goes on a page of a width in pixels: beside the text, or over the page. */
export function placeFor(width: number, room = cardRoom) {
  if (width < narrowestText + room) return "over";
  return width < widestContent + 2 * room ? "beside, text moved" : "beside";
}

function usePlace(room: number) {
  const page = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<ReturnType<typeof placeFor> | null>(
    typeof ResizeObserver === "undefined" ? "beside" : null,
  );
  useLayoutEffect(() => {
    const element = page.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => setPlace(placeFor(element.clientWidth, room));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [room]);
  return { page, place };
}

/** The page of a session: its conversation, and its summary beside it or behind a button. */
export function SummaryPage({ session, children }: { session: Session; children: ReactNode }) {
  const { window } = useLayout();
  const { zoom } = useAppearance();
  const room = window.width >= 1920 && !windowZooms() ? (cardRoom * zoom) / 100 : cardRoom;
  const { page, place } = usePlace(room);
  const [wanted, setWanted] = useSavedSetting("session.summary");
  const shifted = place === "beside, text moved" && wanted;
  useHeaderLayout(shifted ? "shifted-session" : undefined);
  return (
    <div ref={page} data-view="session" className="relative flex min-h-0 flex-1">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:size]"
        style={shifted ? { marginRight: room } : undefined}
      >
        {children}
      </div>
      {place !== null && (
        <SessionSummary
          key={session.id}
          session={session}
          beside={place !== "over"}
          wanted={wanted}
          setWanted={setWanted}
        />
      )}
    </div>
  );
}
