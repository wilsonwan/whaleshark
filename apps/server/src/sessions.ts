import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  itemContentSchema,
  requestDetailsSchema,
  type ItemContent,
  type ParsedParams,
  type Result,
  type Session,
  type SessionState,
} from "@whaleshark/protocol";
import type { AdapterEvent, AdapterSession, AgentAdapter } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { describeExit } from "./agent-process.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import type { Directory } from "./directory.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { RawLogWriter } from "./raw-log.ts";
import {
  answerForm,
  closingOf,
  maxOpenRequests,
  tooManyRequestsText,
  unshownRequestText,
  type Closing,
  type OpenRequest,
} from "./requests.ts";
import {
  inTransaction,
  SessionStore,
  type SessionRecord,
  type StoredItem,
} from "./session-store.ts";
import { fitContent } from "./item-size.ts";
import { closed, systemSessionClock, Timeline, type SessionClock } from "./timeline.ts";
import { TimelineFeed, type TimelineListener } from "./timeline-feed.ts";

/**
 * The most sessions the production server holds. With the limit on projects it keeps the
 * directory's snapshot inside one frame. Only a test entry gives the start code another limit.
 */
export const maxSessions = 2000;

/** How long a stopped turn has to end before the server closes its agent. */
export const stopTimeoutMs = 5000;

/** How a turn ended, as the server settles it. */
export type TurnOutcome =
  /** It ended normally. */
  | { kind: "done" }
  /** It failed, as the adapter reported, or the agent could not start or ended during it. */
  | { kind: "failed"; error: string }
  /** The user stopped it. */
  | { kind: "stopped" }
  /** The agent ended it after an interrupt the user did not ask for. */
  | { kind: "interrupted" };

/** The `turn-end` item and the state each outcome gives. */
function settlement(outcome: TurnOutcome): { turnEnd?: ItemContent; state: SessionState } {
  switch (outcome.kind) {
    case "done":
      return { state: "done" };
    case "failed":
      return {
        turnEnd: { kind: "turn-end", outcome: "failed", error: outcome.error },
        state: "error",
      };
    case "stopped":
      return { turnEnd: { kind: "turn-end", outcome: "stopped" }, state: "stopped" };
    case "interrupted":
      return { turnEnd: { kind: "turn-end", outcome: "interrupted" }, state: "stopped" };
  }
}

export const idleCloseMs = 15 * 60_000;

const maxReferenceLength = 1024;

export const conversationGoneText =
  "The agent's earlier conversation could not be found. The next message starts a new conversation, without the earlier context.";

/** How many dropped events of a session are logged one by one, in a turn or between two turns. */
export const loggedDrops = 10;

/** The error of a failed turn whose adapter gave no error text. */
export const noErrorGiven = "The agent reported that the turn failed, and gave no reason";

/** The text of a failed turn whose agent's process ended during it. */
export function unexpectedExit(exit: { code: number | null; signal: string | null }): string {
  return `The agent stopped unexpectedly with ${describeExit(exit)}`;
}

export interface SessionsOptions {
  db: DatabaseSync;
  directory: Directory;
  /** The agents this server offers. */
  adapters: readonly AgentAdapter[];
  /** The most sessions this server holds. */
  limit: number;
  /** The folder of a project, by its id, or undefined when no project has the id. */
  projectFolder: (id: string) => string | undefined;
  log: (line: string) => void;
  rawLog: RawLogWriter;
  /** The environment an agent's process starts with. It never rejects. */
  environment: () => Promise<AgentEnvironment>;
  /**
   * Escalates an error that the server cannot go on from, such as a database that cannot be
   * written. The server's escalation logs it and exits with the code it calls for.
   */
  fail: (error: unknown) => void;
  processes: AgentProcessRecorder;
  idleCloseMs: number;
  clock?: SessionClock;
}

