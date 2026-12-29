import {
  scheduleDeliveryFeature,
  scheduleIdSchema,
  type Entity,
  type Params,
  type Result,
  type Schedule,
  type ScheduleRun,
  type scheduleMethods,
} from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop/server";
import type { ConnectionStatus } from "../sessions";

type Method = keyof typeof scheduleMethods;
type Request = <M extends Method>(method: M, params: Params<M>) => Promise<RequestOutcome<M>>;
type Summary = Extract<Entity, { kind: "schedule" }>;
export type Row = Omit<Summary, "data"> & { data: Exclude<Summary["data"], { removed: true }> };
/** An automation as last read. `waiting` says that an older server holds back its script. */
export type Detail = Schedule & { waiting: boolean };
export const updateAdvice = "The server on this connection is too old for automations.";
export const oldScriptAdvice =
  "The script does not run yet. The server is older and waits for an approval that this app no longer asks for. Update the server, then turn this on.";
export const uncertain =
  "The connection was lost or timed out. The change may have gone through. Check before trying again.";
export class ScheduleError extends Error {
  readonly code: string;
  constructor(message: string, code = "") {
    super(message);
    this.code = code;
  }
}

export const detailOf = (schedule: Schedule): Detail => ({
  ...schedule,
  waiting: !!schedule.check && !schedule.check.approved,
});

export interface RunPage {
  runs: ScheduleRun[];
  more: boolean;
}

