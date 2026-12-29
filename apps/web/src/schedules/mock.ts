import type { Schedule, ScheduleRun, Params, Result, scheduleMethods } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop/server";
import type { Session } from "../sessions";
import { createSchedules } from "./source";

type Method = keyof typeof scheduleMethods;
export function mockSchedules(session?: Session) {
  const records = new Map<string, Schedule>();
  const histories = new Map<string, ScheduleRun[]>();
  let sequence = 0;
  const id = () => String(++sequence).padStart(22, "0");
  const store = createSchedules(
    async <M extends Method>(method: M, params: Params<M>): Promise<RequestOutcome<M>> => {
      const value = answer(method, params);
      if ("code" in value) return { outcome: "error", code: value.code, message: value.message };
      return { outcome: "result", connection: 0, result: value as Result<M> };
    },
    true,
  );
  store.sync({ source: "sample" });
  function publish(schedule: Schedule) {
    records.set(schedule.id, schedule);
    const last = histories.get(schedule.id)?.[0];
    const { enabled, nextDueAt, updatedAt } = schedule;
    store.apply([
      {
        kind: "schedule",
        id: schedule.id,
        seq: ++sequence,
        data: {
          enabled,
          nextDueAt,
          updatedAt,
          lastRun: last ? { outcome: last.outcome, at: last.startedAt } : null,
        },
      },
    ]);
  }
  function answer(
    method: Method,
    params: Params<Method>,
  ):
    | Result<Exclude<Method, "schedules.delete">>
    | Record<string, never>
    | { code: string; message: string } {
    const now = Date.now();
    const key = "id" in params ? params.id : id();
    const current = records.get(key);
    if (!current && method !== "schedules.create")
      return { code: "not_found", message: "No such automation" };
    const history = histories.get(key) ?? [];
    if (current) {
      if (method === "schedules.get") return { schedule: current };
      if (method === "schedules.runs") {
        const { before, limit = 50 } = params as Params<"schedules.runs">;
        const start = before ? history.findIndex((r) => r.id === before) + 1 : 0;
        return { runs: history.slice(start, start + limit), more: history.length > start + limit };
      }
      if (method === "schedules.delete") {
        records.delete(key);
        histories.delete(key);
        store.apply([{ kind: "schedule", id: key, seq: ++sequence, data: { removed: true } }]);
        return {};
      }
      if (method === "schedules.runNow") {
        const run: ScheduleRun = {
          id: id(),
          schedule: key,
          dueAt: now,
          startedAt: now,
          endedAt: now,
          manual: true,
          outcome: current.target.kind === "self" ? "sent" : "started",
          session: current.target.kind === "self" ? current.target.session : null,
          reason: null,
        };
        histories.set(key, [run, ...history].slice(0, 200));
        publish(current);
        return { run };
      }
    }
    if (!current && records.size >= 100)
      return { code: "limit", message: "This connection already has 100 automations." };
    const { script, ifUpdatedAt, ...fields } = params as Params<"schedules.create"> & {
      ifUpdatedAt?: number;
    };
    if (current && ifUpdatedAt !== undefined && ifUpdatedAt !== current.updatedAt)
      return { code: "conflict", message: "The automation changed" };
    const target = fields.target ?? current?.target;
    if (target?.kind === "self") {
      const before = current?.target.kind === "self" ? current.target : undefined;
      const kept = before?.session === target.session ? before.delivery : undefined;
      const { delivery = kept, ...rest } = target;
      fields.target = !delivery || delivery === "queue" ? rest : { ...rest, delivery };
    }
    const schedule: Schedule = {
      createdAt: now,
      createdBy: { kind: "person" },
      modeCap: null,
      disabledReason: null,
      nextDueAt: null,
      ...current,
      ...fields,
      id: key,
      updatedAt: current ? Math.max(now, current.updatedAt + 1) : now,
    };
    if (script !== undefined)
      schedule.check = script ? { script, approved: true, sha256: "0".repeat(64) } : null;
    const time = schedule.trigger.time;
    schedule.nextDueAt = !schedule.enabled
      ? null
      : time.kind === "once"
        ? time.at
        : current?.nextDueAt && !("trigger" in params)
          ? current.nextDueAt
          : now + (time.kind === "every" ? time.minutes : 1440) * 60000;
    publish(schedule);
    return { schedule };
  }
  if (session) {
    const now = Date.now();
    const key = id();
    histories.set(key, [
      {
        id: id(),
        schedule: key,
        dueAt: now,
        startedAt: now,
        endedAt: now,
        outcome: "no-work",
        manual: false,
        session: null,
        reason: null,
        checkMs: 20,
        checkExit: 1,
      },
    ]);
    publish({
      id: key,
      name: "Daily project check",
      enabled: true,
      prompt: "Review the latest changes.",
      createdAt: now,
      updatedAt: now,
      nextDueAt: now + 1800000,
      createdBy: { kind: "agent", session: session.id },
      modeCap: "auto",
      disabledReason: null,
      target: { kind: "self", session: session.id },
      trigger: { kind: "time", time: { kind: "every", minutes: 30 } },
      check: { script: "exit 1\n", sha256: "a".repeat(64), approved: true },
    });
  }
  return store;
}