/** A running turn. */
interface Turn {
  /** Set once the user asked to stop it. */
  stop?: { done: Promise<void>; resolve: () => void; timer: unknown };
  /** Its open requests, by id, oldest first. */
  requests: Map<string, OpenRequest>;
  /** The keys of every request the adapter reported in the turn. */
  requestKeys: Set<string>;
}

/** A session as the server holds it while it runs. */
interface Live {
  record: SessionRecord;
  timeline: Timeline;
  /** The subscribers to its timeline. */
  feed: TimelineFeed;
  /** The open adapter session, if any. */
  adapter?: AdapterSession;
  /** An adapter session being opened. */
  opening?: Promise<AdapterSession | undefined>;
  /** Counts the adapter sessions opened: what an earlier one reports is ignored. */
  generation: number;
  /** The running turn, while the state is `working` or `needs-you`. */
  turn?: Turn;
  /** The events dropped in the running turn, or since the last turn ended. */
  drops: number;
  referenceReported: boolean;
  idleTimer?: unknown;
}

/**
 * The sessions: each belongs to one project and one agent, is stored in the database and is put
 * in the directory. The server owns them and their agents' processes; a client is only a view.
 * Every change to a session is one transaction, and the directory changes after it committed.
 * What a transaction wrote to a timeline reaches the timeline's subscribers after the commit and
 * before the directory changes, so a client that follows both sees a turn's last items before the
 * state that ends it.
 */
export class Sessions {
  #options: SessionsOptions;
  #store: SessionStore;
  #clock: SessionClock;
  #adapters: Map<string, AgentAdapter>;
  #sessions = new Map<string, Live>();
  #closed = false;
  /** The errors escalated already. */
  #escalated = new WeakSet<object>();

  constructor(options: SessionsOptions) {
    this.#options = options;
    this.#store = new SessionStore(options.db);
    this.#clock = options.clock ?? systemSessionClock;
    this.#adapters = new Map(options.adapters.map((adapter) => [adapter.id, adapter]));
  }

  /** The number of sessions. */
  get size(): number {
    return this.#sessions.size;
  }

