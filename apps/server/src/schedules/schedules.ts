import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  errorCode,
  permissionModes,
  type ParsedParams,
  type PermissionMode,
  type Result,
  type Schedule,
  type ScheduleRun,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import { MethodError } from "../method-error.ts";
import { inTransaction } from "../session-store.ts";
import { sender, type Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { noScheduleMode, startMode } from "../tools/session-tools.ts";
import { DeliveryBlockedByMove, scheduleDelivery, type Scheduled } from "./delivery.ts";
import { newId, ScheduleStore } from "./store.ts";
import { checkTime, nextTime } from "./time.ts";

interface Options {
  db: DatabaseSync;
  directory: Directory;
  sessions: Sessions;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
  check: (params: ParsedParams<"sessions.start">) => Promise<void>;
  start: (params: ParsedParams<"sessions.start">) => Promise<Result<"sessions.start">>;
  send: (
    params: ParsedParams<"sessions.send">,
  ) => Result<"sessions.send"> | Promise<Result<"sessions.send">>;
}

function failureReason(error: MethodError) {
  if (error.code === errorCode.sessionArchived) return "the session is archived";
  if (error.code === errorCode.queueFull) return "the session's queue is full";
  if (error.message === noScheduleMode) return noScheduleMode;
  return Object.values(errorCode).find((code) => code === error.code) ?? "the run failed";
}

function checkFuture(time: Schedule["trigger"]["time"], now: number) {
  if (time.kind === "once" && time.at <= now)
    throw new MethodError(errorCode.invalidParams, "its time has passed");
}

interface Job {
  held?: boolean;
  schedule: Schedule;
  run: ScheduleRun;
}

export class Schedules {
  #options: Options;
  #store: ScheduleStore;
  #clock: SessionClock;
  #waiting: Job[] = [];
  #recovering = true;
  #active = new Map<Job, Promise<void>>();
  #stop = new AbortController();
  #rearm!: () => void;

  constructor(options: Options) {
    this.#options = options;
    this.#clock = options.clock;
    this.#store = new ScheduleStore(options.db);
  }

  load(rearm: () => void) {
    this.#rearm = rearm;
    const ids = this.#store.ids();
    const interrupted = inTransaction(this.#options.db, () => {
      const runs = this.#store.interrupt(this.#clock.now());
      for (const id of ids) this.#store.prune(id);
      return runs;
    });
    for (const job of this.#store.heldForMoves()) this.#waiting.push({ ...job, held: true });
    for (const run of interrupted) this.#log(run);
    for (const id of ids) this.#publish(id);
    this.#rearm();
  }

  async close() {
    this.#stop.abort();
    this.#waiting = [];
    await Promise.all(this.#active.values());
  }

  #publish(id: string) {
    const schedule = this.#store.find(id);
    if (!schedule) return;
    const { enabled, nextDueAt, updatedAt } = schedule;
    this.#options.directory.put({
      kind: "schedule",
      id,
      data: { enabled, nextDueAt, updatedAt, lastRun: this.#store.latest(id) },
    });
  }

  #log(run: ScheduleRun) {
    this.#options.log(`Schedule ${run.schedule} ${run.outcome} due at ${run.dueAt}`);
  }

  archive(sessions: string[]) {
    const now = this.#clock.now();
    const changed = sessions.flatMap((id) => this.#store.archive(id, now));
    return () => {
      for (const id of changed) this.#publish(id);
      if (changed.length) this.#rearm();
    };
  }

  #target(target: Schedule["target"], creator: Schedule["createdBy"]) {
    const { sessions } = this.#options;
    if (target.kind === "self" && sessions.scheduleTarget(target.session).parent)
      throw new MethodError(errorCode.invalidParams, "A schedule cannot send to a subagent");
    if (creator.kind === "agent") {
      const record = sessions.scheduleTarget(creator.session);
      if (
        target.kind === "self"
          ? target.session !== creator.session
          : target.project !== record.project
      )
        throw new MethodError(
          errorCode.invalidParams,
          "Choose your own session or a new session in its project",
        );
    }
  }

  async create(
    params: ParsedParams<"schedules.create">,
    createdBy: Schedule["createdBy"] = { kind: "person" },
  ) {
    this.#store.checkRoom(createdBy);
    checkTime(params.trigger.time, this.#clock.now());
    this.#target(params.target, createdBy);
    if (params.target.kind === "new") {
      await this.#options.check(params.target);
      this.#store.checkRoom(createdBy);
      this.#target(params.target, createdBy);
    }
    let modeCap: PermissionMode | null = null;
    if (createdBy.kind === "agent") {
      if (this.#options.sessions.scheduleTarget(createdBy.session).archivedAt !== null)
        throw new MethodError(errorCode.sessionArchived, "The creating session is archived");
      modeCap = this.#options.sessions.creatorMode(createdBy.session);
    }
    const now = this.#clock.now();
    if (params.enabled) checkFuture(params.trigger.time, now);
    return this.#save({
      ...params,
      id: newId(),
      createdBy,
      modeCap,
      createdAt: now,
      updatedAt: now,
      disabledReason: null,
      nextDueAt: params.enabled ? nextTime(params.trigger.time, now) : null,
    });
  }

  async update({ id, ...changes }: ParsedParams<"schedules.update">) {
    let old = this.#store.get(id);
    if (changes.trigger) checkTime(changes.trigger.time, this.#clock.now());
    else if (changes.enabled) checkFuture(old.trigger.time, this.#clock.now());
    if (changes.target || (changes.enabled && !old.enabled)) {
      let target = changes.target ?? old.target;
      this.#target(target, old.createdBy);
      while (target.kind === "new") {
        await this.#options.check(target);
        old = this.#store.get(id);
        const current = changes.target ?? old.target;
        this.#target(current, old.createdBy);
        if (isDeepStrictEqual(target, current)) break;
        target = current;
      }
    }
    const now = this.#clock.now();
    const schedule = { ...old, ...changes, updatedAt: now };
    const { time } = schedule.trigger;
    if (schedule.enabled && (changes.enabled || changes.trigger)) checkFuture(time, now);
    if (!schedule.enabled) schedule.nextDueAt = null;
    else if (!old.enabled || !isDeepStrictEqual(old.trigger, schedule.trigger)) {
      schedule.disabledReason = null;
      schedule.nextDueAt = nextTime(time, now);
    }
    return this.#save(schedule);
  }

  #save(schedule: Schedule) {
    this.#store.save(schedule);
    this.#publish(schedule.id);
    this.#rearm();
    return { schedule };
  }

  get(id: string) {
    return { schedule: this.#store.get(id) };
  }

  delete(id: string) {
    inTransaction(this.#options.db, () => this.#store.remove(id));
    this.#waiting = this.#waiting.filter((job) => job.schedule.id !== id);
    this.#options.directory.put({ kind: "schedule", id, data: { removed: true } });
    this.#rearm();
    return {};
  }

  runs(params: ParsedParams<"schedules.runs">) {
    return this.#store.runs(params);
  }

  runNow(id: string) {
    const schedule = this.#store.get(id);
    if (this.#store.busy(id)) throw new MethodError(errorCode.busy, "A run is starting");
    const now = this.#clock.now();
    const run = this.#claim(schedule, now, now, true);
    this.#pump();
    return { run: { ...run } };
  }

  hasDelivery(session: string) {
    const targets = ({ schedule: { target }, run }: Job) =>
      target.kind === "self" ? target.session === session : run.session === session;
    return (
      this.#waiting.some((job) => !job.held && targets(job)) ||
      Array.from(this.#active.keys()).some(targets)
    );
  }

  resumeMoves(recovered = false) {
    if (recovered) this.#recovering = false;
    if (this.#recovering || this.#stop.signal.aborted) return;
    for (const job of this.#waiting) {
      if (job.held && !this.#options.sessions.moveBlocksDelivery(job.schedule.target))
        job.held = false;
    }
    this.#pump();
  }

  earliest() {
    return this.#store.earliest();
  }

  wake() {
    if (this.#stop.signal.aborted) return;
    for (const row of this.#store.due(this.#clock.now())) {
      const schedule = this.#store.find(String(row.id));
      const now = this.#clock.now();
      const due = Number(row.next_due_at);
      if (schedule?.enabled && schedule.nextDueAt === due && due <= now)
        this.#claim(schedule, due, now, false);
    }
    this.#pump();
  }

  #claim(schedule: Schedule, dueAt: number, now: number, manual: boolean) {
    const missed = now - dueAt > 12 * 3600_000;
    const run: ScheduleRun = {
      id: newId(),
      schedule: schedule.id,
      dueAt,
      startedAt: now,
      endedAt: missed ? now : null,
      outcome: missed ? "missed" : "starting",
      session: null,
      reason: missed ? "more than 12 hours late" : null,
      manual,
    };
    const held = !missed && this.#options.sessions.moveBlocksDelivery(schedule.target);
    const inserted = inTransaction(this.#options.db, () => {
      if (!manual) this.#store.advance(schedule.id, nextTime(schedule.trigger.time, now, dueAt));
      if (!this.#store.insert(run)) return false;
      if (held) this.#store.holdForMove(run.id, schedule);
      return true;
    });
    if (inserted) {
      if (missed) this.#log(run);
      else this.#waiting.push({ schedule, run, held });
    }
    this.#publish(schedule.id);
    return run;
  }

  #pump() {
    if (this.#stop.signal.aborted) return;
    this.#waiting.sort((a, b) => a.run.dueAt - b.run.dueAt);
    while (this.#active.size < 4 && this.#waiting.length) {
      const next = this.#waiting.findIndex((job) => !job.held);
      if (next < 0) break;
      const job = this.#waiting.splice(next, 1)[0]!;
      const work = this.#run(job)
        .then((blocked) => {
          this.#active.delete(job);
          if (blocked && !this.#stop.signal.aborted && this.#store.find(job.schedule.id)) {
            this.#store.holdForMove(job.run.id, job.schedule);
            job.held = this.#options.sessions.moveBlocksDelivery(job.schedule.target);
            this.#waiting.push(job);
          }
          this.#rearm();
          this.#pump();
        })
        .catch(this.#options.fail);
      this.#active.set(job, work);
    }
  }

  #mode(agent: string, creator: string, cap: PermissionMode, requested?: PermissionMode) {
    const { sessions } = this.#options;
    const current = sessions.creatorMode(creator);
    const ceiling = permissionModes.indexOf(current) < permissionModes.indexOf(cap) ? current : cap;
    return startMode(sessions.conversation(), agent, ceiling, requested, "schedule");
  }

  async #run({ schedule, run }: Job) {
    const { target, createdBy, modeCap } = schedule;
    const signal = this.#stop.signal;
    const from =
      createdBy.kind === "agent"
        ? { [sender]: { session: createdBy.session, signal, ceiling: modeCap! } }
        : {};
    const delivery: Scheduled = {
      id: schedule.id,
      signal,
      created: (id) => {
        this.#store.created(run.id, id);
        run.session = id;
      },
      accepted: () => {
        run.endedAt = this.#clock.now();
        run.outcome = target.kind === "new" ? "started" : "sent";
        this.#store.finish(run);
      },
    };
    const source = { ...from, [scheduleDelivery]: delivery };
    try {
      if (target.kind === "new") {
        if (createdBy.kind === "agent")
          delivery.mode = () => this.#mode(target.agent, createdBy.session, modeCap!, target.mode);
        const { worktree } = target;
        const result = await this.#options.start({
          ...target,
          ...source,
          ...(worktree && { worktree: { ...worktree, hint: worktree.hint ?? schedule.name } }),
        });
        run.session = result.session.id;
      } else {
        const record = this.#options.sessions.scheduleTarget(target.session);
        run.session = target.session;
        if (record.archivedAt !== null)
          throw new MethodError(errorCode.sessionArchived, "the session is archived");
      }
      if (signal.aborted) return;
      await this.#options.send({
        session: run.session,
        text: schedule.prompt,
        delivery: "queue",
        ...source,
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof DeliveryBlockedByMove) return true;
      if (!(error instanceof MethodError)) throw error;
      const archived = error.code === errorCode.sessionArchived;
      const gone =
        target.kind === "self" &&
        error.code === errorCode.notFound &&
        !this.#store.hasSession(target.session);
      run.endedAt = this.#clock.now();
      run.outcome = archived ? "skipped" : "failed";
      run.reason = gone ? "its session no longer exists" : failureReason(error);
      inTransaction(this.#options.db, () => {
        this.#store.finish(run);
        if (!gone) return;
        const current = this.#store.find(schedule.id);
        if (current && isDeepStrictEqual(current.target, target))
          this.#store.save({
            ...current,
            enabled: false,
            updatedAt: this.#clock.now(),
            nextDueAt: null,
            disabledReason: run.reason,
          });
      });
    }
    this.#log(run);
    this.#publish(schedule.id);
  }
}
