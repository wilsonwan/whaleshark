import { randomUUID } from "node:crypto";
import {
  awaySessionId,
  errorCode,
  maxTitleLength,
  permissionModes,
  permissionModeSchema,
  readAwaySession,
  subagentLimits,
  type GitRepository,
  type PermissionMode,
  type Subagent,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { endedWords, goneWords, questionWords, type ReportSource } from "../report-words.ts";
import type { StoredProject } from "../projects.ts";
import { ActionError, type AwayCaller, type AwayRun, type Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { maxResultBytes, type ToolOutcome } from "../tools/catalogue.ts";
import {
  checkValues,
  countStart,
  notReportedNote,
  projectIdHint,
  reportedNote,
  type AtHome,
  type Conversation,
  type StartInput,
  type ToolComputers,
} from "../tools/session-tools.ts";
import { awayStart } from "./away-start.ts";
import { isWorking, type AwaySessionRow, type AwayStore } from "./away-store.ts";
import type { PeerAnswer, PeerLine } from "./peer-line.ts";
import { describedSchema, type Described } from "./describe.ts";
import { NowhereError, Sharing, type Given } from "./sharing.ts";
import { isHigher, visitorTools } from "./visitors.ts";
import {
  isSamePull,
  maxClaimsAtOnce,
  maxReportLength,
  type Claim,
  type News,
  type Said,
} from "./wire.ts";

const second = 1000;
const askMs = 60 * second;
const describeMs = 10 * second;
/** Shorter than what the agents wait for a tool. */
export const roomMs = 45 * second;
/** The word for the computer that the server chooses. */
const anyComputer = "any";
/** Beyond what the tool itself waits. */
const spareMs = 15 * second;
/** A start may fetch from the remote. */
const startMs = 180 * second;
/** A computer that is away for shorter is not worth a word. */
export const awayMs = 120 * second;
const maxKnown = 5000;
const maxEarly = 100;
/** Older peers stop after this many reports and omit the final "told" when there are more. */
const oldInventoryLimit = 200;
const maxChildren = 20;

const own = new Map([
  ["subagent_read", "session_read"],
  ["subagent_send", "session_send"],
  ["subagent_stop", "session_stop"],
]);
/** What a session tool sends on as it is, after the secrets were taken out. */
const written = new Set(["text", "title", "written", "query"]);

const finishedSession = z.object({
  session: z.object({
    id: z.string(),
    state: z.enum(["done", "stopped", "error", "idle"]),
    archivedAt: z.int().nullish(),
    lastActivity: z.int(),
  }),
});
const startedSchema = z.object({
  session: z.object({
    id: z.string().min(1).max(128),
    title: z.string(),
    agent: z.string(),
    mode: permissionModeSchema,
  }),
  sent: z.boolean(),
  reportsBack: z.boolean().optional(),
});
const idsSchema = z.object({
  session: z.object({ id: z.string() }).optional().catch(undefined),
  sessions: z
    .array(z.object({ id: z.string() }))
    .optional()
    .catch(undefined),
});

export interface LinkedComputer {
  computer: string;
  name: string;
  line: Pick<PeerLine, "state" | "isOld" | "ask" | "tellModes"> | undefined;
  /** Why it cannot be used now, for a person. */
  message: string | undefined;
}

/** The threads of projects among the sessions elsewhere. They are told by the news of the project. */
export interface AwayThreadsHook {
  use(work: AwayWork): void;
  /**
   * Who coordinates the threads that a session started, and the mode of the project while nobody
   * does. Undefined for a session that started none.
   */
  successor(starter: string): { coordinator: string | undefined; mode: PermissionMode } | undefined;
  /** The deleted coordinators before this one whose threads are still known. */
  before(coordinator: string): string[];
  /** Whether the session belongs to a thread. */
  has(id: string): boolean;
  /** A start that a thread waits for made this session. */
  began(startId: string, row: AwaySessionRow): void;
  awaitsStart(startId: string): boolean;
  neverBegan(startId: string): void;
  /** `row` has what was known before. False for a session that is no thread. */
  changed(row: AwaySessionRow, news: News): boolean;
  /** Its computer said how the session stands, also when that is as before. */
  heard(id: string): void;
  /** Nothing more is heard of the session. False for a session that is no thread. */
  ended(row: AwaySessionRow, why: string): boolean;
  /** The line to a computer opened, or it is away for so long that this is worth a word. */
  lineChanged(computer: string): void;
  /** The person ended the link. Called before its sessions end. */
  unlinked(computer: string): void;
}

/** A start whose session becomes a thread of a project. */
export interface ThreadStart {
  /** Called before anything is asked, so that no answer can come too early. */
  asked(startId: string, computer: LinkedComputer): void;
}

const threadNote = "It is a thread of your project now. You are woken when there is news of it.";

export interface AwayWorkOptions {
  store: AwayStore;
  clock: SessionClock;
  log: (line: string) => void;
  /** The computers that the agents of this one may use. */
  linked: () => LinkedComputer[];
  here: () => { computer: string; name: string };
  describe: () => Promise<Described>;
  /** Whether this server may choose the computer. */
  shares: () => boolean;
  conversation: () => Conversation;
  sessions: () => Pick<Sessions, "reportFromAway" | "showAwayRun" | "awayChanged">;
  project: (id: string) => Promise<StoredProject | undefined>;
  projects: () => StoredProject[];
  repository: (target: { session: string } | { project: string }) => Promise<GitRepository | null>;
  /** The name of the remote that tells which project it is on every computer. */
  remote: (project: StoredProject) => Promise<string | undefined>;
  /** Whether a guest may write to a session. */
  hearsGuests: (session: string) => boolean;
  threads?: AwayThreadsHook;
}

/** The work of the agents of this computer on the ones that it is linked to. */
export class AwayWork implements ToolComputers {
  readonly #options: AwayWorkOptions;
  /** The computer of each session that an answer named. */
  readonly #known = new Map<string, string>();
  /** What came of sessions before the answer to their start. */
  readonly #early = new Map<string, News>();
  readonly #releaseChild = new Map<string, () => void>();
  /** The sessions here that asked each computer for something. */
  readonly #askers = new Map<string, Set<string>>();
  readonly #heard = new Map<string, Set<string>>();
  readonly #breaks = new Map<string, { timer: unknown; isSaid: boolean }>();

  readonly #open = new Set<string>();
  readonly sharing: Sharing;

  constructor(options: AwayWorkOptions) {
    this.#options = options;
    this.sharing = new Sharing({
      clock: options.clock,
      here: options.here,
      describeHere: options.describe,
      linked: options.linked,
      describe: (computer) =>
        this.#describe(options.linked().find((one) => one.computer === computer)?.line),
    });
    options.threads?.use(this);
  }

  stop(): void {
    this.sharing.stop();
    for (const { timer } of this.#breaks.values()) this.#options.clock.clearTimeout(timer);
    this.#breaks.clear();
  }

  /** What a report of a session on another computer may do here: wake the one that started it. */
  caller(id: string): AwayCaller | undefined {
    const row = this.#options.store.get(id);
    if (!row || !this.#options.conversation().isHere(row.starter)) return undefined;
    const { mode } = this.#options.conversation().session(row.starter);
    return { mode, hops: row.news.hops, depth: 0 };
  }

  running(starter: string): number {
    return this.#options.store.workingChildren(starter);
  }

  childrenOf(starter: string) {
    const names = new Map(this.#options.linked().map(({ computer, name }) => [computer, name]));
    const { conversation, store } = this.#options;
    const clean = (text: string) => conversation().scrub(starter, text);
    return store.childrenOf(starter, maxChildren).map(({ session, computer, news }) => ({
      id: session,
      computer: names.get(computer) ?? "a computer that is not linked any more",
      title: cutString(clean(news.title), 100),
      state: news.state,
      ...(news.pull && { pullRequest: news.pull }),
    }));
  }

  /** Undefined for a call that this computer answers itself. */
  take(
    tool: string,
    caller: string,
    given: unknown,
    signal: AbortSignal,
  ): Promise<ToolOutcome | AtHome> | undefined {
    const input = (given ?? {}) as Record<string, unknown>;
    const { computer: wanted, ...rest } = input;
    if (wanted === anyComputer)
      return this.#answer(caller, () => this.#startAnywhere(caller, rest, tool, signal));
    if (typeof wanted === "string")
      return this.#answer(caller, () => {
        const computer = this.#named(wanted);
        if (tool === "session_start" || tool === "subagent_start")
          return this.#start(computer, caller, rest as StartInput, tool, signal);
        return this.#forward(computer, caller, tool, rest, signal);
      });
    const ids = Array.isArray(input.sessions) ? (input.sessions as string[]) : [input.session];
    const places = ids.map((id) => (typeof id === "string" ? this.#placeOf(id) : undefined));
    if (!places.some(Boolean)) return undefined;
    return this.#answer(caller, () => {
      const [first] = places;
      if (!first || places.some((place) => place?.computer !== first.computer))
        throw new ActionError("invalid_input", "Wait for the sessions of one computer at a time");
      const sessions = places.map((place) => place!.session);
      return this.#forward(
        this.#withId(first.computer),
        caller,
        this.#toolFor(tool, caller, first),
        Array.isArray(input.sessions)
          ? { ...input, sessions }
          : { ...input, session: first.session },
        signal,
      );
    });
  }

  /** The linked computer of that name. Undefined when it is this one. */
  computerFor(wanted: string): LinkedComputer | undefined {
    if (wanted === anyComputer)
      throw new ActionError("invalid_input", "Give the name of one computer");
    const { computer, name } = this.#options.here();
    const isHere = wanted === computer || wanted.trim().toLowerCase() === name.trim().toLowerCase();
    return isHere && !this.#matches(wanted).length ? undefined : this.#named(wanted);
  }

  /** Starts the session of a thread on a computer that `computerFor` gave. */
  startThread(
    computer: LinkedComputer,
    caller: string,
    input: StartInput,
    thread: ThreadStart,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    return this.#answer(caller, () =>
      this.#start(computer, caller, input, "session_start", signal, thread),
    );
  }

  /** Runs a session tool for a coordinator on the session of a thread. */
  askThread(
    row: Pick<AwaySessionRow, "computer" | "session">,
    caller: string,
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    return this.#answer(caller, () =>
      this.#forward(
        this.#withId(row.computer),
        caller,
        tool,
        { ...input, session: row.session },
        signal,
      ),
    );
  }

  /**
   * Asks to stop a thread even if its starter is archived or deleted. False if the request could not be sent
   * or was refused. A lost reply can still mean the pause stopped the thread.
   */
  async stopThread({ computer, starter, session, news }: AwaySessionRow): Promise<boolean> {
    const line = this.#options.linked().find((one) => one.computer === computer)?.line;
    if (!line || !this.#canAsk(starter)) return false;
    const claim = this.#claim(starter);
    const mode = isHigher(news.mode, claim.mode) ? news.mode : claim.mode;
    const asked = { tool: "session_stop", claim: { ...claim, mode }, input: { session } };
    const answer = await line.ask(asked, askMs, new AbortController().signal);
    return "text" in answer || ("lost" in answer && answer.lost !== "away");
  }

  /** Whether the computer is away for so long that this is worth a word. */
  isAway(computer: string): boolean {
    return !!this.#breaks.get(computer)?.isSaid;
  }

  awaitsConnection(computer: string): boolean {
    return (
      !this.#open.has(computer) && this.#options.linked().some((one) => one.computer === computer)
    );
  }

  async list(caller: string, signal: AbortSignal): Promise<ToolOutcome> {
    return this.#answer(caller, async () => {
      const { linked, projects, conversation } = this.#options;
      const here = new Map(
        projects().flatMap(({ id, shared }) => (shared?.key ? [[shared.key, id]] : [])),
      );
      const clean = (text: string) => conversation().scrub(caller, text);
      const computers = await Promise.all(
        linked().map(async ({ computer, name, line, message }) => {
          const about = { computer: clean(name), id: computer };
          const described = await this.#describe(line, signal);
          if (!described)
            return {
              ...about,
              reachable: false,
              why:
                message ??
                (line?.isOld
                  ? `${name} is too old for this. Update Whaleshark there.`
                  : `${name} does not answer now.`),
            };
          const { projects: there, agents, ...busy } = described;
          return {
            ...about,
            reachable: true,
            projects: there.flatMap((one) => {
              const project = here.get(one.key);
              return project ? [{ project, name: clean(one.name) }] : [];
            }),
            agents: agents.filter(({ isReady }) => isReady).map(({ id }) => clean(id)),
            ...busy,
          };
        }),
      );
      const result = { computers, omitted: 0 };
      while (Buffer.byteLength(JSON.stringify(result)) > maxResultBytes) {
        result.computers.pop();
        result.omitted++;
      }
      return { text: JSON.stringify(result) };
    });
  }

  async #describe(
    line: LinkedComputer["line"],
    signal?: AbortSignal,
  ): Promise<Described | undefined> {
    const question = { tool: "describe", claim: {}, input: {} };
    const answer = await line?.ask(question, describeMs, signal ?? new AbortController().signal);
    return answer && "text" in answer
      ? describedSchema.safeParse(parsed(answer.text)).data
      : undefined;
  }

  /** The word of a linked computer about the sessions that were started there. */
  said(computer: string, message: Extract<Said, { is: "news" | "told" }>): void {
    const heard = this.#heard.get(computer) ?? new Set();
    if (message.is === "news") {
      const previous = heard.size;
      heard.add(message.news.session);
      if (previous < oldInventoryLimit && heard.size === oldInventoryLimit)
        queueMicrotask(() => void this.#checkMissing(computer, heard));
      this.#heard.set(computer, heard);
      this.#hear(computer, message.news);
      const { session } = message.news;
      return this.#options.threads?.heard(awaySessionId({ role: "for", computer, session }));
    }
    this.#heard.delete(computer);
    for (const row of this.#options.store.working(computer))
      if (!heard.has(row.session) && !this.#pending(row))
        this.#end(row, "is no longer among the sessions there: it was archived or removed");
  }

  #pending({ computer, starter, news }: AwaySessionRow) {
    return news.startId && this.#options.store.findStart(news.startId, computer, starter);
  }

  async #checkStarts(
    computer: string,
    pending: { session: string; startId: string }[],
  ): Promise<void> {
    const { linked, store, threads } = this.#options;
    const peer = linked().find((one) => one.computer === computer);
    if (!peer) return;
    for (const { session, startId } of pending) {
      if (!this.#canAsk(session)) continue;
      const answer = await this.#ask(
        peer,
        session,
        "start_status",
        {},
        askMs,
        new AbortController().signal,
        startId,
      );
      if (!store.findStart(startId, computer, session)) continue;
      if (
        "error" in answer &&
        answer.error.startsWith("unsupported:") &&
        !threads?.awaitsStart(startId)
      )
        store.forgetStart(startId);
      if (!("text" in answer)) continue;
      const unsent =
        answer.text === "true" && store.withStart(startId, computer)?.news.state === "idle";
      if (answer.text !== "false" && !unsent) continue;
      store.forgetStart(startId);
      for (const row of store.working(computer))
        if (row.news.startId === startId && row.starter === session)
          this.#end(row, "is no longer among the sessions there: it was archived or removed");
      threads?.neverBegan(startId);
    }
  }

  async #checkMissing(computer: string, heard: Set<string>): Promise<void> {
    const { linked, store, threads } = this.#options;
    const peer = linked().find((one) => one.computer === computer);
    if (!peer || this.#heard.get(computer) !== heard) return;
    const signal = new AbortController().signal;
    for (const row of store.working(computer)) {
      if (this.#heard.get(computer) !== heard) return;
      if (
        !(row.isChild || threads?.has(row.id)) ||
        this.#pending(row) ||
        heard.has(row.session) ||
        !this.#canAsk(row.starter)
      )
        continue;
      const answer = await this.#ask(
        peer,
        row.starter,
        "session_read",
        { session: row.session, itemChars: 200 },
        askMs,
        signal,
      );
      if (this.#heard.get(computer) !== heard || heard.has(row.session) || !("text" in answer))
        continue;
      const result = finishedSession.safeParse(parsed(answer.text)).data?.session;
      if (!result || result.id !== row.session) continue;
      if (result.archivedAt != null)
        this.#end(row, "is no longer among the sessions there: it was archived or removed");
      else
        this.#hear(computer, {
          ...row.news,
          state: result.state,
          at: result.lastActivity,
          request: undefined,
        });
    }
  }

  /** The line to a computer opened or broke. `hasMoved` when this computer may be why it broke. */
  lineChanged(computer: string, isOpen: boolean, hasMoved = false): void {
    const { clock, store, threads } = this.#options;
    this.#heard.delete(computer);
    const broken = this.#breaks.get(computer);
    if (isOpen) {
      this.#open.add(computer);
      this.sharing.look();
      clock.clearTimeout(broken?.timer);
      this.#breaks.delete(computer);
      const starters = store.working(computer).map(({ starter }) => starter);
      this.#tellModes(computer, [...(this.#askers.get(computer) ?? []), ...starters]);
      void this.#checkStarts(computer, store.pendingStarts(computer));
      threads?.lineChanged(computer);
      return;
    }
    if (this.#open.delete(computer) && !hasMoved) this.sharing.wentAway(computer);
    if (broken) return;
    const mark = { timer: undefined as unknown, isSaid: false };
    this.#breaks.set(computer, mark);
    mark.timer = clock.setTimeout(() => {
      mark.isSaid = true;
      threads?.lineChanged(computer);
      const working = store
        .working(computer)
        .filter((row) => isAwaited(row) && !threads?.has(row.id));
      for (const starter of new Set(working.map((row) => row.starter))) {
        const row = working.find((one) => one.starter === starter)!;
        const own = working.filter((one) => one.starter === starter);
        const line = `${this.#nameOf(computer)} cannot be reached now. ${workersText(own)} on there. You hear of the end when that computer is back, so you need not wait or start it again.`;
        this.#tell(row, line, line);
      }
    }, awayMs);
  }

  modeChanged(session: string): void {
    const { store, threads } = this.#options;
    for (const starter of [session, ...(threads?.before(session) ?? [])]) {
      const asked = [...this.#askers].flatMap(([computer, all]) =>
        all.has(starter) ? computer : [],
      );
      for (const computer of new Set([...asked, ...store.computersOf(starter)]))
        this.#tellModes(computer, [starter]);
    }
  }

  /** A computer that is away hears it when it is back. */
  #tellModes(computer: string, sessions: string[]): void {
    const line = this.#options.linked().find((one) => one.computer === computer)?.line;
    if (line?.state !== "open" || line.isOld) return;
    const claims = [...new Set(sessions)]
      .filter((session) => this.#canAsk(session))
      .map((session) => this.#claim(session));
    for (let from = 0; from < claims.length; from += maxClaimsAtOnce)
      if (!line.tellModes(claims.slice(from, from + maxClaimsAtOnce)))
        return void this.#stopHigher(computer, line, claims);
  }

  /** For a computer that cannot lower its work. It lets a caller stop only what is not above it. */
  async #stopHigher(
    computer: string,
    line: NonNullable<LinkedComputer["line"]>,
    claims: Claim[],
  ): Promise<void> {
    const { signal } = new AbortController();
    for (const claim of claims) {
      const above = this.#options.store
        .working(computer)
        .filter(
          ({ starter, news }) => starter === claim.session && isHigher(news.mode, claim.mode),
        );
      for (const { session, news } of above) {
        const asked = { tool: "session_stop", claim: { ...claim, mode: news.mode } };
        await line.ask({ ...asked, input: { session } }, askMs, signal);
      }
      if (above.length) await line.ask({ tool: "agent_list", claim, input: {} }, askMs, signal);
    }
  }

  /** The person ended the link. */
  unlinked(computer: string): void {
    this.#open.delete(computer);
    this.#options.clock.clearTimeout(this.#breaks.get(computer)?.timer);
    this.#breaks.delete(computer);
    this.#heard.delete(computer);
    this.#askers.delete(computer);
    this.#options.threads?.unlinked(computer);
    this.#options.store.forgetStarts(computer);
    for (const row of this.#options.store.working(computer))
      this.#end(
        row,
        "is out of reach: the user ended the link to that computer. It may still work there",
      );
    for (const [session, of] of this.#known) if (of === computer) this.#known.delete(session);
  }

  // Which computer.

  nameOf(computer: string) {
    const found = this.#matches(computer);
    return found.length === 1 ? found[0]?.name : undefined;
  }

  #nameOf = (computer: string) => this.nameOf(computer) ?? "The other computer";

  #withId(computer: string): LinkedComputer {
    const found = this.#options.linked().find((one) => one.computer === computer);
    if (found) return found;
    throw new ActionError(errorCode.notAllowed, "The link to that computer was ended");
  }

  #matches(wanted: string) {
    return this.#options
      .linked()
      .filter(
        ({ computer, name }) =>
          computer === wanted || name.toLowerCase() === wanted.trim().toLowerCase(),
      );
  }

  #named(wanted: string): LinkedComputer {
    const found = this.#matches(wanted);
    if (found.length === 1) return found[0]!;
    throw new ActionError(
      errorCode.notFound,
      found.length
        ? "Several computers have that name. Give the id from computer_list"
        : "No linked computer has that name. See computer_list",
    );
  }

  #placeOf(id: string): { computer: string; session: string; row?: AwaySessionRow } | undefined {
    const named = readAwaySession(id);
    if (named) return named;
    const { store, conversation } = this.#options;
    if (conversation().isHere(id)) return undefined;
    const row = store.withSession(id);
    if (row) return { computer: row.computer, session: id, row };
    const computer = this.#known.get(id);
    return computer === undefined ? undefined : { computer, session: id };
  }

  #toolFor(tool: string, caller: string, { row }: { row?: AwaySessionRow }): string {
    const same = own.get(tool);
    if (same === undefined) return tool;
    if (row?.isChild && row.starter === caller) return same;
    throw new ActionError(errorCode.notAllowed, "You can act only on your own subagents here");
  }

  // Asking.

  /** What a guest or a stranger has a say in, and what another computer asked for, stays here. */
  #checkCaller(caller: string): void {
    const { conversation, hearsGuests } = this.#options;
    const server = conversation();
    server.checkMode(caller, caller);
    if (server.isGuidedFromAway(caller))
      throw new ActionError(
        errorCode.notAllowed,
        "Another computer asked for this work, and it cannot be passed on to a third one",
      );
    if (server.isFromForge(caller) || hearsGuests(caller))
      throw new ActionError(
        errorCode.notAllowed,
        "Others can write to this session, so it works on this computer only",
      );
  }

  async #answer<T>(caller: string, run: () => Promise<T>): Promise<T | { error: string }> {
    try {
      this.#checkCaller(caller);
      return await run();
    } catch (error) {
      if (error instanceof NowhereError)
        return { error: `not_allowed: ${this.#plain(caller, error.message)}` };
      if (!(error instanceof MethodError)) throw error;
      const isOurs = error instanceof ActionError;
      const message = isOurs ? error.message : "The action could not be completed";
      return { error: `${error.code}: ${this.#plain(caller, message)}` };
    }
  }

  #plain(caller: string, text: string): string {
    const clean = this.#options.conversation().scrub(caller, text);
    return cutString(clean.replace(/\p{Cc}/gu, " "), 800);
  }

  #canAsk(session: string): boolean {
    return this.#options.conversation().isHere(session) || this.#keptMode(session) !== undefined;
  }

  /** What may still be done for the threads of a deleted coordinator. */
  #keptMode(starter: string): PermissionMode | undefined {
    const server = this.#options.conversation();
    const next = this.#options.threads?.successor(starter);
    return next?.coordinator !== undefined && server.isHere(next.coordinator)
      ? server.session(next.coordinator).mode
      : next?.mode;
  }

  #claim(caller: string): Claim {
    const server = this.#options.conversation();
    const kept = server.isHere(caller) ? undefined : this.#keptMode(caller);
    if (kept) return { session: caller, mode: kept, hops: 0, depth: 0, hearsTurns: true };
    const { mode } = server.session(caller);
    return {
      session: caller,
      mode,
      hops: server.hops(caller),
      depth: server.depth(caller),
      hearsTurns: true,
    };
  }

  async #forward(
    computer: LinkedComputer,
    caller: string,
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    if (!(visitorTools as readonly string[]).includes(tool))
      throw new ActionError(
        errorCode.unsupported,
        "This is not possible for a session on another computer",
      );
    if (input.attachments !== undefined)
      throw new ActionError("invalid_input", "Files cannot be sent to another computer yet");
    if (input.project !== undefined)
      throw new ActionError("invalid_input", "Give either a project or a computer");
    const limit = typeof input.timeoutMs === "number" ? input.timeoutMs + spareMs : askMs;
    const sent = this.#withoutSecrets(caller, input);
    const answer = await this.#ask(computer, caller, tool, sent, limit, signal);
    return this.#outcome(computer, caller, answer);
  }

  #ask(
    { computer, line }: LinkedComputer,
    caller: string,
    tool: string,
    input: unknown,
    limitMs: number,
    signal: AbortSignal,
    startId?: string,
  ): Promise<PeerAnswer> {
    if (!line) return Promise.resolve({ lost: "away" });
    this.#askers.set(computer, (this.#askers.get(computer) ?? new Set()).add(caller));
    return line.ask(
      { tool, claim: { ...this.#claim(caller), ...(startId && { startId }) }, input },
      limitMs,
      signal,
    );
  }

  #withoutSecrets(caller: string, input: Record<string, unknown>) {
    const server = this.#options.conversation();
    const clean = (value: unknown, key: string): unknown => {
      if (typeof value === "string") {
        if (written.has(key)) return server.scrub(caller, value);
        checkValues(server, caller, [value]);
        return value;
      }
      if (Array.isArray(value)) return value.map((one) => clean(one, key));
      if (typeof value !== "object" || value === null) return value;
      return Object.fromEntries(
        Object.entries(value).map(([name, one]) => [name, clean(one, name)]),
      );
    };
    return clean(input, "") as Record<string, unknown>;
  }

  #outcome(
    { computer, name, line }: LinkedComputer,
    caller: string,
    answer: PeerAnswer,
  ): ToolOutcome {
    if ("error" in answer) return { error: this.#plain(caller, answer.error) };
    if ("lost" in answer)
      return { error: this.#plain(caller, lostText(name, answer.lost, !!line?.isOld)) };
    const result = parsed(answer.text);
    if (typeof result !== "object" || result === null || Array.isArray(result))
      return { error: `failed: ${this.#plain(caller, name)} gave no proper answer` };
    const found = idsSchema.safeParse(result).data;
    for (const one of [found?.session, ...(found?.sessions ?? [])])
      if (one) this.#know(one.id, computer);
    const server = this.#options.conversation();
    const text = JSON.stringify(result, (_key, value: unknown) =>
      typeof value === "string" ? server.scrub(caller, value) : value,
    );
    return Buffer.byteLength(text) > maxResultBytes
      ? { error: "failed: The answer of that computer was too large. Ask for less" }
      : { text };
  }

  #know(session: string, computer: string): void {
    if (session.length > 128 || this.#known.has(session)) return;
    this.#known.set(session, computer);
    if (this.#known.size > maxKnown) this.#known.delete(this.#known.keys().next().value!);
  }

  async #startAnywhere(
    caller: string,
    input: Record<string, unknown>,
    tool: string,
    signal: AbortSignal,
  ): Promise<ToolOutcome | AtHome> {
    if (tool !== "session_start" && tool !== "subagent_start")
      throw new ActionError("invalid_input", "Give the name of one computer");
    if (!this.#options.shares())
      throw new ActionError(
        errorCode.notAllowed,
        "The user did not let this computer choose. Give a computer from computer_list, or none to work here",
      );
    const start = input as StartInput;
    const wanted = {
      project: await this.#keyElsewhere(caller, start),
      agent: start.agent ?? this.#options.conversation().session(caller).data.agent,
    };
    const turn = await this.sharing.find(caller, wanted, roomMs, signal);
    if (!turn)
      throw new ActionError(errorCode.limitReached, "Too much work waits for a computer already");
    if ("place" in turn)
      return {
        text: JSON.stringify({
          started: false,
          waiting: true,
          place: turn.place,
          note: "Every computer that could do this is full. Nothing was started. Make the same call again to wait on: your place is kept for two minutes. Without a computer it starts here at once.",
        }),
      };
    const { computer, isHere, settled }: Given = turn.found;
    if (isHere) return { settled };
    try {
      return await this.#start(this.#withId(computer), caller, start, tool, signal);
    } finally {
      settled();
    }
  }

  /** What the project is called on the other computers. Undefined when they cannot do this work. */
  async #keyElsewhere(caller: string, input: StartInput): Promise<string | undefined> {
    try {
      return (await this.#prepare(caller, input)).ask.key;
    } catch (error) {
      if (error instanceof ActionError) return undefined;
      throw error;
    }
  }

  async #prepare(caller: string, input: StartInput) {
    const { conversation, project: read, repository, remote } = this.#options;
    const server = conversation();
    const own = server.session(caller).data.project;
    const id = input.project ?? own;
    checkValues(server, caller, [input.project]);
    const project = await read(id);
    if (!project) throw new ActionError(errorCode.notFound, projectIdHint);
    const target = id === own ? { session: caller } : { project: id };
    return awayStart(server, caller, input, {
      project,
      repository: await repository(target),
      remote: await remote(project),
    });
  }

  async #start(
    computer: LinkedComputer,
    caller: string,
    input: StartInput,
    tool: string,
    signal: AbortSignal,
    thread?: ThreadStart,
  ): Promise<ToolOutcome> {
    const { conversation, clock, store } = this.#options;
    const server = conversation();
    const isChild = tool === "subagent_start";
    const { ask, missing } = await this.#prepare(caller, input);
    if (!isChild && !thread) countStart(server, caller);
    const ticket = isChild ? server.reserveChild(caller, signal) : undefined;
    const startId = randomUUID();
    if (ticket) this.#releaseChild.set(startId, ticket.release);
    try {
      thread?.asked(startId, computer);
      store.rememberStart(startId, computer.computer, caller, isChild, clock.now());
      const answer = await this.#ask(computer, caller, "start", ask, startMs, signal, startId);
      if ("error" in answer || ("lost" in answer && answer.lost === "away"))
        store.forgetStart(startId);
      if ("lost" in answer && answer.lost === "late")
        void this.#checkStarts(computer.computer, [{ session: caller, startId }]);
      const outcome = this.#outcome(computer, caller, answer);
      const isUnclear = () => {
        if (thread && "text" in answer)
          void this.#checkStarts(computer.computer, [{ session: caller, startId }]);
      };
      if ("error" in outcome) {
        if (!("lost" in answer)) ticket?.failed();
        isUnclear();
        return outcome;
      }
      const result = parsed(outcome.text) as Record<string, unknown>;
      const started = startedSchema.safeParse(result).data;
      if (!started) {
        isUnclear();
        return { error: "failed: That computer gave no proper answer" };
      }
      const { session, sent, reportsBack } = started;
      delete result.reportsBack;
      const id = awaySessionId({ role: "for", computer: computer.computer, session: session.id });
      if (thread && !sent) {
        store.forgetStart(startId);
        this.#early.delete(id);
        const code = typeof result.code === "string" ? result.code : "failed";
        const why = typeof result.message === "string" ? " " + result.message : "";
        throw new ActionError(code, `${computer.name} did not accept the first message.${why}`);
      }
      const row: AwaySessionRow = {
        id,
        computer: computer.computer,
        session: session.id,
        starter: caller,
        isChild,
        created: clock.now(),
        news: {
          session: session.id,
          starter: caller,
          state: sent ? "working" : "idle",
          title: cutString(session.title, maxTitleLength),
          agent: session.agent,
          mode: session.mode,
          hops: server.hops(caller) + 1,
          at: 0,
          ...(reportsBack && { starterTurn: { runs: sent } }),
        },
        run: undefined,
      };
      if (!store.get(row.id)) this.#record(row);
      this.#options.threads?.began(startId, row);
      store.forgetStart(startId);
      const early = this.#early.get(row.id);
      this.#early.delete(row.id);
      if (early || thread)
        queueMicrotask(() => {
          if (early) this.#hear(computer.computer, early);
          this.#options.threads?.heard(row.id);
        });
      const note = isChild
        ? "Its result will arrive without waiting or polling, also when that computer is away for a while."
        : thread
          ? threadNote
          : reportsBack
            ? reportedNote
            : notReportedNote;
      return {
        text: JSON.stringify({
          ...result,
          computer: computer.name,
          note,
          ...(missing !== undefined && { missing }),
        }),
      };
    } finally {
      this.#releaseChild.delete(startId);
      ticket?.release();
    }
  }

  // What comes of it.

  #record(row: AwaySessionRow): void {
    if (row.isChild && isWorking(row.news)) row.run = this.#show(row, row.news);
    this.#options.store.add(row);
    if (row.isChild) this.#options.sessions().awayChanged(row.starter);
  }

  #recover(id: string, computer: string, news: News): AwaySessionRow | undefined {
    const { startId, session, starter } = news;
    if (!startId) return undefined;
    const { store } = this.#options;
    const pending = store.findStart(startId, computer, starter);
    if (!pending) return undefined;
    const row: AwaySessionRow = {
      id,
      computer,
      session,
      starter,
      ...pending,
      news: {
        ...news,
        state: news.state === "idle" ? "idle" : "working",
        at: news.state === "idle" ? news.at : 0,
        request: undefined,
        report: undefined,
        error: undefined,
        starterTurn: news.starterTurn && { runs: true },
      },
      run: undefined,
    };
    this.#record(row);
    this.#releaseChild.get(startId)?.();
    this.#early.delete(id);
    return row;
  }

  #hear(computer: string, news: News): void {
    const { store } = this.#options;
    const id = awaySessionId({ role: "for", computer, session: news.session });
    const previous = store.get(id);
    const row = previous ?? this.#recover(id, computer, news);
    if (!row) {
      this.#early.delete(id);
      this.#early.set(id, news);
      if (this.#early.size > maxEarly) this.#early.delete(this.#early.keys().next().value!);
      return;
    }
    const before = row.news;
    if (news.state !== "idle" && news.startId && news.startId === before.startId) {
      if (!previous || (before.state === "idle" && this.#pending(row)))
        this.#options.threads?.began(news.startId, row);
      if (!isWorking(news) && this.#pending(row)) store.forgetStart(news.startId);
    }
    const isNew =
      news.state !== before.state ||
      news.at !== before.at ||
      news.request?.id !== before.request?.id ||
      news.starterTurn?.runs !== before.starterTurn?.runs ||
      news.starterTurn?.question !== before.starterTurn?.question ||
      news.starterTurn?.ended?.turn !== before.starterTurn?.ended?.turn;
    if (!isNew) {
      if (isSamePull(news.pull, before.pull)) return;
      const changed = { ...before, pull: news.pull };
      store.set(id, changed, row.run);
      this.#options.threads?.changed(row, changed);
      return;
    }
    let { run } = row;
    const works = isWorking(news);
    if (row.isChild && works && !run) run = this.#show(row, news);
    if (row.isChild && !works && run) {
      this.#show(row, news, run);
      run = undefined;
    }
    const starterTurn = withoutReport(news.starterTurn) ?? before.starterTurn;
    store.set(id, { ...news, report: undefined, starterTurn }, run);
    if (row.isChild && works !== isWorking(before))
      this.#options.sessions().awayChanged(row.starter);
    if (this.#options.threads?.changed(row, news)) return;
    if (!row.isChild) return this.#hearStarterTurn(row, news);
    if (!works && (isWorking(before) || news.at > before.at)) return this.#report(row, news);
    const { request } = news;
    if (request?.kind !== "question" || request.id === before.request?.id) return;
    this.#forwardQuestion(row, news, request.id);
  }

  /** What was heard before the first word about these turns was not awaited. */
  #hearStarterTurn(row: AwaySessionRow, news: News): void {
    const before = row.news.starterTurn;
    const now = news.starterTurn;
    if (!before || !now) return;
    const { ended, question } = now;
    if (ended && ended.turn !== before.ended?.turn) {
      const { state, report, error } = ended;
      this.#report(row, { ...news, state, report, error });
    }
    if (question !== undefined && question !== before.question)
      this.#forwardQuestion(row, news, question);
  }

  #forwardQuestion(row: AwaySessionRow, news: News, request: string): void {
    const line = questionWords(this.#source(row, news), this.#line(row, request, 128));
    this.#tell(row, line, line);
  }

  #source(row: AwaySessionRow, news: News): ReportSource {
    return {
      reporter: row.isChild ? "subagent" : "session",
      title: this.#titleOf(row, news),
      id: row.session,
      computer: this.#nameOf(row.computer),
    };
  }

  #line(row: AwaySessionRow, text: string, max: number): string {
    const clean = this.#options.conversation().scrub(row.starter, text);
    return cutString(clean.replace(/[\p{Cc}\u2028\u2029]/gu, " "), max);
  }

  #titleOf = (row: AwaySessionRow, news: News) => this.#line(row, news.title, subagentLimits.name);

  #report(row: AwaySessionRow, news: News): void {
    const status =
      news.state === "error"
        ? `failed: ${this.#line(row, news.error ?? "no reason was given", subagentLimits.error)}`
        : news.state === "stopped"
          ? "stopped"
          : "done";
    const { mode } = this.#options.conversation().session(row.starter);
    const isTrusted = permissionModes.indexOf(news.mode) >= permissionModes.indexOf(mode);
    const report =
      news.report === undefined || !isTrusted
        ? null
        : this.#options.conversation().scrub(row.starter, news.report);
    const { text, notice } = endedWords(this.#source(row, news), status, report);
    this.#tell(row, report === null ? notice : text, notice);
  }

  /** Nothing more is heard of the session. */
  #end(row: AwaySessionRow, why: string): void {
    const { starterTurn } = row.news;
    const news: News = {
      ...row.news,
      state: "stopped",
      request: undefined,
      ...(starterTurn && { starterTurn: { ...starterTurn, runs: false, question: undefined } }),
    };
    if (row.run) this.#show(row, news, row.run);
    this.#options.store.set(row.id, news, undefined);
    if (row.isChild) this.#options.sessions().awayChanged(row.starter);
    if (this.#options.threads?.ended(row, why)) return;
    if (!isAwaited(row)) return;
    const line = goneWords(this.#source(row, news), why);
    this.#tell(row, line, line);
  }

  #tell(row: AwaySessionRow, text: string, notice: string): void {
    this.#options.sessions().reportFromAway(row.id, row.starter, {
      text,
      notice,
      reporter: row.isChild ? "subagent" : "session",
    });
  }

  #show(row: AwaySessionRow, news: News, run?: AwayRun): AwayRun | undefined {
    const works = isWorking(news);
    const { conversation, clock, sessions } = this.#options;
    const report =
      works || news.report === undefined ? null : conversation().scrub(row.starter, news.report);
    const result = report === null ? null : cutString(report, maxReportLength);
    const status = works
      ? "running"
      : news.state === "error"
        ? "failed"
        : news.state === "stopped"
          ? "stopped"
          : "done";
    const content: Subagent = {
      kind: "subagent",
      name: this.#titleOf(row, news) || null,
      description: news.agent,
      depth: Math.min(conversation().depth(row.starter) + 1, subagentLimits.depth),
      status,
      progress: null,
      result,
      resultCut: result !== report,
      duration: works || !run ? null : Math.max(0, clock.now() - run.time),
      ...(status === "failed" && {
        error: this.#line(row, news.error ?? "It failed", subagentLimits.error),
      }),
      on: { computer: row.computer, name: this.#nameOf(row.computer), session: row.session },
    };
    return sessions().showAwayRun(row.starter, content, run);
  }
}