  /**
   * Settles every session stored as `working` or `needs-you`, whose turn a server stop or crash
   * cut: its open items close, its open requests as `cancelled`, an `interrupted` turn end is added
   * and the state becomes `stopped`. Each session is one transaction. Nothing resumes on its own.
   */
  recover(): void {
    for (const record of this.#store.sessions()) {
      if (record.state !== "working" && record.state !== "needs-you") continue;
      const now = this.#clock.now();
      const cancelled: { id: string; kind: string }[] = [];
      inTransaction(this.#options.db, () => {
        let seq = record.seq;
        for (const item of this.#store.openItems(record.id)) {
          const closedItem = closeStored(item, ++seq);
          this.#store.updateItem(record.id, closedItem.item);
          if (closedItem.request) cancelled.push(closedItem.request);
        }
        // The turn end is fitted like every other version, although this one is always small.
        const rev = ++seq;
        const id = randomUUID();
        const turnEnd = fitContent({ kind: "turn-end", outcome: "interrupted" }).content;
        const body = JSON.stringify({ id, seq: rev, rev, time: now, ...turnEnd });
        this.#store.insertItem(record.id, { seq: rev, id, rev, open: false, body });
        this.#store.updateSession({ ...record, state: "stopped", seq });
      });
      for (const request of cancelled) {
        this.#logClosed(record.id, request.id, request.kind, "cancelled");
      }
      this.#options.log(`Recorded the turn of session ${record.id} as interrupted`);
    }
  }

  /** Reads every stored session and puts each in the directory, in the order they started. */
  load(): void {
    for (const record of this.#store.sessions()) {
      const live = this.#live(record);
      this.#sessions.set(record.id, live);
      this.#put(live);
    }
  }

  checkStart(params: ParsedParams<"sessions.start">): AgentAdapter {
    if (this.#options.projectFolder(params.project) === undefined) {
      throw new MethodError(
        errorCode.notFound,
        `No project has the id ${quote(params.project, 200)}`,
      );
    }
    const adapter = this.#adapter(params.agent);
    const { limit } = this.#options;
    if (this.#sessions.size >= limit) {
      throw new MethodError(
        errorCode.tooManySessions,
        `The server already holds ${limit} sessions, its most, so no session can be started`,
      );
    }
    return adapter;
  }

  /** Starts a session in a project with an agent. It starts no process. */
  start(params: ParsedParams<"sessions.start">): Result<"sessions.start"> {
    this.checkStart(params);
    const now = this.#clock.now();
    const record: SessionRecord = {
      id: randomUUID(),
      project: params.project,
      agent: params.agent,
      title: "",
      state: "idle",
      created: now,
      lastActivity: now,
      seq: 0,
      reference: undefined,
    };
    inTransaction(this.#options.db, () => this.#store.insertSession(record));
    const live = this.#live(record);
    this.#sessions.set(record.id, live);
    // The directory changes before the reply, so a subscriber receives the change first.
    this.#put(live);
    this.#options.log(
      `Started the session ${record.id} in the project ${record.project} with the agent ${record.agent}`,
    );
    return { session: session(record, undefined) };
  }

  /**
   * Adds the user's message and starts a turn. The message, the new `lastActivity` and the state
   * `working` commit together, and the directory changes before the reply. The agent is opened
   * and the turn started after it.
   */
  send(params: ParsedParams<"sessions.send">): Result<"sessions.send"> {
    const live = this.#get(params.session);
    const adapter = this.#adapter(live.record.agent);
    if (live.turn !== undefined) {
      throw new MethodError(
        errorCode.sessionBusy,
        "The session is working on a turn, so it cannot take a message",
      );
    }
    const now = this.#clock.now();
    const next: SessionRecord = { ...live.record, state: "working", lastActivity: now };
    this.#cancelIdle(live);
    live.timeline.commit(() => {
      live.timeline.addUser(params.text, now);
      next.seq = live.timeline.seq;
      this.#store.updateSession(next);
    });
    live.record = next;
    this.#endDrops(live);
    const turn: Turn = { requests: new Map(), requestKeys: new Set() };
    live.turn = turn;
    this.#put(live);
    queueMicrotask(() => {
      this.#begin(live, turn, adapter, params.text).catch(this.#escalate);
    });
    return {};
  }

  /**
   * Stops a session's running turn: its open requests are cancelled at once, the adapter is asked
   * to interrupt the turn, and when it has not ended within 5 seconds its agent is closed. Either
   * way the turn is settled as stopped before the reply. A session with no running turn is left as
   * it is.
   */
  async stop(params: ParsedParams<"sessions.stop">): Promise<Result<"sessions.stop">> {
    const live = this.#get(params.session);
    const turn = live.turn;
    if (turn === undefined) return {};
    if (turn.requests.size > 0) {
      this.#closeRequests(live, turn, [...turn.requests.values()], { outcome: "cancelled" });
    }
    if (turn.stop === undefined) {
      let resolve = () => {};
      const done = new Promise<void>((settled) => (resolve = settled));
      const timer = this.#clock.setTimeout(() => this.#stopTimedOut(live, turn), stopTimeoutMs);
      turn.stop = { done, resolve, timer };
      try {
        live.adapter?.interrupt();
      } catch (error) {
        this.#options.log(
          `Cannot interrupt the turn of session ${live.record.id}: ${describe(error)}`,
        );
      }
    }
    await turn.stop.done;
    return {};
  }

  /**
   * Closes an open request with a person's answer, in one transaction with the session's new state,
   * and hands the answer to the adapter after the reply. Only this method answers or dismisses a
   * request.
   */
  answer(params: ParsedParams<"sessions.answer">): Result<"sessions.answer"> {
    const live = this.#get(params.session);
    const turn = live.turn;
    const request = turn?.requests.get(params.request);
    if (turn === undefined || request === undefined) {
      if (this.#isRequestItem(live.record.id, params.request)) {
        throw new MethodError(
          errorCode.requestClosed,
          "The request is no longer open: it was answered, dismissed or cancelled",
        );
      }
      throw new MethodError(
        errorCode.notFound,
        `The session has no request with the id ${quote(params.request, 64)}`,
      );
    }
    const closing = closingOf(request.form, params.answer);
    if (typeof closing === "string") throw new MethodError(errorCode.invalidParams, closing);
    this.#closeRequests(live, turn, [request], closing);
    const { adapter, generation } = live;
    queueMicrotask(() => {
      if (this.#closed || generation !== live.generation) return;
      try {
        adapter?.answer(request.key, params.answer);
      } catch (error) {
        this.#options.log(
          `Cannot hand the answer to request ${request.id} of session ${live.record.id} to its agent: ${describe(error)}`,
        );
      }
    });
    return {};
  }

  /** A page of a session's timeline, read from the database. */
  fetch(params: ParsedParams<"timeline.fetch">): Result<"timeline.fetch"> {
    const live = this.#get(params.session);
    const page = this.#store.page(live.record.id, params.before);
    return {
      items: page.bodies.map(
        (body) => JSON.parse(body) as Result<"timeline.fetch">["items"][number],
      ),
      older: page.older,
    };
  }

  /** Fails with `not_found` when no session has the id. */
  check(id: string): void {
    this.#get(id);
  }

  /**
   * Builds the reply to `timeline.subscribe` and attaches the listener to the session's timeline,
   * in one step, so that every version committed after the reply's `seq` reaches the listener.
   */
  subscribe(
    params: ParsedParams<"timeline.subscribe">,
    listener: TimelineListener,
  ): { result: Result<"timeline.subscribe">; unsubscribe: () => void } {
    const live = this.#get(params.session);
    return live.feed.subscribe(this.#store, live.timeline.seq, params.cursor, listener);
  }

  /**
   * Closes every adapter session, for a server that stops. What waits in a batch is committed,
   * and a working session stays `working` in the database, for the next start to settle.
   */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const closing: Promise<void>[] = [];
    for (const live of this.#sessions.values()) {
      if (live.turn?.stop) this.#clock.clearTimeout(live.turn.stop.timer);
      this.#guard(() => live.timeline.flushAll());
      live.timeline.dispose();
      this.#cancelIdle(live);
      this.#endDrops(live);
      live.generation++;
      if (live.adapter) closing.push(live.adapter.close());
      if (live.opening) closing.push(live.opening.then((opened) => opened?.close()));
      live.adapter = undefined;
    }
    await Promise.all(closing);
  }

  #live(record: SessionRecord): Live {
    const feed = new TimelineFeed(record.id, this.#options.directory.epoch);
    const timeline = new Timeline({
      sessionId: record.id,
      store: this.#store,
      clock: this.#clock,
      seq: record.seq,
      save: (seq) => {
        const live = this.#sessions.get(record.id);
        if (live) live.record = { ...live.record, seq };
        this.#store.updateSession({ ...(live?.record ?? record), seq });
      },
      fail: this.#escalate,
      publish: (batch) => feed.publish(batch),
    });
    return { record, timeline, feed, generation: 0, drops: 0, referenceReported: false };
  }

  #get(id: string): Live {
    const live = this.#sessions.get(id);
    if (!live) throw new MethodError(errorCode.notFound, `No session has the id ${quote(id, 200)}`);
    return live;
  }

  #adapter(agent: string): AgentAdapter {
    const adapter = this.#adapters.get(agent);
    if (!adapter) {
      throw new MethodError(
        errorCode.unknownAgent,
        `This server has no agent with the id ${quote(agent, 64)}`,
      );
    }
    return adapter;
  }

  /**
   * Opens the adapter session if none is open, then starts the turn. What the adapter throws
   * settles the turn as failed; what the settling throws, such as a database error, is escalated.
   */
  async #begin(live: Live, turn: Turn, adapter: AgentAdapter, text: string): Promise<void> {
    let outcome: TurnOutcome | undefined;
    try {
      let opened = live.adapter;
      if (opened === undefined) {
        const generation = ++live.generation;
        live.referenceReported = false;
        const folder = this.#options.projectFolder(live.record.project);
        if (folder === undefined) throw new Error("The session's project no longer exists");
        const { id } = live.record;
        const env = await this.#options.environment();
        if (this.#closed || generation !== live.generation) return;
        const opening = adapter.open({
          sessionId: id,
          folder,
          reference: live.record.reference,
          report: (event) => this.#report(live, generation, event),
          drop: (reason) => {
            if (!this.#closed && generation === live.generation) this.#drop(live, reason);
          },
          rawLog: (line) => this.#options.rawLog.write(id, line),
          log: this.#options.log,
          env,
          processes: this.#options.processes,
        });
        live.opening = opening.then(
          (value) => value,
          () => undefined,
        );
        try {
          opened = await opening;
        } finally {
          live.opening = undefined;
        }
        if (this.#closed || generation !== live.generation) {
          // The server stops, or the turn was settled and its agent closed meanwhile.
          void opened.close();
          return;
        }
        live.adapter = opened;
      }
      if (live.turn !== turn) return;
      if (turn.stop) outcome = { kind: "stopped" };
      else await opened.startTurn(text);
    } catch (error) {
      if (this.#closed || live.turn !== turn) return;
      outcome = turn.stop ? { kind: "stopped" } : { kind: "failed", error: describe(error) };
    }
    if (outcome === undefined || this.#closed || live.turn !== turn) return;
    const settled = outcome;
    this.#guard(() => this.#settle(live, settled));
  }

  /**
   * Applies one event an adapter session reported, in the order reported. An error in applying it,
   * such as a database error, is escalated, and never thrown back into the adapter.
   */
  #report(live: Live, generation: number, event: AdapterEvent): void {
    if (this.#closed || generation !== live.generation) return;
    this.#guard(() => this.#apply(live, event));
  }

  #apply(live: Live, event: AdapterEvent): void {
    const now = this.#clock.now();
    const turn = live.turn;
    switch (event.type) {
      case "exited": {
        this.#cancelIdle(live);
        live.adapter = undefined;
        live.generation++;
        if (turn) {
          this.#settle(
            live,
            turn.stop ? { kind: "stopped" } : { kind: "failed", error: unexpectedExit(event) },
          );
        }
        return;
      }
      case "turn-ended": {
        if (!turn) return this.#drop(live, "a turn end while no turn runs");
        if (turn.stop) return this.#settle(live, { kind: "stopped" });
        if (event.outcome === "failed") {
          const error =
            typeof event.error === "string" && /\S/u.test(event.error) ? event.error : noErrorGiven;
          return this.#settle(live, { kind: "failed", error });
        }
        return this.#settle(live, {
          kind: event.outcome === "interrupted" ? "interrupted" : "done",
        });
      }
      case "reference":
        return this.#storeReference(live, event.reference);
      case "request":
        return this.#openRequest(live, event.key, event.details);
      case "request-withdrawn":
        return this.#withdraw(live, event.key);
      case "conversation-gone": {
        const { adapter } = live;
        this.#cancelIdle(live);
        live.adapter = undefined;
        live.generation++;
        try {
          if (live.record.reference !== undefined) this.#changeReference(live, undefined);
          if (turn) {
            this.#settle(
              live,
              turn.stop ? { kind: "stopped" } : { kind: "failed", error: conversationGoneText },
            );
          }
        } finally {
          void adapter?.close();
        }
        return;
      }
      case "item-added":
      case "item-changed":
      case "text-appended": {
        if (!turn) return this.#drop(live, "an item event while no turn runs");
        const { timeline } = live;
        let reason: string | undefined;
        if (typeof event.key !== "string") reason = "an item event with no key";
        else if (event.type === "item-added") reason = timeline.add(event.key, event.content, now);
        else if (event.type === "item-changed")
          reason = timeline.change(event.key, event.content, now);
        else if (typeof event.text !== "string") reason = "appended text that is not a string";
        else reason = timeline.append(event.key, event.text, now);
        if (reason !== undefined) this.#drop(live, reason);
        return;
      }
      default:
        return this.#drop(live, "an event of an unknown type");
    }
  }

  /**
   * Shows a request the adapter reported: its item and the state `needs-you` commit together. A
   * request that cannot be shown, past the limit or whose commit fails, fails the turn, so that no
   * agent waits on a request nobody can see.
   */
  #openRequest(live: Live, key: unknown, reported: unknown): void {
    const turn = live.turn;
    if (turn === undefined) return this.#drop(live, "a request while no turn runs");
    const details = requestDetailsSchema.safeParse(reported);
    let reason: string | undefined;
    if (typeof key !== "string") reason = "a request with no key";
    else if (turn.requestKeys.has(key)) reason = "a request with a key already used";
    else if (!details.success) reason = "a request whose details fail their schema";
    if (reason !== undefined || typeof key !== "string" || !details.success) {
      this.#drop(live, reason ?? "a request that cannot be shown");
      return this.#failTurn(live, unshownRequestText);
    }
    turn.requestKeys.add(key);
    if (turn.requests.size >= maxOpenRequests) {
      this.#options.log(
        `Refused a request of session ${live.record.id}: ${maxOpenRequests} requests are open already`,
      );
      return this.#failTurn(live, tooManyRequestsText);
    }
    const id = randomUUID();
    const now = this.#clock.now();
    const next: SessionRecord = { ...live.record, state: "needs-you" };
    let seq = 0;
    try {
      live.timeline.commit(() => {
        seq = live.timeline.addNow(
          id,
          { kind: "request", request: id, details: details.data, outcome: "open" },
          now,
        ).seq;
        next.seq = live.timeline.seq;
        this.#store.updateSession(next);
      });
    } catch {
      // The timeline escalated the error of its transaction already.
      return this.#failTurn(live, unshownRequestText);
    }
    const kind = details.data.kind;
    turn.requests.set(id, { id, key, kind, seq, at: now, form: answerForm(details.data) });
    live.record = next;
    this.#put(live);
    this.#options.log(`Opened the ${kind} ${id} in session ${live.record.id}`);
  }

  #withdraw(live: Live, key: unknown): void {
    const turn = live.turn;
    if (turn === undefined) return this.#drop(live, "a withdrawal while no turn runs");
    const request = [...turn.requests.values()].find((open) => open.key === key);
    if (request === undefined) {
      return this.#drop(
        live,
        typeof key === "string" && turn.requestKeys.has(key)
          ? "a withdrawal of a request no longer open"
          : "a withdrawal of a key it does not know",
      );
    }
    this.#closeRequests(live, turn, [request], { outcome: "cancelled" });
  }

  /**
   * Closes open requests of the turn in one transaction with the session's state: `needs-you` while
   * another request stays open, else `working`.
   */
  #closeRequests(live: Live, turn: Turn, requests: readonly OpenRequest[], closing: Closing): void {
    const now = this.#clock.now();
    const open = turn.requests.size - requests.length;
    const next: SessionRecord = { ...live.record, state: open > 0 ? "needs-you" : "working" };
    live.timeline.commit(() => {
      for (const request of requests) this.#writeClosed(live, request, closing, now);
      next.seq = live.timeline.seq;
      this.#store.updateSession(next);
    });
    for (const request of requests) turn.requests.delete(request.id);
    live.record = next;
    this.#put(live);
    for (const request of requests) {
      this.#logClosed(live.record.id, request.id, request.kind, closing.outcome);
    }
  }

  /** Writes the version of a request's item that closes it. Runs inside a transaction. */
  #writeClosed(live: Live, request: OpenRequest, closing: Closing, now: number): void {
    const stored = this.#store.item(live.record.id, request.id);
    if (stored === undefined) {
      throw new Error(`The item of request ${request.id} of session ${live.record.id} is missing`);
    }
    const {
      id,
      seq,
      time,
      rev: _rev,
      ...content
    } = JSON.parse(stored.body) as {
      id: string;
      seq: number;
      rev: number;
      time: number;
    } & ItemContent;
    live.timeline.rewrite({ id, seq, time }, { ...content, ...closing } as ItemContent, now);
  }

  #isRequestItem(sessionId: string, id: string): boolean {
    const stored = this.#store.item(sessionId, id);
    return (
      stored !== undefined && (JSON.parse(stored.body) as { kind?: unknown }).kind === "request"
    );
  }

  #logClosed(sessionId: string, id: string, kind: string, outcome: string): void {
    this.#options.log(`Closed the ${kind} ${id} in session ${sessionId} as ${outcome}`);
  }

  /** Asks the adapter to interrupt the turn, and settles it as failed with the text. */
  #failTurn(live: Live, error: string): void {
    try {
      live.adapter?.interrupt();
    } catch (interruptError) {
      this.#options.log(
        `Cannot interrupt the turn of session ${live.record.id}: ${describe(interruptError)}`,
      );
    }
    this.#settle(live, { kind: "failed", error });
  }

  #storeReference(live: Live, reference: unknown): void {
    if (live.referenceReported)
      return this.#drop(live, "a second reference from one agent session");
    if (
      typeof reference !== "string" ||
      reference.length === 0 ||
      reference.length > 2 * maxReferenceLength ||
      (reference.match(/./gsu)?.length ?? 0) > maxReferenceLength
    ) {
      return this.#drop(live, "a reference that is not 1 to 1,024 characters of text");
    }
    live.referenceReported = true;
    if (reference === live.record.reference) return;
    this.#changeReference(live, reference);
    this.#options.log(`Stored the agent's reference for session ${live.record.id}`);
  }

  #changeReference(live: Live, reference: string | undefined): void {
    inTransaction(this.#options.db, () => this.#store.setReference(live.record.id, reference));
    live.record = { ...live.record, reference };
    if (reference === undefined) {
      this.#options.log(
        `Cleared the agent's reference for session ${live.record.id}: the agent could not find its conversation`,
      );
    }
  }

  /**
   * Logs a dropped event: one line for each of the first 10 in a turn or between two turns, and
   * the count of the rest when that turn or that time ends, so that an agent cannot fill the log.
   */
  #drop(live: Live, reason: string): void {
    live.drops++;
    if (live.drops <= loggedDrops) {
      this.#options.log(`Dropped an event of session ${live.record.id}: ${reason}`);
    }
  }

  /** Ends a turn's count of dropped events, or the count between two turns. */
  #endDrops(live: Live): void {
    const rest = live.drops - loggedDrops;
    live.drops = 0;
    if (rest > 0) {
      this.#options.log(
        `Dropped ${rest} more ${rest === 1 ? "event" : "events"} of session ${live.record.id}, past the first ${loggedDrops} it logged`,
      );
    }
  }

  /** Runs work that writes to the database, and escalates what it throws. */
  #guard(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.#escalate(error);
    }
  }

  /**
   * Escalates an error once: a timeline escalates the error of its failed transaction itself, and
   * the caller that ran the transaction gets the same error thrown.
   */
  #escalate = (error: unknown): void => {
    if (typeof error === "object" && error !== null) {
      if (this.#escalated.has(error)) return;
      this.#escalated.add(error);
    }
    this.#options.fail(error);
  };

  #startIdle(live: Live): void {
    this.#cancelIdle(live);
    live.idleTimer = this.#clock.setTimeout(
      () => this.#guard(() => this.#closeIdle(live)),
      this.#options.idleCloseMs,
    );
  }

  #cancelIdle(live: Live): void {
    if (live.idleTimer === undefined) return;
    this.#clock.clearTimeout(live.idleTimer);
    live.idleTimer = undefined;
  }

  #closeIdle(live: Live): void {
    live.idleTimer = undefined;
    const adapter = live.adapter;
    if (this.#closed || adapter === undefined) return;
    this.#options.log(
      `Closed the agent of session ${live.record.id}: it was idle after its turn ended`,
    );
    live.adapter = undefined;
    live.generation++;
    void adapter.close();
  }

  #stopTimedOut(live: Live, turn: Turn): void {
    this.#guard(() => this.#closeLate(live, turn));
  }

  #closeLate(live: Live, turn: Turn): void {
    if (live.turn !== turn) return;
    this.#options.log(
      `Closed the agent of session ${live.record.id}: it did not end its turn within ${stopTimeoutMs / 1000} seconds of the stop`,
    );
    const adapter = live.adapter;
    live.adapter = undefined;
    live.generation++;
    void adapter?.close();
    this.#settle(live, { kind: "stopped" });
  }

  /**
   * Settles the running turn in one transaction: its open requests are cancelled, its open items
   * close, every waiting version is written, the turn end for the outcome is added, and the state
   * changes. The turn counts as
   * ended, and the directory changes, only after the commit: when the transaction throws, the
   * error goes to the caller and the session is left as it was.
   */
  #settle(live: Live, outcome: TurnOutcome): void {
    const turn = live.turn;
    if (turn === undefined) return;
    const { turnEnd, state } = settlement(outcome);
    const now = this.#clock.now();
    const next: SessionRecord = { ...live.record, state };
    const requests = [...turn.requests.values()];
    live.timeline.commit(() => {
      for (const request of requests) {
        this.#writeClosed(live, request, { outcome: "cancelled" }, now);
      }
      live.timeline.settle(now, turnEnd);
      next.seq = live.timeline.seq;
      this.#store.updateSession(next);
    });
    live.turn = undefined;
    if (turn.stop) this.#clock.clearTimeout(turn.stop.timer);
    live.record = next;
    this.#endDrops(live);
    this.#put(live);
    for (const request of requests) {
      this.#logClosed(live.record.id, request.id, request.kind, "cancelled");
    }
    if (live.adapter !== undefined && !this.#closed) this.#startIdle(live);
    turn.stop?.resolve();
  }

  #put(live: Live): void {
    const oldest = live.turn?.requests.values().next().value;
    const { id, data } = session(live.record, oldest);
    this.#options.directory.put({ kind: "session", id, data });
  }
}

