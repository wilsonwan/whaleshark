import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { scheduleIdSchema } from "@whaleshark/protocol";
import { showView } from "../history/history";
import {
  useSessionReference,
  useSource,
  type SessionSource,
  displayTitle,
  openSession,
} from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { ScheduleError, type Row, type Schedules, type Detail } from "./source";

export function whole(source: SessionSource, id: string) {
  return source.forMachine ? source.machineId + "/" + id : id;
}
export function SessionLink({ id }: { id: string }) {
  const scope = useSource();
  const key = whole(scope, id);
  const { state } = useSessionReference(key);
  const session = state?.sessions.find((s) => s.id === key);
  if (!session) return <>another session</>;
  return (
    <button
      type="button"
      className="text-left text-primary underline decoration-line-strong underline-offset-2 hover:decoration-current"
      onClick={() => openSession(scope, session)}
    >
      <Revealed text={displayTitle(session.title)} controls />
      {session.archivedAt !== null ? " (archived)" : ""}
    </button>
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
    /** Undefined for an automation that is not known, or gone. */
    open:
      value && context
        ? () => showView({ kind: "schedules", machine: context.machine, id })
        : undefined,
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
