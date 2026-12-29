import { Check } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { Session } from "../sessions";
import { Button } from "../ui/Button";
import { AddingInChat } from "./AddingInChat";
import { MovingLines } from "./move-in/MovingLines";
import { PauseLines } from "./PauseLines";
import { SilentBar } from "./SilentBar";
import { reopen } from "./thread-acts";
import {
  canEditThreads,
  isAway,
  type ThreadDesk,
  useOnDesk,
  useOnStore,
  useThreadDesk,
  useThreadOf,
} from "./thread-desk";
import { useDeskLeftBy } from "./take-out";
import { NoticeClock, ThreadNotices } from "./ThreadFloat";

/**
 * Shows resolved threads and problems the project pane does not show. In the project chat it also
 * shows when the coordinator goes silent, how file uploads and session moves are progressing,
 * and what a pause left unfinished.
 */
export function ThreadBar({ session, as }: { session: Session; as: "page" | "chat" | "thread" }) {
  const { machine, mission, parent } = session;
  const desk = useThreadDesk(machine, parent == null ? mission?.id : undefined);
  if (!desk) return as === "page" ? <LeftBar session={session.id} /> : null;
  return (
    <Shown desk={desk} session={session} thread={mission?.part} as={as}>
      {as === "chat" && (
        <>
          <AddingInChat desk={desk} chat={session.id} />
          <MovingLines desk={desk} chat={session.id} />
          <PauseLines desk={desk} session={session} />
        </>
      )}
    </Shown>
  );
}

/** Tells on its page that a session left its project, for as long as that can be undone. */
function LeftBar({ session }: { session: string }) {
  const desk = useDeskLeftBy(session);
  if (!desk) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2 has-[>:not(:empty)]:pb-2">
      <NoticeClock desk={desk} />
      <ThreadNotices desk={desk} isOnPage />
    </div>
  );
}

function Shown({
  desk,
  session: { id, machine },
  thread: part,
  as,
  children,
}: {
  desk: ThreadDesk;
  session: Session;
  thread: string | undefined;
  as: "page" | "chat" | "thread";
  children: ReactNode;
}) {
  const { store, mission } = desk;
  useEffect(() => store.follow(mission), [store, mission]);
  const canEdit = useOnStore(desk, canEditThreads);
  const isOff = useOnStore(desk, isAway);
  const { thread, session } = useThreadOf(desk, part);
  const isBusy = useOnDesk(desk, ({ busy }) => part !== undefined && busy.has(part)) ?? false;
  const hasPane = useOnDesk(desk, (state) => state.hasPane) ?? false;
  const button = useRef<HTMLButtonElement>(null);
  const isResolved = canEdit && session?.id === id && thread?.state === "resolved";
  const isInPane = as === "thread";
  return (
    <div className="flex min-w-0 flex-col gap-2 has-[>:not(:empty,.sr-only)]:pb-2">
      {as === "chat" && <SilentBar session={id} machine={machine} mission={mission} />}
      {(isInPane || !hasPane) && <ThreadNotices desk={desk} onlyTroubles={!isInPane} />}
      {children}
      {isResolved && (
        <div
          role="group"
          aria-label="Resolved thread"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-sheet border border-line-strong bg-fill px-4 py-2.5 text-muted"
        >
          <span className="flex min-w-0 flex-1 basis-48 items-start gap-2">
            <Check aria-hidden className="mt-0.75 size-3.5 shrink-0 stroke-2" />
            This thread is resolved. A new message opens it again.
          </span>
          <Button
            ref={button}
            disabled={isBusy || isOff}
            focusableWhenDisabled
            onClick={() =>
              void reopen(desk, part!, as === "page" ? "page" : "open", button.current)
            }
          >
            Open again
          </Button>
        </div>
      )}
    </div>
  );
}
