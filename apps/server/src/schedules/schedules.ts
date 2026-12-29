import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  errorCode,
  permissionModes,
  type ParsedParams,
  type PermissionMode,
  type Schedule,
  type ScheduleRun,
} from "@whaleshark/protocol";
import type { AgentProcessRecorder } from "../agent-records.ts";
import type { EnvironmentReader } from "../agent-environment.ts";
import type { GitTargets } from "../git-target.ts";
import type { Directory } from "../directory.ts";
import { PatientDatabase, requireDurableWrite } from "../full-disk.ts";
import { MethodError } from "../method-error.ts";
import { inTransaction } from "../session-store.ts";
import {
  SessionLimitError,
  activeSender,
  defaultModeNotOffered,
  sender,
  type SentBy,
  type Sessions,
} from "../sessions.ts";
import type { ScheduledThreads, ThreadPlace } from "../missions/scheduled.ts";
import type { SessionClock } from "../timeline.ts";
import {
  checkDepth,
  checkValues,
  countStart,
  noScheduleMode,
  startMode,
} from "../tools/session-tools.ts";
import { prefix, report, runCheck, stdoutLimit } from "./check.ts";
import {
  DeliveryBlockedByMove,
  deliverPrompt,
  type DeliverySessions,
  scheduleChoices,
  scheduleDelivery,
  storedTarget,
  type Scheduled,
} from "./delivery.ts";
import type { ScopeStarter } from "./scope.ts";
import { newId, ScheduleStore, scriptCheck, type HeldReport } from "./store.ts";
import { latestStart, runPlaces, ScheduleLimitError, onceRange } from "./limits.ts";
import { checkTime, nextTime } from "./time.ts";

interface Options extends DeliverySessions {
  processes: AgentProcessRecorder;
  shell: () => string;
  environment: EnvironmentReader;
  folder: GitTargets["workingFolder"];
  /** Throws while the project that a session belongs to is paused. */
  refusePaused?: (session: string) => void;
  /** The automations whose runs are threads of a project. */
  threads?: ScheduledThreads;
  /** What gives a check script a scope of its own. Without it the script runs as a plain child. */
  scope?: () => ScopeStarter | undefined;
  db: DatabaseSync;
  directory: Directory;
  sessions: Sessions;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
  check: (params: ParsedParams<"sessions.start">) => Promise<void>;
}

function failureReason(error: MethodError) {
  if (error.code === errorCode.sessionArchived) return "the session is archived";
  if (error.code === errorCode.projectPaused) return pausedReason;
  if (error.code === errorCode.queueFull) return "the session's queue is full";
  if (error.message === noScheduleMode || error.message === defaultModeNotOffered)
    return error.message;
  return Object.values(errorCode).find((code) => code === error.code) ?? "the run failed";
}

function checkFuture(time: Schedule["trigger"]["time"], now: number) {
  if (time.kind === "once" && time.at <= now)
    throw new ScheduleLimitError(errorCode.invalidParams, "its time has passed", onceRange);
}

function pastDeadline(schedule: Schedule, dueAt: number, now: number) {
  const { time } = schedule.trigger;
  return now - (time.kind === "once" ? time.at : dueAt) > latestStart;
}

const tooLate = "it did not run, its time was more than 12 hours ago";
const pausedReason = "the project is paused";
const passedInPause = "its time passed while the project was paused";
const passedInArchive = "its time passed while its session was archived";
const stillWaits = "the run before it still waits for a place in the project";
const noNextTime = "its next time cannot be worked out on this computer. Choose its times again";

const changedMeanwhile = () =>
  new MethodError(errorCode.conflict, "The automation changed in the meantime");

function checkUnchanged(schedule: Schedule, updatedAt: number | undefined) {
  if (updatedAt !== undefined && schedule.updatedAt !== updatedAt) throw changedMeanwhile();
}

function checkSession({ target, createdBy }: Schedule) {
  if (target.kind === "self") return target.session;
  return createdBy.kind === "agent" ? createdBy.session : undefined;
}

