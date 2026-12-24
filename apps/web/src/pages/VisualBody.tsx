import { TriangleAlert } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { plainText } from "../git/paths";
import { inSentence, useNoticeMachine } from "../machines/name";
import { useConnection } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import type { Place, Visual, Visuals } from "./visuals";
import { UpdateHere } from "../connection";

export const removedMessage = "This visual was removed to make room.";
export const elsewhereMessage = "Visuals show in the desktop app and on the phone.";

function useNotice({
  status,
  removed,
}: Visual): { text: string; again?: boolean; old?: boolean } | null {
  const connection = useConnection();
  const machine = useNoticeMachine(connection.source === "server" ? connection.state : undefined);
  if (removed) return { text: removedMessage };
  switch (status.state) {
    case "ready":
    case "idle":
    case "evicted":
    case "loading":
      return null;
    case "removed":
      return { text: removedMessage };
    case "unsafe":
      return { text: "Visuals cannot be shown safely by this build." };
    case "offline":
      return { text: `Not connected to ${plainText(inSentence(machine.name))}.` };
    case "blocked":
    case "stopped":
    case "unresponsive":
      return { text: "This visual did not load.", again: true };
    case "error":
      if (status.code === "page_removed") return { text: removedMessage };
      if (status.code === "unknown_method")
        return { text: "The server is too old to show visuals.", old: true };
      return { text: "This visual did not load.", again: true };
  }
}

export function QuietLine({ children }: { children: ReactNode }) {
  return <p className="min-w-0 text-small text-muted wrap-anywhere">{children}</p>;
}

/** Where the page itself shows, or why it does not. */
export function VisualBody({
  visuals,
  visual,
  place,
  className,
  children,
}: {
  visuals: Visuals;
  visual: Visual;
  place: Place;
  className?: string;
  /** Goes around the page's room, for a place that sizes or cuts it. */
  children: (room: ReactNode) => ReactNode;
}) {
  const notice = useNotice(visual);
  if (notice)
    return (
      <div
        role="status"
        className={cx(
          "flex min-h-11 items-center gap-2.5 rounded-card bg-fill-strong px-3 py-1.5 text-muted",
          className,
        )}
      >
        <TriangleAlert aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
        <span className="min-w-0 flex-1">{notice.text}</span>
        {notice.old && <UpdateHere updated={() => visuals.load(visual)} />}
        {notice.again && <Button onClick={() => visuals.load(visual)}>Try again</Button>}
      </div>
    );
  return children(<Room visuals={visuals} visual={visual} place={place} />);
}

function Room({ visuals, visual, place }: { visuals: Visuals; visual: Visual; place: Place }) {
  const room = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (room.current) return visuals.enter(visual, place, room.current);
  }, [visuals, visual, place]);
  const here =
    place === "full"
      ? visuals.full?.visual === visual
      : visuals.full?.visual !== visual && visual.beside === (place === "beside");
  const shown = visual.shown || !here;
  return (
    <>
      <div
        ref={room}
        className={cx(
          "absolute inset-0 transition-opacity duration-(--motion-panel)",
          !shown && "opacity-0",
        )}
      />
      <div
        aria-hidden
        className={cx(
          "pointer-events-none absolute inset-0 rounded-card bg-fill transition-opacity duration-(--motion-panel)",
          shown && "opacity-0",
        )}
      />
      {!shown && (
        <span role="status" className="sr-only">
          Loading visual
        </span>
      )}
    </>
  );
}
