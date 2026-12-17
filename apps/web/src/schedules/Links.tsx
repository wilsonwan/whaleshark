import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { scheduleIdSchema, type Schedule } from "@whaleshark/protocol";
import { useKnownAgent } from "../new-session/agents";
import { showView } from "../history/history";
import {
  projectName,
  useSessionReference,
  useSource,
  useSourceState,
  type SessionSource,
} from "../sessions/data";
import { displayTitle } from "../sessions/title";
import { openSession } from "../sessions/open";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { ScheduleError, type Row, type Schedules, type Detail } from "./source";

export function whole(source: SessionSource, id: string) {
  return source.forMachine ? source.machineId + "/" + id : id;
}
export function SessionLink({ id, plain = false }: { id: string; plain?: boolean }) {
  const scope = useSource();
  const key = whole(scope, id);
  const { state } = useSessionReference(key);
  const session = state?.sessions.find((s) => s.id === key);
  const title = (
    <>
      <Revealed text={displayTitle(session?.title ?? "")} controls />
      {session?.archivedAt !== null ? " (archived)" : ""}
    </>
  );
  return session ? (
    plain ? (
      <button
        type="button"
        className="text-primary underline decoration-line-strong underline-offset-2 hover:decoration-current"
        onClick={() => openSession(scope, session)}
      >
        {title}
      </button>
    ) : (
      <Button onClick={() => openSession(scope, session)}>{title}</Button>
    )
  ) : (
    <>another session</>
  );
}
export function Target({ target, createdBy }: Pick<Schedule, "target" | "createdBy">) {
  const source = useSource();
  const state = useSourceState();
  const agent = useKnownAgent(source, target.kind === "new" ? target.agent : "");
  return (
    <>
      <div>
        {target.kind === "self" ? (
          <>
            Continues <SessionLink id={target.session} />
          </>
        ) : (
          <>
            New session in{" "}
            <Revealed text={projectName(state, whole(source, target.project))} controls /> with{" "}
            <Revealed text={agent?.name ?? target.agent} controls />
          </>
        )}
      </div>
      <div>
        {createdBy.kind === "person" ? (
          "You"
        ) : (
          <>
            Agent in <SessionLink id={createdBy.session} />
          </>
        )}
      </div>
    </>
  );
}

export function useDetail(store?: Schedules, row?: Row) {
  const [attempt, retry] = useState(0);
  const [result, set] = useState<{ row: Row; value?: Detail; error?: Error; attempt: number }>();
  useEffect(() => {
    if (!store || !row) return;
    const controller = new AbortController();
    void store.detail(row, controller.signal).then(
      (schedule) => {
        if (!controller.signal.aborted) set({ row, value: schedule, attempt });
      },
      (error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (!controller.signal.aborted) set({ row, error: failure, attempt });
      },
    );
    return () => controller.abort();
  }, [store, row, attempt]);
  return {
    ...(result?.row === row && result?.attempt === attempt ? result : {}),
    retry: () => retry((n) => n + 1),
  };
}
export const ConversationSchedules = createContext<{ machine: string; store?: Schedules } | null>(
  null,
);
const empty = () => undefined;
const noop = () => () => {};
export function useScheduleLabel(id?: string, verb = "Sent") {
  const context = useContext(ConversationSchedules);
  const store = id && scheduleIdSchema.safeParse(id).success ? context?.store : undefined;
  const state = useSyncExternalStore(
    store?.subscribe ?? noop,
    store?.snapshot ?? empty,
    store?.snapshot ?? empty,
  );
  const live = state?.connection !== undefined && !state.old;
  const row = live ? state.rows.get(id!) : undefined;
  const { value, error } = useDetail(store, row);
  const deleted = live && (!row || (error instanceof ScheduleError && error.code === "not_found"));
  const label =
    verb +
    " by " +
    (value ? "the automation " + value.name : deleted ? "a deleted automation" : "an automation");
  return {
    label,
    line:
      value && context ? (
        <Button onClick={() => showView({ kind: "schedules", machine: context.machine, id })}>
          <Revealed text={label} controls />
        </Button>
      ) : (
        label
      ),
  };
}
export function StartedBySchedule({ id }: { id: string }) {
  return <div className="text-small text-muted">{useScheduleLabel(id, "Started").line}</div>;
}