export function createSchedules(request: Request, sample = false) {
  let rows = new Map<string, Row>();
  let connection: number | undefined;
  let old = false;
  let deliveries = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  const pending = new Set<string>();
  const awaitingSummary = new Set<string>();
  const known = new Map<string, Detail>();
  /** The generation each of `known` was read in. A server that was updated may read it anew. */
  const readIn = new Map<string, number>();
  const firstRuns = new Map<string, RunPage>();
  let notice = "";
  const read = () => ({
    rows,
    connection,
    old,
    /** Whether a message can join the running turn or go to a fresh agent, as last heard. */
    deliveries,
    generation,
    notice,
    pending: new Set(pending),
    starting: new Set(
      [...rows.values()]
        .filter((row) => awaitingSummary.has(row.id) || row.data.lastRun?.outcome === "starting")
        .map((row) => row.id),
    ),
  });
  let snapshot = read();
  function publish() {
    snapshot = read();
    for (const listen of listeners) listen();
  }
  function keep(schedule: Schedule) {
    const detail = detailOf(schedule);
    known.set(schedule.id, detail);
    readIn.set(schedule.id, generation);
    return detail;
  }
  function forget(id: string) {
    known.delete(id);
    readIn.delete(id);
    firstRuns.delete(id);
  }
  let active = 0;
  const queue = new Set<() => void>();
  const shared = new Map<
    Row,
    { read: Promise<Detail>; controller: AbortController; users: number }
  >();
  function invalidate() {
    generation++;
    for (const entry of shared.values()) entry.controller.abort();
    shared.clear();
    awaitingSummary.clear();
    if (pending.size) notice = uncertain;
    pending.clear();
  }
  function sync(status: ConnectionStatus) {
    const next =
      status.source === "sample"
        ? 0
        : status.live && status.state.state === "connected"
          ? status.state.connection
          : undefined;
    if (next === connection) return;
    invalidate();
    connection = next;
    rows = new Map([...rows].map(([id, row]) => [id, { ...row }]));
    old =
      status.source === "server" &&
      status.state.state === "connected" &&
      !status.state.features.includes("schedule-checks");
    if (status.source === "sample") deliveries = true;
    else if (status.state.state === "connected")
      deliveries = status.state.features.includes(scheduleDeliveryFeature);
    publish();
  }
  function apply(entities: readonly Entity[], reset = false) {
    if (reset) {
      invalidate();
      rows = new Map();
    }
    let changed = reset;
    for (const entity of entities) {
      if (entity.kind !== "schedule" || !scheduleIdSchema.safeParse(entity.id).success) continue;
      const before = rows.get(entity.id);
      if (before && before.seq >= entity.seq) continue;
      if (!changed) rows = new Map(rows);
      changed = true;
      awaitingSummary.delete(entity.id);
      if ("removed" in entity.data) {
        rows.delete(entity.id);
        forget(entity.id);
      } else rows.set(entity.id, { ...entity, data: entity.data });
    }
    if (reset) for (const id of known.keys()) if (!rows.has(id)) forget(id);
    if (changed) {
      if (rows.size > 100) {
        rows = new Map([...rows].slice(-100));
        for (const id of awaitingSummary) if (!rows.has(id)) awaitingSummary.delete(id);
      }
      publish();
    }
  }
  async function call<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    if (connection === undefined || old)
      throw new ScheduleError(old ? updateAdvice : "Disconnected");
    const on = connection;
    const version = generation;
    const reply = await request(method, params);
    if (
      version !== generation ||
      reply.outcome === "failure" ||
      (reply.outcome === "result" && on !== reply.connection)
    )
      throw new ScheduleError("No reply from the server.", "lost");
    if (reply.outcome === "error") {
      if (reply.code === "unknown_method") {
        old = true;
        publish();
        throw new ScheduleError(updateAdvice);
      }
      throw new ScheduleError(reply.message, reply.code);
    }
    return reply.result;
  }
  async function limited<T>(row: Row, signal: AbortSignal, load: () => Promise<T>) {
    const version = generation;
    const valid = () => !signal.aborted && version === generation && rows.get(row.id) === row;
    if (active >= 4)
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          queue.delete(start);
          reject(new ScheduleError("Automation changed."));
        };
        const start = () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        };
        if (signal.aborted) return cancel();
        queue.add(start);
        signal.addEventListener("abort", cancel, { once: true });
      });
    else active++;
    try {
      if (!valid()) throw new ScheduleError("Automation changed.");
      const value = await load();
      if (!valid()) throw new ScheduleError("Automation changed.");
      return value;
    } finally {
      const next = queue.values().next().value;
      if (next) {
        queue.delete(next);
        next();
      } else active--;
    }
  }
  function get(row: Row, signal: AbortSignal) {
    return limited(row, signal, async () => {
      const { schedule } = await call("schedules.get", { id: row.id });
      if (schedule.id !== row.id) throw new ScheduleError("Unexpected automation.");
      return schedule;
    });
  }
  function currentDetail(id: string) {
    const value = known.get(id);
    return value?.updatedAt === rows.get(id)?.data.updatedAt ? value : undefined;
  }
  /** The automation of a row, read once for as long as the row says it did not change. */
  function detail(row: Row, signal: AbortSignal): Promise<Detail> {
    const held = currentDetail(row.id);
    if (held && readIn.get(row.id) === generation) return Promise.resolve(held);
    let entry = shared.get(row);
    if (!entry) {
      const controller = new AbortController();
      entry = {
        controller,
        users: 0,
        read: get(row, controller.signal).then((schedule) => {
          const value = keep(schedule);
          publish();
          return value;
        }),
      };
      shared.set(row, entry);
      void entry.read.catch(() => {
        if (shared.get(row) === entry) shared.delete(row);
      });
    }
    const current = entry;
    current.users++;
    signal.addEventListener(
      "abort",
      () => {
        if (--current.users === 0) {
          current.controller.abort();
          if (shared.get(row) === current) shared.delete(row);
        }
      },
      { once: true },
    );
    return current.read;
  }
  async function write<M extends Exclude<Method, "schedules.get" | "schedules.runs">>(
    row: Row | undefined,
    method: M,
    params: Params<M>,
  ) {
    const key = row?.id ?? "";
    if (method === "schedules.runNow" && snapshot.starting.has(key))
      throw new ScheduleError("A run is starting.", "busy");
    if ((row && rows.get(key) !== row) || ("id" in params && params.id !== key) || pending.has(key))
      throw new ScheduleError("Automation changed or busy.");
    const version = generation;
    pending.add(key);
    notice = "";
    publish();
    try {
      const result = await call(method, params);
      if (
        "run" in result &&
        result.run.schedule === key &&
        result.run.outcome === "starting" &&
        rows.get(key) === row
      )
        awaitingSummary.add(key);
      if ("schedule" in result && version === generation) keep(result.schedule);
      return result;
    } catch (error) {
      if (error instanceof ScheduleError && error.code === "lost") {
        notice = uncertain;
        throw new ScheduleError(uncertain);
      }
      throw error;
    } finally {
      if (version === generation) pending.delete(key);
      publish();
    }
  }
  return {
    sample,
    apply,
    sync,
    get,
    detail,
    write,
    lastSession: (row: Row, signal: AbortSignal) =>
      limited(row, signal, async () => {
        const { runs } = await call("schedules.runs", { id: row.id, limit: 1 });
        const run = runs[0];
        return run?.schedule === row.id &&
          run.startedAt === row.data.lastRun?.at &&
          run.outcome === "started"
          ? run.session
          : null;
      }),
    /** Fifty runs, newest first, of those before `before`. */
    runs: (row: Row, signal: AbortSignal, before?: string): Promise<RunPage> =>
      limited(row, signal, async () => {
        const page = await call("schedules.runs", {
          id: row.id,
          limit: 50,
          ...(before && { before }),
        });
        if (!before) firstRuns.set(row.id, page);
        return page;
      }),
    /** The newest runs last read for an automation, kept while its connection is away. */
    knownRuns: (id: string) => firstRuns.get(id),
    /** The details last read for an automation, kept while its connection is away. */
    known: currentDetail,
    snapshot: () => snapshot,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type Schedules = ReturnType<typeof createSchedules>;
export function mergeRuns(previous: ScheduleRun[], incoming: ScheduleRun[]) {
  return [...new Map([...previous, ...incoming].map((run) => [run.id, run])).values()]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 200);
}
