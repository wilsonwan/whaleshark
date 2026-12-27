import { useCallback, useState, type ReactNode } from "react";
import type { View } from "../history";
import { useSessionReference, type Session } from "../sessions";
import { PageHeader } from "../shell";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Pane } from "./Pane";
import { useMission, useSessionsOf, useWaitingAwayOf } from "./use";

/** A project: the chat with its coordinator, and how the work stands beside it or behind a button. */
export function MissionView({
  view,
  chat,
}: {
  view: Extract<View, { kind: "mission" }>;
  /** Draws the conversation with the coordinator. */
  chat: (coordinator: Session, visible: boolean) => ReactNode;
}) {
  const shown = useMission(view.id);
  const sessions = useSessionsOf(view.machine);
  const away = useWaitingAwayOf(view.machine, view.id);
  const session = shown?.row.data.session ?? null;
  useSessionReference(session === null ? null : sessions.whole(session));
  const [side, setSide] = useState<"chat" | "pane">("chat");
  const [beside, setBeside] = useState(false);
  const watchChat = useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setBeside(element.clientWidth > 0));
    observer.observe(element);
    return () => {
      observer.disconnect();
      setBeside(false);
    };
  }, []);
  if (!shown)
    return <p className="p-5 text-muted">This project is not here. Its computer may be away.</p>;
  const coordinator = sessions.get(session);
  const { title } = shown.row.data;
  const needsYou = shown.row.data.needsYou + away.length;
  return (
    <section aria-label={title} className="@container flex min-h-0 flex-1">
      <PageHeader>
        <Button
          size="small"
          className="@3xl:hidden"
          aria-label={side === "chat" && needsYou ? `Overview, ${needsYou} for you` : undefined}
          onClick={() => setSide(side === "chat" ? "pane" : "chat")}
        >
          {side === "chat" ? "Overview" : "Chat"}
          {side === "chat" && needsYou > 0 && (
            <span className="text-highlight-icon"> {needsYou}</span>
          )}
        </Button>
      </PageHeader>
      <div
        ref={side === "pane" ? watchChat : undefined}
        className={cx(
          "min-h-0 min-w-0 flex-1 flex-col @3xl:flex",
          side === "chat" ? "flex" : "hidden",
        )}
      >
        {coordinator ? (
          chat(coordinator, side === "chat" || beside)
        ) : (
          <p className="p-5 text-muted">
            {session === null ? "The coordinator has not started yet." : "Loading the chat…"}
          </p>
        )}
      </div>
      <aside
        aria-label="Overview"
        className={cx(
          "min-h-0 min-w-0 flex-1 flex-col overflow-y-auto border-line @3xl:flex @3xl:w-2/5 @3xl:max-w-100 @3xl:flex-none @3xl:border-l",
          side === "pane" ? "flex" : "hidden",
        )}
      >
        <Pane
          shown={shown}
          sessions={sessions}
          away={away}
          needsYou={needsYou}
          toChat={() => setSide("chat")}
        />
      </aside>
    </section>
  );
}