interface Job {
  /** It waits for the move of a worktree, or for room in its project. */
  held?: boolean;
  /** It has a place in its project, which counts there. */
  placed?: boolean;
  counted?: boolean;
  report?: HeldReport;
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
  #looksForRoom = false;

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
      for (const id of ids) {
        this.#recoverOnce(id);
        this.#store.prune(id);
      }
      return runs;
    });
    for (const job of this.#store.heldForMoves()) this.#waiting.push({ ...job, held: true });
    for (const run of interrupted) this.#log(run);
    for (const id of ids) this.#publish(id);
    this.#rearm();
  }

  #recoverOnce(id: string) {
    const schedule = this.#store.get(id);
    const { time } = schedule.trigger;
    if (time.kind !== "once" || !schedule.enabled || schedule.nextDueAt !== null) return;
    const run = this.#store.latestTimed(id);
    if (run?.outcome !== "interrupted" && run?.outcome !== "missed") return;
    const now = this.#clock.now();
    const late = run.outcome === "missed" || now - time.at > latestStart;
    if (run.session) this.#turnOff(schedule, "the server stopped while it started");
    else if (late) this.#turnOff(schedule, tooLate);
    else if (run.dueAt !== time.at)
      this.#turnOff(schedule, "it did not run, the server stopped twice");
    else this.#store.advance(id, Math.max(now, run.dueAt + 1));
  }

  #turnOff(schedule: Schedule, disabledReason: string | null) {
    this.#store.save({
      ...schedule,
      enabled: false,
      updatedAt: Math.max(this.#clock.now(), schedule.updatedAt + 1),
      nextDueAt: null,
      disabledReason,
    });
  }

  /** Refuses a schedule that continues a session of a paused project, or that one made. */
  #refusePaused({ target, createdBy }: Schedule) {
    if (target.kind === "self") this.#options.refusePaused?.(target.session);
    if (createdBy.kind === "agent") this.#options.refusePaused?.(createdBy.session);
  }

  #isPaused(schedule: Schedule): boolean {
    try {
      this.#refusePaused(schedule);
      return false;
    } catch (error) {
      if (error instanceof MethodError && error.code === errorCode.projectPaused) return true;
      throw error;
    }
  }

  /** Whether a check runs or a prompt is being delivered. */
  get busy(): boolean {
    return this.#active.size > 0;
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

  #log(run: ScheduleRun, detail = "") {
    this.#options.log(`Schedule ${run.schedule} ${run.outcome} due at ${run.dueAt}${detail}`);
  }

  /** Runs in the caller's transaction. What it returns publishes the change and is for after the commit. */
  archive(sessions: string[]) {
    const now = this.#clock.now();
    const changed = sessions.flatMap((id) => this.#store.archive(id, now));
    return () => this.#announce(changed);
  }

  /** Runs in the caller's transaction. What it returns publishes the change and is for after the commit. */
  unarchive(sessions: string[]) {
    const now = this.#clock.now();
    const lines: string[] = [];
    const changed = sessions.flatMap((id) => this.#store.offByArchiving(id));
    for (const schedule of changed) {
      const { time } = schedule.trigger;
      if (time.kind === "once" && time.at <= now) {
        this.#turnOff(schedule, passedInArchive);
        continue;
      }
      let nextDueAt: number | null;
      try {
        nextDueAt = nextTime(time, now);
      } catch (error) {
        this.#turnOff(schedule, noNextTime);
        const problem = error instanceof Error ? error.message : String(error);
        lines.push(`Schedule ${schedule.id} stays off after its session came back: ${problem}`);
        continue;
      }
      this.#store.save({
        ...schedule,
        enabled: true,
        nextDueAt,
        updatedAt: Math.max(now, schedule.updatedAt + 1),
        disabledReason: null,
      });
    }
    return () => {
      for (const line of lines) this.#options.log(line);
      this.#announce(changed.map(({ id }) => id));
    };
  }

  #announce(changed: string[]) {
    for (const id of changed) this.#publish(id);
    if (changed.length) this.#rearm();
  }

  #target(target: Schedule["target"], creator: Schedule["createdBy"]) {
    const { sessions } = this.#options;
    if (target.kind === "self" && sessions.scheduleTarget(target.session).parent)
      throw new MethodError(errorCode.invalidParams, "An automation cannot send to a subagent");
    if (creator.kind === "agent") {
      const record = sessions.scheduleTarget(creator.session);
      if (record.parent)
        throw new MethodError(errorCode.notAllowed, "A subagent cannot make an automation");
      if (target.kind === "new") checkDepth(sessions.conversation(), creator.session);
      const mission = this.#missionOf({ target, createdBy: creator });
      if (mission !== undefined && target.kind === "new")
        this.#options.threads!.checkFolder(mission, target);
      else if (
        target.kind === "self"
          ? target.session !== creator.session
          : target.project !== record.project
      )
        throw new MethodError(
          errorCode.invalidParams,
          "Choose your own session or a new session in its folder",
        );
    }
  }

  async create(
    params: ParsedParams<"schedules.create">,
    createdBy: Schedule["createdBy"] = { kind: "person" },
    from?: SentBy,
    confirm?: () => Promise<void>,
  ) {
    this.#store.checkRoom(createdBy);
    checkTime(params.trigger.time, this.#clock.now());
    this.#target(params.target, createdBy);
    if (params.target.kind === "new") {
      await this.#options.check({ ...params.target, ...from });
    }
    await confirm?.();
    if (from) activeSender(from);
    this.#store.checkRoom(createdBy);
    this.#target(params.target, createdBy);
    let modeCap: PermissionMode | null = null;
    if (createdBy.kind === "agent") {
      if (this.#options.sessions.scheduleTarget(createdBy.session).archivedAt !== null)
        throw new MethodError(errorCode.sessionArchived, "The creating session is archived");
      modeCap = this.#options.sessions.creatorMode(createdBy.session);
    }
    const now = this.#clock.now();
    if (params.enabled) checkFuture(params.trigger.time, now);
    const { script, ...definition } = params;
    return this.#save({
      ...definition,
      target: storedTarget(definition.target),
      check: scriptCheck(script),
      id: newId(),
      createdBy,
      modeCap,
      createdAt: now,
      updatedAt: now,
      disabledReason: null,
      nextDueAt: params.enabled ? nextTime(params.trigger.time, now) : null,
    });
  }

  async update(
    params: ParsedParams<"schedules.update">,
    confirm?: (proposal: Schedule, current: Schedule) => Promise<void>,
  ) {
    if (params.approveScript) {
      const schedule = this.#store.get(params.id);
      if (schedule.check?.sha256 !== params.scriptSha256)
        throw new MethodError(errorCode.conflict, "The check script has changed");
      return { schedule };
    }
    const { id, script, ifUpdatedAt, ...changes } = params;
    let old = this.#store.get(id);
    checkUnchanged(old, ifUpdatedAt);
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
    if (confirm) {
      await confirm(this.#changed(old, script, changes), old);
      const { nextDueAt: _, ...current } = this.#store.get(id);
      const { nextDueAt: __, ...asked } = old;
      if (!isDeepStrictEqual(current, asked)) throw changedMeanwhile();
      old = this.#store.get(id);
    }
    checkUnchanged(old, ifUpdatedAt);
    return this.#save(this.#changed(old, script, changes));
  }

  #changed(
    old: Schedule,
    script: string | null | undefined,
    changes: Partial<Pick<Schedule, "name" | "enabled" | "prompt" | "trigger" | "target">>,
  ): Schedule {
    const now = this.#clock.now();
    const schedule = {
      ...old,
      ...changes,
      target: storedTarget(changes.target ?? old.target, old.target),
      updatedAt: Math.max(now, old.updatedAt + 1),
    };
    if (script !== undefined && script !== old.check?.script) schedule.check = scriptCheck(script);
    const { time } = schedule.trigger;
    if (schedule.enabled && (changes.enabled || changes.trigger)) checkFuture(time, now);
    if (!schedule.enabled) schedule.nextDueAt = null;
    else if (!old.enabled || !isDeepStrictEqual(old.trigger, schedule.trigger)) {
      schedule.disabledReason = null;
      schedule.nextDueAt = nextTime(time, now);
    }
    return schedule;
  }

  #save(schedule: Schedule) {
    const { sessions } = this.#options;
    const { target } = schedule;
    sessions.checkProject(
      target.kind === "new" ? target.project : sessions.scheduleTarget(target.session).project,
    );
    inTransaction(this.#options.db, () => {
      requireDurableWrite(this.#options.db);
      this.#store.save(schedule);
    });
    this.#publish(schedule.id);
    this.#rearm();
    return { schedule };
  }

  get(id: string) {
    return { schedule: this.#store.get(id) };
  }

  name(id: string): string | undefined {
    return this.#store.find(id)?.name;
  }

  /** Those of a folder, and with `maker` also those that this session made for another one. */
  visible(project: string, only?: string, maker?: string) {
    const ids = only === undefined ? this.#store.ids().sort() : [only];
    return ids.flatMap((id) => {
      const schedule = this.#store.find(id);
      if (!schedule) return [];
      const { target, createdBy } = schedule;
      const owner =
        target.kind === "new" ? target.project : this.#store.sessionProject(target.session);
      const isOwn = createdBy.kind === "agent" && createdBy.session === maker;
      return owner === project || isOwn ? [{ schedule, lastRun: this.#store.latest(id) }] : [];
    });
  }

  delete(id: string) {
    this.#delete([id]);
    return {};
  }

  deleteProject(project: string) {
    this.#delete(this.visible(project).map(({ schedule }) => schedule.id));
  }

  #delete(ids: string[]) {
    if (!ids.length) return;
    const { db, directory } = this.#options;
    inTransaction(db, () => {
      requireDurableWrite(db);
      for (const id of ids) this.#store.remove(id);
    });
    this.#waiting = this.#waiting.filter((job) => !ids.includes(job.schedule.id));
    for (const id of ids) directory.put({ kind: "schedule", id, data: { removed: true } });
    this.#rearm();
  }

  runs(params: ParsedParams<"schedules.runs">) {
    return this.#store.runs(params);
  }

  runNow(id: string, source: "manual" | "tool" = "manual") {
    const schedule = this.#store.get(id);
    this.#refusePaused(schedule);
    if (this.#store.busy(id)) {
      if (
        this.#active.size === runPlaces &&
        this.#waiting.some((job) => !job.held && job.schedule.id === id)
      )
        throw new ScheduleLimitError(
          errorCode.busy,
          "A run is starting",
          `all ${runPlaces} run places occupied`,
        );
      throw new MethodError(errorCode.busy, "A run is starting");
    }
    const now = this.#clock.now();
    const run = this.#claim(schedule, now, now, source);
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
    this.#endClosed();
    this.#sort();
    const before: Job[] = [];
    for (const job of this.#waiting) {
      if (job.held && !this.#isHeld(job.schedule, before)) job.held = false;
      before.push(job);
    }
    this.#pump();
  }

  /** Room may have come free in a project, or it was paused or archived. */
  roomChanged() {
    if (this.#looksForRoom || !this.#waiting.length) return;
    this.#looksForRoom = true;
    void Promise.resolve()
      .then(() => {
        this.#looksForRoom = false;
        this.resumeMoves();
      })
      .catch(this.#options.fail);
  }

  #missionOf(schedule: Pick<Schedule, "target" | "createdBy">) {
    return this.#options.threads?.missionOf(schedule);
  }

  /** How many places of a project are for runs that go before and have none yet. */
  #claimed(mission: string, before: readonly Job[]) {
    const running = [...this.#active.keys()].filter(({ placed }) => !placed);
    return [...running, ...before].filter(
      ({ schedule }) =>
        this.#missionOf(schedule) === mission &&
        !this.#options.sessions.moveBlocksDelivery(schedule.target),
    ).length;
  }

  #isHeld(schedule: Schedule, before: readonly Job[]) {
    if (this.#options.sessions.moveBlocksDelivery(schedule.target)) return true;
    const threads = this.#options.threads;
    const mission = threads?.missionOf(schedule);
    if (!threads || mission === undefined || threads.isClosed(mission)) return false;
    return !threads.hasRoom(mission, this.#claimed(mission, before));
  }

  /** Ends the runs that waited in a project when it was paused or archived. */
  #endClosed() {
    const { threads, fail } = this.#options;
    const isOver = ({ schedule }: Job) => {
      const mission = this.#missionOf(schedule);
      return mission !== undefined && threads!.isClosed(mission);
    };
    const over = this.#waiting.filter(isOver);
    if (!over.length) return;
    this.#waiting = this.#waiting.filter((job) => !over.includes(job));
    for (const job of over) this.#run(job).catch(fail);
  }

  /** The run of an automation that waits for room, unless it has waited too long and ends here. */
  #waitsForRoom(schedule: Schedule, now: number): Job | undefined {
    const job = this.#waiting.find(
      (job) =>
        job.held &&
        job.schedule.id === schedule.id &&
        this.#missionOf(job.schedule) !== undefined &&
        !this.#options.sessions.moveBlocksDelivery(job.schedule.target),
    );
    if (!job || !this.#isTooLate(job, now)) return job;
    this.#waiting = this.#waiting.filter((other) => other !== job);
    this.#miss(job, now);
    return undefined;
  }

  #isTooLate({ schedule, run, report }: Job, now: number) {
    if (run.session) return false;
    const mayWaitForRoom = this.#missionOf(schedule) !== undefined;
    if (!mayWaitForRoom && (run.manual || report)) return false;
    return run.manual ? now - run.dueAt > latestStart : pastDeadline(schedule, run.dueAt, now);
  }

  #miss({ schedule, run }: Job, now: number) {
    run.endedAt = now;
    run.outcome = "missed";
    run.reason = "more than 12 hours late";
    inTransaction(this.#options.db, () => {
      this.#store.finish(run);
      if (this.#store.has(schedule.id)) this.#recoverOnce(schedule.id);
    });
    this.#log(run);
    this.#publish(schedule.id);
  }

  earliest() {
    const next = this.#store.earliest();
    const { db } = this.#options;
    if (
      next !== undefined &&
      next <= this.#clock.now() &&
      db instanceof PatientDatabase &&
      db.isFull()
    )
      return this.#clock.now() + 60_000;
    return next;
  }

  wake() {
    if (this.#stop.signal.aborted) return;
    this.#undoFastClock();
    for (const row of this.#store.due(this.#clock.now())) {
      const schedule = this.#store.find(String(row.id));
      const now = this.#clock.now();
      const due = Number(row.next_due_at);
      if (schedule?.enabled && schedule.nextDueAt === due && due <= now)
        try {
          this.#claim(schedule, due, now, "timed");
        } catch (error) {
          if (!(error instanceof MethodError) || error.code !== errorCode.storageFull) throw error;
          break;
        }
    }
    this.#pump();
  }

  #undoFastClock() {
    const now = this.#clock.now();
    for (const { id, trigger, nextDueAt } of this.#store.later(now)) {
      if (trigger.time.kind === "once" || nextDueAt === null) continue;
      const next = nextTime(trigger.time, now);
      if (next === null || next >= nextDueAt) continue;
      inTransaction(this.#options.db, () => {
        this.#store.forgetMissed(id, now);
        this.#store.advance(id, next);
      });
      this.#publish(id);
    }
  }

  #claim(schedule: Schedule, dueAt: number, now: number, source: "timed" | "manual" | "tool") {
    const manual = source !== "timed";
    const isPaused = !manual && this.#isPaused(schedule);
    const missed = !manual && !isPaused && pastDeadline(schedule, dueAt, now);
    const isBehind = !manual && !!this.#waitsForRoom(schedule, now) && !isPaused && !missed;
    const isOver = missed || isPaused || isBehind;
    const run: ScheduleRun = {
      id: newId(),
      schedule: schedule.id,
      dueAt,
      startedAt: now,
      endedAt: isOver ? now : null,
      outcome: missed ? "missed" : isOver ? "skipped" : "starting",
      session: null,
      reason: missed
        ? "more than 12 hours late"
        : isPaused
          ? pausedReason
          : isBehind
            ? stillWaits
            : null,
      manual,
    };
    const before = this.#waiting.filter((job) => job.run.dueAt <= dueAt);
    const held = !isOver && this.#isHeld(schedule, before);
    const inserted = inTransaction(this.#options.db, () => {
      requireDurableWrite(this.#options.db);
      if (source === "tool" && this.#store.recentManual(schedule.id, now))
        throw new MethodError(errorCode.busy, "Wait 60 seconds between manual runs");
      if (!manual) this.#store.advance(schedule.id, nextTime(schedule.trigger.time, now, dueAt));
      if (!this.#store.insert(run)) return false;
      if (isOver && schedule.trigger.time.kind === "once")
        this.#turnOff(schedule, isPaused ? passedInPause : isBehind ? stillWaits : tooLate);
      if (held) this.#store.holdForMove(run.id, schedule);
      return true;
    });
    if (inserted) {
      if (isOver) this.#log(run);
      else this.#waiting.push({ schedule, run, held });
    }
    this.#publish(schedule.id);
    return run;
  }

  #sort() {
    this.#waiting.sort((a, b) => a.run.dueAt - b.run.dueAt);
  }

  #pump() {
    if (this.#stop.signal.aborted) return;
    this.#sort();
    while (this.#active.size < runPlaces && this.#waiting.length) {
      const next = this.#waiting.findIndex((job) => !job.held);
      if (next < 0) break;
      const job = this.#waiting.splice(next, 1)[0]!;
      const work = this.#run(job)
        .then((blocked) => {
          this.#active.delete(job);
          if (blocked && !this.#stop.signal.aborted && this.#store.find(job.schedule.id)) {
            this.#store.holdForMove(job.run.id, job.schedule, job.report);
            job.held = true;
            this.#waiting.push(job);
          }
          this.#rearm();
          this.resumeMoves();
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

  #guard(schedule: Schedule) {
    if (this.#stop.signal.aborted || (schedule.check && !this.#store.has(schedule.id)))
      throw new MethodError("cancelled", "The automation has stopped");
    const { target, createdBy, check } = schedule;
    this.#target(target, createdBy);
    if (createdBy.kind === "agent") {
      checkValues(this.#options.sessions.conversation(), createdBy.session, [
        check?.script,
        ...scheduleChoices(target),
        target.kind === "new" && target.worktree && !target.worktree.hint
          ? schedule.name
          : undefined,
      ]);
    }
    this.#refusePaused(schedule);
    const owner = checkSession(schedule);
    const record = owner ? this.#options.sessions.scheduleTarget(owner) : undefined;
    if (record && record.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "the session is archived");
    return record;
  }

  async #folder(schedule: Schedule, beforeCheck = false) {
    const { sessions, folder } = this.#options;
    const { target } = schedule;
    const record = this.#guard(schedule);
    const resolve = () =>
      folder(target.kind === "self" ? { session: target.session } : { project: target.project });
    const { path } =
      beforeCheck && target.kind === "self" && record?.worktree
        ? await sessions.inWorktree(target.session, resolve)
        : await resolve();
    this.#guard(schedule);
    return path;
  }

  async #check(schedule: Schedule, run: ScheduleRun, script: string) {
    const { sessions, environment, shell, log } = this.#options;
    const owner = checkSession(schedule);
    const started = this.#clock.now();
    try {
      const result = await runCheck({
        processes: this.#options.processes,
        script,
        clock: this.#clock,
        signal: this.#stop.signal,
        scope: this.#options.scope?.(),
        log: (line) => log(`Schedule ${schedule.id}: ${line}`),
        prepare: async () => {
          const env = await environment();
          const cwd = await this.#folder(schedule, true);
          if (sessions.moveBlocksDelivery(schedule.target)) throw new DeliveryBlockedByMove();
          this.#store.releaseMove(run.id);
          return {
            shell: shell(),
            cwd,
            env: { ...env, WHALESHARK_SCHEDULE: schedule.id, WHALESHARK_DUE_AT: String(run.dueAt) },
          };
        },
        scrub: (text, cut) => (owner ? sessions.scrubCheck(owner, text, cut) : text),
      });
      run.checkMs = result.checkMs;
      run.checkExit = result.checkExit;
      return result;
    } catch (error) {
      if (!(error instanceof DeliveryBlockedByMove))
        run.checkMs = Math.max(0, this.#clock.now() - started);
      throw error;
    } finally {
      if (run.checkMs !== undefined)
        log(
          `Schedule ${schedule.id} check exit ${run.checkExit ?? "unavailable"} in ${run.checkMs} ms`,
        );
    }
  }

  async #run(job: Job) {
    const { schedule, run } = job;
    const now = this.#clock.now();
    if (this.#isTooLate(job, now)) {
      this.#miss(job, now);
      return;
    }
    const { target, createdBy, modeCap } = schedule;
    const { threads } = this.#options;
    const mission = this.#missionOf(schedule);
    let place: ThreadPlace | undefined;
    const signal = this.#stop.signal;
    const from =
      createdBy.kind === "agent"
        ? {
            [sender]: {
              session: createdBy.session,
              signal,
              ceiling: modeCap!,
              ...(mission !== undefined && { isPersonsWish: true as const }),
            },
          }
        : {};
    const way = target.kind === "self" ? target.delivery : undefined;
    const delivery: Scheduled = {
      id: schedule.id,
      signal,
      into: way === "queue" ? undefined : way,
      guard: () => this.#guard(schedule),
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
    let detail = "";
    let retainOutput: ((scrub: (value: string) => string) => string) | undefined;
    try {
      this.#refusePaused(schedule);
      if (mission !== undefined) {
        this.#guard(schedule);
        threads!.checkRoom(mission, this.#claimed(mission, []));
      }
      if (schedule.check) {
        if (this.#options.sessions.moveBlocksDelivery(target)) return true;
        const result = job.report ?? (await this.#check(schedule, run, schedule.check.script));
        if (signal.aborted) return;
        if (result.kind !== "work") {
          run.endedAt = this.#clock.now();
          run.outcome = result.kind;
          if (result.kind === "failed") {
            run.stage = "check";
            run.reason = result.reason;
          }
          this.#store.finish(run);
          this.#log(run);
          this.#publish(schedule.id);
          return;
        }
        run.checkMs = result.checkMs;
        run.checkExit = 0;
        retainOutput = (scrub) => {
          const clean = scrub(result.output);
          const output = prefix(clean, stdoutLimit);
          run.output = prefix(output, 2048);
          run.outputCut = result.outputCut || output !== clean;
          return output;
        };
        delivery.report = (scrub) => report(schedule.prompt, retainOutput!(scrub), scrub);
        delivery.validateFolder = () => this.#folder(schedule);
      }
      if (target.kind === "new") {
        if (createdBy.kind === "agent") {
          const server = this.#options.sessions.conversation();
          if (mission !== undefined) {
            place = threads!.reserve(mission, schedule);
            job.placed = true;
          } else if (!job.counted) {
            countStart(server, createdBy.session);
            job.counted = true;
          }
          delivery.mode = () => this.#mode(target.agent, createdBy.session, modeCap!, target.mode);
          delivery.guard = () => {
            this.#guard(schedule);
            if (!run.session)
              server.checkMessage(
                createdBy.session,
                { mode: delivery.mode!() },
                modeCap!,
                mission !== undefined,
              );
          };
        }
        const { worktree } = target;
        await deliverPrompt(
          place?.through(this.#options) ?? this.#options,
          source,
          {
            ...target,
            ...(worktree && { worktree: { ...worktree, hint: worktree.hint ?? schedule.name } }),
          },
          schedule.prompt,
        );
      } else {
        const record = this.#options.sessions.scheduleTarget(target.session);
        run.session = target.session;
        if (record.archivedAt !== null)
          throw new MethodError(errorCode.sessionArchived, "the session is archived");
        await deliverPrompt(this.#options, source, run.session, schedule.prompt);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof MethodError)) throw error;
      const owner = checkSession(schedule);
      if (error instanceof SessionLimitError) {
        const message = owner
          ? this.#options.sessions.scrubCheck(owner, error.message)
          : error.message;
        detail = `: ${error.code} (${message})`;
      }
      const output = retainOutput?.((value) =>
        owner ? this.#options.sessions.scrubCheck(owner, value) : value,
      );
      if (error instanceof DeliveryBlockedByMove) {
        if (output !== undefined)
          job.report = { kind: "work", checkMs: run.checkMs!, output, outputCut: run.outputCut! };
        return true;
      }
      if (mission !== undefined && run.session && !this.#store.hasSession(run.session))
        run.session = null;
      const isPaused = error.code === errorCode.projectPaused;
      const skipped = isPaused || error.code === errorCode.sessionArchived;
      const gone =
        target.kind === "self" &&
        error.code === errorCode.notFound &&
        !this.#store.hasSession(target.session);
      run.endedAt = this.#clock.now();
      run.outcome = skipped ? "skipped" : "failed";
      run.reason = gone
        ? "its session no longer exists"
        : mission === undefined
          ? failureReason(error)
          : threads!.problem(error);
      if (schedule.check && run.output === undefined && !skipped) run.stage = "check";
      if (
        schedule.check &&
        error.code === errorCode.notFound &&
        error.message === "The working folder no longer exists."
      )
        run.reason = "its folder does not exist";
      inTransaction(this.#options.db, () => {
        this.#store.finish(run);
        const isLost = isPaused && !run.manual && schedule.trigger.time.kind === "once";
        if (!gone && !isLost) return;
        const current = this.#store.find(schedule.id);
        if (gone && current && isDeepStrictEqual(current.target, target))
          this.#turnOff(current, run.reason);
        if (isLost && current?.nextDueAt === null) this.#turnOff(current, passedInPause);
      });
    } finally {
      job.placed = false;
      place?.release(run.outcome === "started");
    }
    this.#log(run, detail);
    this.#publish(schedule.id);
  }
}
