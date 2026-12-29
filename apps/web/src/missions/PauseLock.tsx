import { useEffect, type ReactNode } from "react";
import { families, ownerOf, projectKey, type Session, useFromSource } from "../sessions";
import { type AnswerLock, AnswerLockContext } from "../ui/AnswerLock";
import { pause, projectOf } from "./acts";
import { forgetPutAway } from "./put-away";
import { isAway, isPausedProject, useOnStore, useThreadDesk } from "./thread-desk";

/** Locks what can be answered under it while the project is paused. */
export function PauseLock({
  machine,
  mission,
  children,
}: {
  machine: string;
  mission: string | undefined;
  children: ReactNode;
}) {
  const desk = useThreadDesk(machine, mission);
  const isPaused = useOnStore(desk, isPausedProject) ?? false;
  const isOff = useOnStore(desk, isAway) ?? false;
  const key = desk?.project;
  useEffect(() => {
    if (key !== undefined && isPaused) forgetPutAway(key);
  }, [key, isPaused]);
  const lock: AnswerLock | null =
    desk && isPaused
      ? {
          words: "This project is paused.",
          action: "Resume",
          isOff,
          run: async () => {
            const { source, store } = desk;
            const row = store.snapshot().rows.get(desk.mission);
            return row ? pause(projectOf({ source, store, machine, row }), false) : "";
          },
        }
      : null;
  return <AnswerLockContext.Provider value={lock}>{children}</AnswerLockContext.Provider>;
}

/** Locks what can be answered in a session while the project that it belongs to is paused. */
export function SessionPauseLock({ session, children }: { session: Session; children: ReactNode }) {
  const project = useFromSource((state) => {
    const owner = ownerOf(session, families(state?.sessions));
    return owner?.kind === "mission"
      ? projectKey({ machine: owner.session.machine, id: owner.id })
      : undefined;
  });
  const end = project?.lastIndexOf("/") ?? 0;
  return (
    <PauseLock machine={project?.slice(0, end) ?? ""} mission={project?.slice(end + 1)}>
      {children}
    </PauseLock>
  );
}
