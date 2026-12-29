import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxEntityIdLength,
  maxWrittenLength,
  missionIndexFile,
  readAwaySession,
  type MissionPart,
  type MissionThread,
} from "@whaleshark/protocol";
import { z } from "zod";
import type { AwayThreadsHook, AwayWork, LinkedComputer } from "../computer-links/away-work.ts";
import { AwayStore, isWorking, type AwaySessionRow } from "../computer-links/away-store.ts";
import type { News } from "../computer-links/wire.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { inTransaction } from "../session-store.ts";
import { ActionError, maxForwardedMessageLength } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { characters } from "../tools/catalogue.ts";
import type { Conversation } from "../tools/session-tools.ts";
import { goesOn } from "./hold.ts";
import type { Missions } from "./missions.ts";
import { givenGoal } from "./opening.ts";
import { isPaused } from "./pause.ts";
import type { MissionStore, NewsKind, StoredMission } from "./store.ts";
import { threadLink } from "./thread-link.ts";
import type { ThreadSession } from "./thread-state.ts";
import { awayBrief, projectUpdate } from "./words.ts";

export interface AwayThread {
  mission: string;
  part: string;
  computer: string;
  /** The last known name of the computer. */
  name: string;
  /** Its `awaySessionId`. Null while nobody knows whether it began. */
  id: string | null;
  /** Its start, until it is known what came of that. */
  startId: string | null;
  /** The digest of the goal and rules last received, or "queued" while delivery is uncertain. */
  told: string;
  /** When its open request arrived here. */
  askedAt: number | null;
  created: number;
  /** Whether the computer still has to be asked to stop it. */
  stops: boolean;
  /** When a pause cut it off, until it works again. */
  cutAt: number | null;
  cutToldAt: number | null;
}

/** A thread on another computer, as the others of the project count and show it. */
export interface Elsewhere {
  id: string | null;
  session: ThreadSession;
  on: NonNullable<MissionThread["on"]>;
  awaitsConnection: boolean;
  hasOpenPullRequest: boolean;
  hasDraft: boolean;
}

interface Host {
  db: DatabaseSync;
  clock: SessionClock;
  store: MissionStore;
  coordinator: (mission: string) => string | undefined;
  /** Whether the project is archived or being archived, so that nothing is news. */
  isPutAway: (mission: string) => boolean;
  isStarting: (mission: string, part: string) => boolean;
  tell: (mission: string, kind: NewsKind, session: string | null, text: string) => void;
  /** Forgets that it ended, as it works again. */
  forgetEnd: (mission: string, session: string) => void;
  reopen: (mission: string, part: string, by: "coordinator" | "message") => void;
  saveTask: (mission: string, part: Place["part"], task: string, choices: Place["choices"]) => void;
  /** Its session exists now. */
  started: (mission: string, part: string) => void;
  noteThread: (coordinator: string, mission: string, part: string, act: "started" | "sent") => void;
  wake: (mission: string, part: string) => void;
  forgetWake: (mission: string, part: string) => void;
  /** Called after what a thread does changed, or only what is known of its computer. */
  changed: (mission: string, parts: readonly string[], isWork: boolean) => void;
  /** Holds a place under the limit, or refuses. */
  hold: (mission: string, part: string) => { release: (started: boolean) => void };
  /** Makes room in the plan for a part that starts. Runs in the caller's transaction. */
  makeRoom: (mission: string, part: string, isNew: boolean) => void;
  /** Refuses while the project is paused or archived. */
  checkActive: (mission: string) => void;
  background: (work: Promise<void>) => void;
}

interface FollowUp {
  text: string;
  now: boolean | undefined;
  wakeMe: boolean | undefined;
}

type Place = ReturnType<Missions["reserve"]>;

/** What a thread knows of the goal and the rules, to tell whether they changed since. */
const knownOf = (mission: StoredMission) =>
  createHash("sha256")
    .update(JSON.stringify([givenGoal(mission) ?? null, mission.rules]))
    .digest("base64url");