/** Whether its starter waits to hear of what it does now. */
const isAwaited = ({ isChild, news }: AwaySessionRow) => isChild || !!news.starterTurn?.runs;

const withoutReport = (turn: News["starterTurn"]): News["starterTurn"] =>
  turn && { ...turn, ...(turn.ended && { ended: { ...turn.ended, report: undefined } }) };

function workersText(rows: AwaySessionRow[]): string {
  const [first] = rows;
  const what = rows.every(({ isChild }) => isChild)
    ? "subagent"
    : rows.some(({ isChild }) => isChild)
      ? undefined
      : "session";
  if (rows.length === 1 && first)
    return what === "subagent"
      ? `Your subagent ${first.session} works`
      : `The session ${first.session} that you started works`;
  if (what === undefined) return `Your ${rows.length} subagents and sessions work`;
  return what === "subagent"
    ? `Your ${rows.length} subagents work`
    : `The ${rows.length} sessions that you started work`;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function lostText(name: string, lost: "away" | "broke" | "late", isOld: boolean): string {
  if (isOld) return `unsupported: ${name} is too old for this. Update Whaleshark there`;
  switch (lost) {
    case "away":
      return `away: ${name} cannot be reached now. Sessions there go on, and you hear the end of your subagents when it is back`;
    case "broke":
      return `away: The way to ${name} broke during the call, so it may or may not have been done there. Sessions there go on, and you hear the end of your subagents when it is back`;
    case "late":
      return `timed_out: ${name} did not answer in time, so it may or may not have been done there`;
  }
}
