import { useMemo, type CSSProperties, type ReactNode } from "react";
import { composerColumn } from "../composer";
import type { View } from "../history";
import { useSessionReference, useSource, type Session } from "../sessions";
import { PageHeader } from "../shell";
import { ArchivedBar } from "./ArchivedBar";
import { tintOf } from "./looks";
import { PausedBar } from "./PausedBar";
import { PauseLock } from "./PauseLock";
import { useMission, useSessionsOf } from "./use";

/** The chat with the coordinator of a project. */
export function MissionView({
  view,
  chat,
}: {
  view: Extract<View, { kind: "mission" }>;
  /** Draws the conversation, with something in the place of its message box when that is given. */
  chat: (coordinator: Session, inPlaceOfComposer: ReactNode) => ReactNode;
}) {
  const shown = useMission(view.id);
  const isComing = useSource().missions?.isComing(view.id);
  const sessions = useSessionsOf(view.machine);
  const session = shown?.row.data.session ?? null;
  useSessionReference(session === null ? null : sessions.whole(session));
  const isArchived = typeof shown?.row.data.archivedAt === "number";
  const { machine, id } = view;
  const archived = useMemo(
    () => (isArchived ? <ArchivedBar machine={machine} id={id} /> : undefined),
    [isArchived, machine, id],
  );
  if (!shown && isComing) return null;
  if (!shown)
    return <p className="p-5 text-muted">This project is not here. Its computer may be away.</p>;
  const coordinator = sessions.get(session);
  const { title, color } = shown.row.data;
  const tint = tintOf(color);
  return (
    <section
      aria-label={title}
      style={tint ? ({ "--user-msg-bg": tint } as CSSProperties) : undefined}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {coordinator ? (
        chat(coordinator, archived)
      ) : (
        <>
          <PageHeader menu={<></>} />
          <p className="min-h-0 flex-1 p-5 text-muted">
            {session === null ? "The coordinator has not started yet." : "Loading the chat…"}
          </p>
          <div className={`${composerColumn} pb-2 empty:hidden`}>
            {archived ?? (
              <PauseLock machine={machine} mission={id}>
                <PausedBar />
              </PauseLock>
            )}
          </div>
        </>
      )}
    </section>
  );
}