const placeOf = ({ computer, name, id }: AwayThread) => ({
  computer,
  name,
  session: (id !== null && readAwaySession(id)?.session) || null,
});

const waits = ({ state }: News) => state === "needs-you";

const historySchema = z.object({
  items: z.array(z.object({ seq: z.int(), kind: z.string(), from: z.unknown().optional() })),
});
const emptyQueueSchema = z.object({ entries: z.tuple([]), next: z.null() });

function showsLaterTurn(text: string, starterEnd: number | undefined): boolean | undefined {
  const items = historySchema.safeParse(JSON.parse(text)).data?.items;
  if (!items) return undefined;
  if (starterEnd !== undefined)
    return items.some(
      ({ seq, kind }) =>
        seq > starterEnd && (kind === "user" || kind === "agent" || kind === "turn-end"),
    );
  const message = items.findLast(({ kind }) => kind === "user");
  return message && message.from === undefined;
}

const withoutStop = /[.\s]+$/u;

/** The refusal in the answer of another computer, which has its code in front. */
function refusal(error: string, more = ""): ActionError {
  const [, code = "failed", text = error] = /^([a-z_]+): (.*)$/su.exec(error) ?? [];
  return new ActionError(code, more ? `${text.replace(withoutStop, "")}. ${more}` : text);
}

/**
 * The threads whose sessions run on other computers. What is known of a session is in the row of
 * the `AwayStore`, and here is only what a thread needs beside it.
 */
export class AwayThreads implements AwayThreadsHook {
  readonly #host: Host;
  readonly #sessions: AwayStore;
  /** The sessions that are being stopped now. */
  readonly #stopping = new Set<string>();
  #work: AwayWork | undefined;

  constructor(host: Host) {
    this.#host = host;
    this.#sessions = new AwayStore(host.db);
  }

  use(work: AwayWork): void {
    this.#work = work;
  }

  /** Learns what came of the starts that an older server, or a crash, left without an answer. */
  start(): void {
    for (const thread of this.#read("a.start_id IS NOT NULL")) {
      const { startId, computer } = thread;
      if (this.#sessions.isPending(startId!)) continue;
      const row = this.#sessions.withStart(startId!, computer);
      if (row && row.news.state !== "idle") this.began(startId!, row);
      else this.neverBegan(startId!);
    }
  }

  #read(where: string, ...values: (string | number | null)[]): AwayThread[] {
    return this.#host.db
      .prepare(
        `SELECT a.*, t.away FROM mission_away a
        LEFT JOIN mission_threads t ON t.mission=a.mission AND t.part=a.part WHERE ${where}`,
      )
      .all(...values)
      .map((row) => ({
        mission: String(row.mission),
        part: String(row.part),
        computer: String(row.computer),
        name: String(row.name),
        id: row.away === null ? null : String(row.away),
        startId: row.start_id === null ? null : String(row.start_id),
        told: String(row.told),
        askedAt: row.asked_at === null ? null : Number(row.asked_at),
        created: Number(row.created),
        stops: row.stops === 1,
        cutAt: row.cut_at === null ? null : Number(row.cut_at),
        cutToldAt: row.cut_told_at === null ? null : Number(row.cut_told_at),
      }));
  }