/** A session as a method returns it and the directory holds it. */
function session(record: SessionRecord, oldest: OpenRequest | undefined): Session {
  return {
    id: record.id,
    data: {
      project: record.project,
      agent: record.agent,
      title: record.title,
      state: record.state,
      created: record.created,
      lastActivity: record.lastActivity,
      request:
        oldest === undefined
          ? null
          : { id: oldest.id, kind: oldest.kind, at: oldest.at, seq: oldest.seq },
    },
  };
}

/**
 * A stored item that was open when its turn was cut, closed with a new `rev`, and the request it
 * cancelled, if it is one.
 */
function closeStored(
  item: StoredItem,
  rev: number,
): { item: StoredItem; request?: { id: string; kind: string } } {
  const stored = JSON.parse(item.body) as { id: string; seq: number; time: number };
  const content = itemContentSchema.safeParse(stored);
  // How long a cut tool call ran is not known, so its duration stays as it was.
  // Closing adds a byte or two to a version already fitted, which the room kept for the envelope
  // takes, so fitting it again never splits a message.
  const body = content.success
    ? JSON.stringify({
        id: stored.id,
        seq: stored.seq,
        rev,
        time: stored.time,
        ...fitContent(closed(content.data, null)).content,
      })
    : JSON.stringify({ ...stored, rev });
  const closedItem = { ...item, rev, open: false, body };
  return content.success && content.data.kind === "request"
    ? { item: closedItem, request: { id: content.data.request, kind: content.data.details.kind } }
    : { item: closedItem };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