  #set(
    { mission, part }: AwayThread,
    change: Partial<Record<"name" | "start_id" | "told", string | null>> &
      Partial<Record<"asked_at" | "stops" | "cut_at" | "cut_told_at", number | null>>,
  ): void {
    const names = Object.keys(change);
    this.#host.db
      .prepare(
        `UPDATE mission_away SET ${names.map((name) => `${name}=?`).join(",")} WHERE mission=? AND part=?`,
      )
      .run(...Object.values(change), mission, part);
  }

  find(mission: string, part: string): AwayThread | undefined {
    return this.#read("a.mission=? AND a.part=?", mission, part)[0];
  }

  #with(id: string): AwayThread | undefined {
    return this.#read("t.away=?", id)[0];
  }

  #of(mission: string): AwayThread[] {
    return this.#read("a.mission=?", mission);
  }

  has(id: string): boolean {
    return this.#with(id) !== undefined;
  }

  /** The thread of an `awaySessionId`. */
  partOf(id: string): string | undefined {
    return readAwaySession(id) && this.#with(id)?.part;
  }

  /** After its part left the plan. */
  forget(mission: string, part: string): void {
    const { db } = this.#host;
    db.prepare("DELETE FROM mission_away WHERE mission=? AND part=?").run(mission, part);
    db.prepare("UPDATE mission_threads SET away=NULL WHERE mission=? AND part=?").run(
      mission,
      part,
    );
  }

  #works({ id, startId }: AwayThread): boolean {
    if (startId !== null) return true;
    const row = id === null ? undefined : this.#sessions.get(id);
    return !!row && isWorking(row.news);
  }

  #isDone({ mission, part }: AwayThread): boolean {
    return this.#host.store.part(mission, part)?.state === "done";
  }

  /** Whether it goes on now, as far as is known. */
  works(mission: string, part: string): boolean {
    const thread = this.find(mission, part);
    return !!thread && this.#works(thread);
  }

  /** Whether it goes on within reach, which keeps it from being resolved. */
  isBusy(mission: string, part: string): boolean {
    const thread = this.find(mission, part);
    return !!thread && this.#works(thread) && !this.#work?.isAway(thread.computer);
  }

  /** How many count against the limit, without those that hold a place already. */
  running(mission: string): number {
    return this.#of(mission).filter(
      (thread) =>
        this.#works(thread) &&
        !this.#host.isStarting(mission, thread.part) &&
        !this.#isDone(thread),
    ).length;
  }

  /** By the ids of their parts. */
  standing(mission: string): Map<string, Elsewhere> {
    return new Map(this.#of(mission).map((thread) => [thread.part, this.#stand(thread)]));
  }

  /** Where each was started, by the ids of their parts. */
  places(mission: string): Map<string, NonNullable<MissionPart["on"]>> {
    return new Map(this.#of(mission).map((thread) => [thread.part, placeOf(thread)]));
  }

  #stand(thread: AwayThread): Elsewhere {
    const { id, computer, startId, created, askedAt } = thread;
    const news = id === null ? undefined : this.#sessions.get(id)?.news;
    return {
      id,
      session: {
        state: news?.state ?? (startId === null ? "idle" : "working"),
        lastActivity: news?.at || created,
        workingSince: undefined,
        archivedAt: null,
        hasRunningChildren: false,
        sendsQueue: false,
        waitsForLimit: false,
        requestedAt: news?.request && (askedAt ?? created),
        hasFailureNews: false,
      },
      on: {
        ...placeOf(thread),
        ...(this.#work?.isAway(computer) && { unreachable: true }),
      },
      awaitsConnection: this.#work?.awaitsConnection(computer) ?? true,
      hasOpenPullRequest: news?.pull?.state === "open",
      hasDraft: news?.pull?.state === "draft",
    };
  }

  /** The ids of the parts whose session failed. */
  failed(mission: string): string[] {
    return this.#of(mission).flatMap(({ id, part }) =>
      id !== null && this.#sessions.get(id)?.news.state === "error" ? part : [],
    );
  }

  /** Those that news about others waits for. One that is out of reach can take days. */
  goingOn(mission: string): string[] {
    return this.#of(mission).flatMap((thread) => {
      const { session, on } = this.#stand(thread);
      return goesOn(session) && !on.unreachable && !this.#isDone(thread) ? thread.part : [];
    });
  }

  /** The computer that a thread is to run on. Undefined when it is this one. */
  computerFor(wanted: string): LinkedComputer | undefined {
    if (this.#work) return this.#work.computerFor(wanted);
    throw new ActionError(errorCode.unsupported, "No other computer can be used from here");
  }

  /** Starts the thread for which `place` was reserved. Releases the place. */
  async begin(
    server: Conversation,
    caller: string,
    computer: LinkedComputer,
    place: Place,
    signal: AbortSignal,
  ) {
    const { mission: id, part, isNew, folder, worker, task, choices, release } = place;
    const { worktree, baseBranch, branch, wakeMe } = choices;
    const { store, db, clock } = this.#host;
    const mission = store.get(id);
    let isKept = false;
    let startId: string | undefined;
    try {
      const clean = (text: string) => server.scrub(caller, text);
      const text = awayBrief({
        mission: {
          ...mission,
          title: clean(mission.title),
          goal: clean(mission.goal),
          rules: clean(mission.rules),
          ...(givenGoal(mission) === undefined && { standIn: { goal: clean(mission.goal) } }),
        },
        index: clean(store.file(id, missionIndexFile)?.text ?? ""),
        part: { title: clean(part.title), detail: clean(part.detail) },
        task: clean(task),
        max: maxForwardedMessageLength,
      });
      if (text === undefined)
        throw new ActionError(
          "invalid_input",
          `The goal and the rules of the project, the subject and the task do not fit into one message of ${maxForwardedMessageLength} characters, which is the most for another computer. Make the task shorter`,
        );
      const outcome = await this.#work!.startThread(
        computer,
        caller,
        { text, project: folder, title: part.title, ...worker, worktree, baseBranch, branch },
        {
          asked: (made, on) => {
            this.#host.checkActive(id);
            startId = made;
            inTransaction(db, () => {
              this.#host.makeRoom(id, part.id, isNew);
              this.#host.saveTask(id, part, task, choices);
              db.prepare(
                `INSERT INTO mission_away (mission,part,computer,name,start_id,told,created)
                VALUES (?,?,?,?,?,?,?)`,
              ).run(id, part.id, on.computer, on.name, made, knownOf(mission), clock.now());
            });
            if (wakeMe) this.#host.wake(id, part.id);
            this.#host.changed(id, [part.id], true);
          },
        },
        signal,
      );
      if ("text" in outcome) {
        isKept = true;
        const result = JSON.parse(outcome.text) as Record<string, unknown>;
        return { thread: part.id, ...result };
      }
      const thread = startId === undefined ? undefined : this.find(id, part.id);
      isKept =
        !!thread &&
        (thread.id !== null || !!this.#sessions.findStart(startId!, thread.computer, caller));
      if (!isKept) throw refusal(outcome.error);
      throw refusal(
        outcome.error,
        thread!.id === null
          ? `Nobody knows yet whether the thread began there. It is in the plan as part ${part.id} and counts as working until that is known. You are told if it did not begin. Do not start it again`
          : `The thread began there all the same. It is part ${part.id}. Do not start it again`,
      );
    } finally {
      if (!isKept && startId !== undefined && this.find(id, part.id)?.startId === startId) {
        inTransaction(db, () => {
          this.forget(id, part.id);
          if (isNew) store.removePart(id, part.id);
        });
        if (wakeMe) this.#host.forgetWake(id, part.id);
      }
      release(isKept);
    }
  }

  began(startId: string, row: AwaySessionRow): void {
    const [thread] = this.#read("a.start_id=?", startId);
    if (!thread) return;
    const { mission, part: key } = thread;
    const { store, db, clock } = this.#host;
    const part = store.part(mission, key);
    if (!part) return;
    inTransaction(db, () => {
      this.#set(thread, { start_id: null });
      store.keepThread(mission, part, clock.now());
      store.restoreThread(mission, key, clock.now());
      db.prepare("UPDATE mission_threads SET away=? WHERE mission=? AND part=?").run(
        row.id,
        mission,
        key,
      );
    });
    this.#host.started(mission, key);
    if (!this.#host.isPutAway(mission)) this.#host.noteThread(row.starter, mission, key, "started");
    this.#host.changed(mission, [key], true);
  }

  awaitsStart(startId: string): boolean {
    return this.#read("a.start_id=?", startId).length > 0;
  }

  neverBegan(startId: string): void {
    const [thread] = this.#read("a.start_id=?", startId);
    if (thread)
      this.#backToPlan(
        thread,
        (link) =>
          `The thread ${link} did not begin on ${thread.name}, as the word about its start got lost.`,
      );
  }

  #backToPlan(thread: AwayThread, why: (link: string) => string): void {
    const { mission, part: key } = thread;
    const { store, db, clock, tell, changed, isPutAway, forgetWake } = this.#host;
    const part = store.part(mission, key);
    inTransaction(db, () => {
      this.forget(mission, key);
      if (part && part.state !== "done")
        store.savePart(mission, { ...part, state: "next", updatedAt: clock.now() });
    });
    forgetWake(mission, key);
    if (part && !isPutAway(mission))
      tell(
        mission,
        "told",
        null,
        `${why(threadLink(part))} It is in the plan again as part ${key}. To retry, use mission_start_session with that id as part and a computer. Give text if the task was not kept with it.`,
      );
    changed(mission, [key], true);
  }

  changed(row: AwaySessionRow, news: News): boolean {
    const thread = this.#with(row.id);
    if (!thread) return false;
    const { mission, part, cutAt } = thread;
    const { store, clock, isPutAway, isStarting, reopen, forgetEnd, changed } = this.#host;
    const before = row.news;
    const wasWorking = isWorking(before);
    const works = isWorking(news);
    const hasAsked = news.request?.id !== before.request?.id;
    if (hasAsked) this.#set(thread, { asked_at: news.request ? clock.now() : null });
    const stopPending = thread.stops && !this.#stopping.has(row.id);
    if (stopPending && waits(news)) this.#set(thread, { cut_at: null, cut_told_at: null });
    const starterEnd = news.starterTurn?.ended;
    const starterEnded =
      starterEnd !== undefined && starterEnd.turn !== before.starterTurn?.ended?.turn;
    const anotherTurn =
      starterEnded &&
      before.starterTurn?.runs &&
      (news.state !== starterEnd.state ||
        (news.report !== undefined &&
          starterEnd.report !== undefined &&
          news.report !== starterEnd.report));
    const ended = !works && (wasWorking || (news.at > before.at && news.state !== "idle"));
    const started = works
      ? !wasWorking || news.at > before.at || starterEnded
      : ended && (!wasWorking || anotherTurn);
    if (started) {
      if (works && !thread.stops) this.#set(thread, { cut_at: null, cut_told_at: null });
      forgetEnd(mission, row.id);
      if (this.#isDone(thread) && !isPutAway(mission))
        reopen(mission, part, isStarting(mission, part) ? "coordinator" : "message");
    } else if (ended && before.hops !== news.hops && !isPutAway(mission) && this.#isDone(thread))
      this.#host.background(this.#checkLastMessage(thread, row, news));
    if (hasAsked && !news.request) store.forgetStand(mission, row.id);
    if (!isPutAway(mission)) {
      if (news.request && hasAsked)
        this.#host.tell(
          mission,
          "waits",
          row.id,
          news.request.kind === "question"
            ? "It asks a question. Read it with session_read. If it is not one for the person, answer it with mission_follow_up, or with session_answer when it has choices or several questions."
            : "It needs a permission that only the person gives, on that computer.",
        );
      if (ended) {
        const isStopped = news.state === "stopped";
        if (isStopped && wasWorking && cutAt !== null && !stopPending)
          store.forgetStand(mission, row.id);
        else {
          this.#set(thread, { cut_at: null, cut_told_at: null });
          this.#host.tell(
            mission,
            news.state === "error" ? "failed" : isStopped ? "stopped" : "done",
            row.id,
            news.state === "error"
              ? [news.error, news.report].filter(Boolean).join("\n")
              : (news.report ?? ""),
          );
        }
      }
    }
    changed(mission, [part], started || ended);
    return true;
  }

  async #checkLastMessage({ mission, part }: AwayThread, row: AwaySessionRow, news: News) {
    const { store, reopen } = this.#host;
    const resolved = store.thread(mission, part)?.resolvedAt;
    const signal = new AbortController().signal;
    const result = await this.#ask(row.starter, row.id, "session_read", signal, { itemChars: 200 });
    const later =
      "text" in result ? showsLaterTurn(result.text, news.starterTurn?.ended?.turn) : undefined;
    const shouldReopen = later ?? news.state === "error";
    if (!shouldReopen) return;
    const now = this.#sessions.get(row.id)?.news;
    if (
      now?.at === news.at &&
      now.state === news.state &&
      store.thread(mission, part)?.resolvedAt === resolved
    )
      reopen(mission, part, "message");
  }

  ended(row: AwaySessionRow, why: string): boolean {
    const thread = this.#with(row.id);
    if (!thread) return false;
    const { mission, part, cutAt } = thread;
    this.#set(thread, { asked_at: null, stops: 0 });
    this.#host.store.forgetStand(mission, row.id);
    if (cutAt === null && !this.#host.isPutAway(mission))
      this.#host.tell(mission, "stopped", row.id, `It ${why}.`);
    this.#host.changed(mission, [part], true);
    return true;
  }

  lineChanged(computer: string): void {
    const missions = new Map<string, string[]>();
    for (const thread of this.#read("a.computer=?", computer)) {
      const name = this.#work?.nameOf(computer);
      if (name !== undefined && name !== thread.name) this.#set(thread, { name });
      missions.set(thread.mission, [...(missions.get(thread.mission) ?? []), thread.part]);
    }
    for (const [mission, parts] of missions) this.#host.changed(mission, parts, false);
  }

  unlinked(computer: string): void {
    const links = new Map<string, string[]>();
    let name = "";
    for (const thread of this.#read("a.computer=?", computer)) {
      const { mission, part: key, id } = thread;
      ({ name } = thread);
      if (thread.startId !== null) {
        this.#backToPlan(
          thread,
          (link) =>
            `The person ended the link to ${name} before it was known whether the thread ${link} began there.`,
        );
        continue;
      }
      this.#set(thread, { asked_at: null, stops: 0, cut_at: null, cut_told_at: null });
      const part = this.#host.store.part(mission, key);
      if (id === null || !part) continue;
      const row = this.#sessions.get(id);
      const wasWorking = row && isWorking(row.news);
      if (row)
        this.#sessions.set(
          id,
          {
            ...row.news,
            state: "idle",
            request: undefined,
            pull: undefined,
            starterTurn: undefined,
          },
          undefined,
        );
      if (wasWorking) {
        this.#host.store.forgetStand(mission, id);
        this.#host.forgetWake(mission, key);
      }
      this.#host.changed(mission, [key], true);
      if (part.state !== "done" || wasWorking)
        links.set(mission, [...(links.get(mission) ?? []), threadLink(part)]);
    }
    for (const [mission, threads] of links)
      if (!this.#host.isPutAway(mission))
        this.#host.tell(
          mission,
          "told",
          null,
          cutString(
            `The person ended the link to ${name}, so you hear nothing more from there. This may still be worked on there: ${threads.join(", ")}.`,
            1900,
          ),
        );
  }

  async #message(caller: string, thread: AwayThread, text: string, signal: AbortSignal) {
    let queued = thread.told === "queued";
    if (queued && thread.id !== null) {
      const queue = await this.#ask(caller, thread.id, "session_queue", signal, {});
      queued = !("text" in queue && emptyQueueSchema.safeParse(JSON.parse(queue.text)).success);
      this.#host.checkActive(thread.mission);
    }
    const mission = this.#host.store.get(thread.mission);
    const known = knownOf(mission);
    const update =
      thread.told === known ? undefined : projectUpdate(givenGoal(mission), mission.rules);
    return {
      told: queued ? "queued" : known,
      update,
      message: update ? `${update}\n\n${text}` : text,
    };
  }

  #accepted(thread: AwayThread, told: string, reply: string) {
    const { delivery = "answered" } = JSON.parse(reply) as { delivery?: string };
    const queuedUpdate = delivery === "queued" && thread.told !== told;
    this.#set(thread, {
      told: queuedUpdate ? "queued" : told,
      cut_at: null,
      cut_told_at: null,
    });
    return delivery;
  }

  /** Sends what the coordinator writes. Nothing is kept when the computer cannot be reached. */
  async followUp(
    caller: string,
    thread: AwayThread,
    { text, now, wakeMe }: FollowUp,
    signal: AbortSignal,
  ) {
    const { mission: id, part, name } = thread;
    if (thread.id === null)
      throw new ActionError(
        errorCode.notAllowed,
        `Nobody knows yet whether this thread began on ${name}. You are told if it did not`,
      );
    const host = this.#host;
    const before = this.#sessions.get(thread.id)?.news;
    host.checkActive(id);
    const place = this.#works(thread) && !this.#isDone(thread) ? undefined : host.hold(id, part);
    let isSent = false;
    try {
      const { told, update, message } = await this.#message(caller, thread, text, signal);
      let answer = message;
      const question = before?.request?.kind === "question" ? before.request.id : undefined;
      if (question !== undefined && characters(message) > maxWrittenLength) {
        if (!update || characters(text) > maxWrittenLength)
          throw new ActionError(
            "invalid_input",
            `A written answer can have at most ${maxWrittenLength} characters`,
          );
        const sent = await this.#ask(caller, thread.id, "session_send", signal, {
          text: update,
          delivery: "steer",
        });
        const reason = `The question stays open. The updated goal, rules and answer exceed ${maxWrittenLength} characters together. Shorten the answer if possible, or ask the person to review the changes and answer on ${name}`;
        if ("error" in sent)
          throw refusal(sent.error, sent.error.startsWith("unsupported:") ? reason : "");
        const { delivery } = JSON.parse(sent.text) as { delivery?: string };
        if (delivery !== "steered") throw new ActionError(errorCode.notAllowed, reason);
        answer = text;
      }
      const outcome =
        question === undefined
          ? await this.#send(caller, thread.id, message, now ? "steer" : "queue", signal)
          : await this.#ask(caller, thread.id, "session_answer", signal, {
              request: question,
              answers: [{ chosen: [], written: answer }],
            });
      if ("error" in outcome)
        throw refusal(
          outcome.error,
          question === undefined
            ? ""
            : `The thread waits with a question. Read it with session_read, and answer with session_answer: session ${thread.id}, request ${question}`,
        );
      isSent = true;
      if (wakeMe) host.wake(id, part);
      const delivery = this.#accepted(thread, told, outcome.text);
      host.reopen(id, part, "coordinator");
      host.noteThread(caller, id, part, "sent");
      if (wakeMe && !place && !this.#works(thread)) host.changed(id, [part], false);
      return { thread: part, session: thread.id, computer: name, delivery };
    } finally {
      place?.release(isSent);
    }
  }

  async #send(
    caller: string,
    id: string,
    text: string,
    delivery: "steer" | "queue",
    signal: AbortSignal,
  ): Promise<{ text: string } | { error: string }> {
    const outcome = await this.#ask(caller, id, "session_send", signal, { text, delivery });
    return delivery === "steer" && "error" in outcome && outcome.error.startsWith("unsupported:")
      ? this.#send(caller, id, text, "queue", signal)
      : outcome;
  }

  #ask(
    caller: string,
    id: string,
    tool: string,
    signal: AbortSignal,
    input: Record<string, unknown>,
  ) {
    return this.#work!.askThread(readAwaySession(id)!, caller, tool, input, signal);
  }

  /**
   * Asks each computer to stop what works there, now or when it can be reached again. In a pause,
   * what waits for the person stays until it goes on.
   */
  halt(mission: string, isPause: boolean): void {
    for (const thread of this.#of(mission)) {
      if (!this.#works(thread)) continue;
      this.#stopOrLeave(thread, isPause);
    }
  }

  #stopOrLeave(thread: AwayThread, isPause: boolean): void {
    if (!thread.stops) this.#set(thread, { stops: 1 });
    if (isPause) {
      const news = thread.id === null ? undefined : this.#sessions.get(thread.id)?.news;
      if (news && waits(news)) return;
      if (thread.cutAt === null && !this.#isDone(thread))
        this.#set(thread, { cut_at: this.#host.clock.now(), cut_told_at: null });
    }
    this.#stop(thread);
  }

  /** What no computer was asked to stop just goes on. */
  resumed(mission: string): void {
    for (const thread of this.#of(mission)) if (thread.stops) this.#goesOn(thread);
  }

  #goesOn(thread: AwayThread): void {
    const isAsked = thread.id !== null && this.#stopping.has(thread.id);
    this.#set(thread, { stops: 0, ...(!isAsked && { cut_at: null, cut_told_at: null }) });
  }

  /** Its computer said where the session stands now. */
  heard(id: string): void {
    const thread = this.#with(id);
    if (!thread) return;
    const archived = this.#host.isPutAway(thread.mission);
    if (!archived && !isPaused(this.#host.store.find(thread.mission))) {
      if (thread.stops || (thread.cutAt !== null && this.#works(thread))) this.#goesOn(thread);
    } else if (this.#works(thread)) this.#stopOrLeave(thread, !archived);
    else if (thread.stops) this.#set(thread, { stops: 0 });
  }

  #stop({ mission, part, id }: AwayThread): void {
    const row = id === null ? undefined : this.#sessions.get(id);
    if (!row || this.#stopping.has(row.id)) return;
    this.#stopping.add(row.id);
    const stopping = async () => {
      const asked = await this.#work!.stopThread(row).finally(() => this.#stopping.delete(row.id));
      const thread = this.find(mission, part);
      if (!thread) return;
      if (asked) this.#set(thread, { stops: 0 });
      else if (!thread.stops && this.#works(thread))
        this.#set(thread, { cut_at: null, cut_told_at: null });
      this.#host.changed(mission, [part], false);
    };
    this.#host.background(stopping());
  }

  /** The sessions that a pause cut off and that did nothing since, by the ids of their parts. */
  cutOff(mission: string): Map<string, { session: string; isTold: boolean }> {
    return new Map(
      this.#of(mission).flatMap(({ id, part, cutAt, cutToldAt, stops }) =>
        id !== null &&
        cutAt !== null &&
        id.length <= maxEntityIdLength &&
        (stops || this.#sessions.get(id)?.news.state === "stopped")
          ? [[part, { session: id, isTold: cutToldAt !== null }] as const]
          : [],
      ),
    );
  }

  cutOffTold(sessions: readonly string[], at: number): void {
    for (const id of sessions) {
      const thread = this.#with(id);
      if (thread?.cutToldAt === null) this.#set(thread, { cut_told_at: at });
    }
  }

  async goOn(id: string, text: string): Promise<void> {
    const thread = this.#with(id);
    const coordinator = thread && this.#host.coordinator(thread.mission);
    if (!coordinator) return;
    const { signal } = new AbortController();
    const { told, message } = await this.#message(coordinator, thread, text, signal);
    const outcome = await this.#send(coordinator, id, message, "queue", signal);
    if ("error" in outcome) {
      const problem = refusal(outcome.error);
      throw new MethodError(problem.code, problem.message);
    }
    this.#accepted(thread, told, outcome.text);
    this.#host.changed(thread.mission, [thread.part], true);
  }
}
