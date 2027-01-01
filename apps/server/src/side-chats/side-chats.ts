import { randomUUID } from "node:crypto";
import {
  errorCode,
  itemContentSchema,
  type EventData,
  type ItemContent,
  type ParsedParams,
  type Result,
  type SideChat,
} from "@whaleshark/protocol";
import type { AdapterEvent, AdapterSession, AgentAdapter, UsageEvent } from "../adapter.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import type { AgentProcessRecorder } from "../agent-records.ts";
import { conversationOf, openCopy } from "./open-copy.ts";
import { QuickReplies } from "./quick-replies.ts";
import { noErrorGiven, unexpectedExit } from "../failure-words.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import type { RawLogWriter } from "../raw-log.ts";
import { archiveActivity } from "../merge-archive.ts";
import { idleCloseMs, stopTimeoutMs, type SideChatSource } from "../sessions.ts";
import { settlement, type TurnOutcome } from "../turn-outcome.ts";
import { closed, Timeline, type SessionClock } from "../timeline.ts";
import { TimelineFeed, type TimelineListener } from "../timeline-feed.ts";
import type { SessionTools } from "../tools/endpoint.ts";
import type { UsageHistory, UsageTurn } from "../usage/history.ts";
import { scrubbedError, type AgentVariableValues } from "../variables.ts";
import { hasSideChats } from "./agent.ts";
import { laterNote, openingNote } from "./notes.ts";
import { brokeOut, shownTool } from "./shown-tools.ts";
import { SideChatStore, type SideChatRecord } from "./store.ts";

/** How long the agent of a chat that nobody looks at stays open. */
export const unwatchedCloseMs = 5 * 60_000;
export const restoreMs = 10 * 60_000;
/** The tokens of a conversation from which on reading it anew is worth a word about its cost. */
export const longConversation = 50_000;

export const nothingToCopyText =
  "The session has no conversation to ask about yet. Send it a message first.";
export const brokeOutText =
  "The agent did something a side chat may not do, so Whaleshark stopped it.";
export const chatGoneText =
  "The agent's copy of the conversation could not be found. Ask again to start from a new copy.";

type StateListener = (chat: EventData<"sideChats.changed">) => void;

interface Turn {
  usage: UsageTurn;
  finishCopy?: () => void;
  stop?: unknown;
}

interface Live {
  record: SideChatRecord;
  timeline: Timeline;
  feed: TimelineFeed;
  listeners: Set<StateListener>;
  secrets: GivenSecrets;
  scrub: SideChatSource["scrub"];
  /** Grows whenever the agent is let go, so that nothing it reports late counts. */
  generation: number;
  agent?: AdapterSession;
  opening?: Promise<AdapterSession | undefined>;
  exitWhileOpening?: Extract<AdapterEvent, { type: "exited" }>;
  /** The `seq` of the session when its conversation was copied. */
  copiedAt?: number;
  preparedReference?: string;
  turn?: Turn;
  usageTurn?: UsageTurn;
  idle?: unknown;
}

export interface SideChatsOptions {
  autoRefresh?: () => boolean;
  store: SideChatStore;
  epoch: string;
  adapters: readonly AgentAdapter[];
  source: (session: string) => SideChatSource;
  usage: UsageHistory;
  tools: SessionTools;
  emptyTools: SessionTools;
  toolNames: ReadonlySet<string>;
  /** It never rejects. */
  environment: () => Promise<AgentEnvironment>;
  checkAgent?: (target: { project: string; agent: string }) => void;
  variables: (agent: string) => AgentVariableValues;
  projectVariables: (project: string) => AgentVariableValues;
  processesFor: (session: string) => AgentProcessRecorder;
  rawLog: RawLogWriter;
  clock: SessionClock;
  log: (line: string) => void;
  /** Escalates an error that the server cannot go on from. */
  fail: (error: unknown) => void;
}

const gone = () => new MethodError(errorCode.notFound, "This side chat no longer exists.");

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The chats beside sessions. A chat's agent starts as a copy of the session's conversation, held to
 * the tools that only read, and what it says never reaches the session.
 */
export class SideChats {
  readonly quick: QuickReplies;
  #options: SideChatsOptions;
  #lists = new Map<string, Set<() => void>>();
  #live = new Map<string, Live>();
  #closing = new Set<Promise<void>>();
  #closed = false;

  constructor(options: SideChatsOptions) {
    this.#options = options;
    this.quick = new QuickReplies(options);
    for (const chat of options.store.interrupted()) this.#recovered(chat);
  }

  find(query: string): Result<"sideChats.find"> {
    return { chats: this.#options.store.find(query) };
  }

  working(session: string) {
    for (const live of this.#live.values())
      if (live.record.session === session && live.turn) return true;
    return false;
  }

  checkRecovery(session: string) {
    for (const { record, agent } of this.#live.values()) {
      if (record.session !== session || !record.asked || !agent) continue;
      if (!record.reference || agent.canResume === false)
        throw new MethodError(
          errorCode.notAllowed,
          "The side chat cannot resume. Restore the original folder and check again.",
        );
    }
  }

  /** The session a chat belongs to. */
  sessionOf(chat: string): string {
    return this.#kept(chat).record.session;
  }

  /** Lets go of the chats of a session that no longer exists. */
  forget(session: string): void {
    this.quick.cancel(session);
    for (const live of this.#live.values()) {
      if (live.record.session !== session || this.#options.store.chat(live.record.id)) continue;
      void this.#letGo(live);
      live.turn = undefined;
      this.#drop(live);
    }
  }

  has(id: string): boolean {
    return this.#live.has(id) || this.#options.store.chat(id) !== undefined;
  }

  list({ session, archived }: ParsedParams<"sideChats.list">): Result<"sideChats.list"> {
    this.#usable(session);
    return { chats: this.#options.store.list(session, !!archived) };
  }

  watchList(session: string, changed: () => void) {
    const listeners = this.#lists.get(session) ?? new Set();
    this.#lists.set(session, listeners.add(changed));
    return () => {
      listeners.delete(changed);
      if (!listeners.size) this.#lists.delete(session);
    };
  }

  open({
    session,
    create,
    chat,
    fresh,
    replace,
    check,
  }: ParsedParams<"sideChats.open">): Result<"sideChats.open"> {
    const source = this.#usable(session);
    const { store, clock } = this.#options;
    if ((create && chat) || ((create || chat) && (fresh || replace)))
      throw new MethodError(errorCode.invalidParams, "Choose one way to open the side chat.");
    const current = create ? undefined : chat ? store.chat(chat) : store.ofSession(session);
    if (chat && current?.session !== session) throw gone();
    const receipt = check ? { accepted: store.received(session, check) } : {};
    if (fresh && replace && current?.id !== replace)
      throw new MethodError(errorCode.conflict, "The side chat has changed.");
    if (current && !fresh) {
      const live = this.#get(current.id);
      if (current.deletedAt === null) this.#ready(live);
      return { chat: { ...this.#shown(live), ...receipt } };
    }
    this.#checkStart(source);
    if (current) {
      if (replace) this.#remove(this.#get(current.id));
      else this.#save(this.#get(current.id), { independent: true });
    }
    const record: SideChatRecord = {
      independent: !!create,
      id: randomUUID(),
      session,
      agent: source.session.agent,
      reference: undefined,
      seq: 0,
      asked: false,
      working: false,
      usageSoFar: undefined,
      created: clock.now(),
      deletedAt: null,
    };
    store.insert(record);
    const live = this.#hold(record);
    this.#ready(live);
    return { chat: { ...this.#shown(live), ...receipt } };
  }

  received({ session, key }: ParsedParams<"sideChats.received">): Result<"sideChats.received"> {
    return { accepted: this.#options.store.received(session, key) };
  }

  send({ chat, text, quotes, key }: ParsedParams<"sideChats.send">): Result<"sideChats.send"> {
    const live = this.#get(chat);
    const { store, clock } = this.#options;
    if (key && store.received(live.record.session, key)) return {};
    if (live.record.deletedAt !== null) throw gone();
    const source = this.#usable(live.record.session);
    if (live.turn)
      throw new MethodError(errorCode.sessionBusy, "The side chat is still answering.");
    this.#options.checkAgent?.({
      project: source.session.project,
      agent: live.record.reference ? live.record.agent : source.session.agent,
    });
    if (!live.record.reference) this.#checkStart(source);
    const first = !live.record.reference;
    const now = clock.now();
    const record = { ...live.record, asked: true, working: true };
    live.timeline.commit(() => {
      live.timeline.addUser(text, now, [], undefined, key, store.quoteLinks(chat, text, quotes));
      store.update({ ...record, seq: live.timeline.seq });
    });
    live.record = { ...record, seq: live.timeline.seq };
    const turn: Turn = {
      usage: {
        seq: store.usageTurn(live.record.session),
        at: now,
        fast: source.session.agent === live.record.agent && !!source.session.fast,
      },
    };
    live.turn = turn;
    live.usageTurn = turn.usage;
    this.#changed(live);
    this.#rest(live);
    const note = first
      ? openingNote([...this.#options.toolNames], source.working)
      : laterNote(source.working);
    void this.#ask(live, turn, note + text);
    return {};
  }

  stop({ chat }: ParsedParams<"sideChats.stop">): Result<"sideChats.stop"> {
    const live = this.#kept(chat);
    const { turn, agent } = live;
    if (!turn || turn.stop !== undefined) return {};
    if (!agent) {
      void this.#letGo(live);
      this.#settle(live, { kind: "stopped" });
      return {};
    }
    turn.stop = this.#options.clock.setTimeout(() => {
      if (live.turn !== turn) return;
      void this.#letGo(live);
      this.#settle(live, { kind: "stopped" });
    }, stopTimeoutMs);
    try {
      agent.interrupt();
    } catch (error) {
      this.#options.log(
        `Cannot interrupt the side chat ${chat}: ${live.secrets.scrubCut(reasonOf(error))}`,
      );
    }
    return {};
  }

  delete({ chat }: ParsedParams<"sideChats.delete">): Result<"sideChats.delete"> {
    this.#remove(this.#kept(chat));
    return {};
  }

  restore(
    { chat }: ParsedParams<"sideChats.restore">,
    multiple: boolean,
  ): Result<"sideChats.restore"> {
    const live = this.#get(chat);
    const { store } = this.#options;
    this.#usable(live.record.session);
    if (live.record.deletedAt !== null) {
      if (!multiple && live.record.deletedAt < this.#options.clock.now() - restoreMs) throw gone();
      const current = store.ofSession(live.record.session);
      if (!multiple && current?.asked)
        throw new MethodError(errorCode.conflict, "The newer side chat already has a question.");
      if (!multiple && current) this.#remove(this.#get(current.id));
      this.#save(live, { deletedAt: null, independent: multiple });
      this.#changed(live);
      this.#ready(live);
    }
    return { chat: this.#shown(live) };
  }

  subscribe(
    params: ParsedParams<"timeline.subscribe">,
    listener: TimelineListener,
    changed: StateListener,
    takesGrown = false,
  ): { result: Result<"timeline.subscribe">; unsubscribe: () => void } {
    const live = this.#get(params.session);
    const { result, unsubscribe } = live.feed.subscribe(
      this.#options.store,
      live.timeline.seq,
      params.cursor,
      listener,
      takesGrown && !params.whole,
    );
    live.listeners.add(changed);
    changed(this.#shown(live));
    this.#rest(live);
    return {
      result,
      unsubscribe: () => {
        unsubscribe();
        live.listeners.delete(changed);
        this.#rest(live);
      },
    };
  }

  fetch({ session, before }: ParsedParams<"timeline.fetch">): Result<"timeline.fetch"> {
    const page = this.#options.store.page(session, before);
    return {
      items: page.bodies.map(
        (body) => JSON.parse(body) as Result<"timeline.fetch">["items"][number],
      ),
      older: page.older,
    };
  }

  /** Ends what the chats of a session do, for a session that is archived or loses its folder. */
  async closeSession(session: string): Promise<void> {
    this.quick.cancel(session);
    const closing = [...this.#live.values()]
      .filter((live) => live.record.session === session)
      .map((live) => {
        const closed = this.#letGo(live);
        this.#settle(live, { kind: "stopped" });
        return closed;
      });
    await Promise.all(closing);
  }

  /** Lets go of agents that do not answer now, so that they start again with what changed. */
  reopen(matches: (session: SideChatSource["session"]) => boolean): void {
    for (const live of this.#live.values()) {
      if (live.turn || !(live.agent || live.opening)) continue;
      if (matches(this.#options.source(live.record.session).session)) void this.#letGo(live);
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#closing.add(this.quick.close());
    for (const live of this.#live.values()) {
      const { turn } = live;
      void this.#letGo(live);
      if (turn?.stop !== undefined) this.#options.clock.clearTimeout(turn.stop);
      if (turn) live.timeline.flushAll();
      this.#options.clock.clearTimeout(live.idle);
      live.timeline.dispose();
    }
    this.#live.clear();
    await Promise.all(this.#closing);
  }

  #adapter(id: string): AgentAdapter | undefined {
    return this.#options.adapters.find((adapter) => adapter.id === id);
  }

  #usable(session: string): SideChatSource {
    const source = this.#options.source(session);
    if (source.refusal) throw source.refusal;
    return source;
  }

  #checkStart({ session }: SideChatSource): void {
    this.#options.checkAgent?.(session);
    const adapter = this.#adapter(session.agent);
    if (!adapter || !hasSideChats(adapter))
      throw new MethodError(errorCode.notAllowed, "This agent cannot have a side chat.");
    if (conversationOf(session) === undefined)
      throw new MethodError(errorCode.notAllowed, nothingToCopyText);
  }

  #get(id: string): Live {
    const live = this.#live.get(id);
    if (live) return live;
    const record = this.#options.store.chat(id);
    if (!record) throw gone();
    return this.#hold(record.working ? this.#recovered(record) : record);
  }

  #kept(id: string): Live {
    const live = this.#get(id);
    if (live.record.deletedAt !== null) throw gone();
    return live;
  }

  /** The chat after a server that ended while it answered. */
  #recovered(chat: SideChatRecord): SideChatRecord {
    const { store, clock } = this.#options;
    const secrets = new GivenSecrets();
    const timeline = this.#timeline(chat, secrets, () => {});
    const now = clock.now();
    timeline.commit(() => {
      for (const { id, seq, body } of store.openItems(chat.id)) {
        const { time, ...item } = JSON.parse(body) as { time: number };
        timeline.rewrite({ id, seq, time }, closed(itemContentSchema.parse(item), null), now);
      }
      timeline.settle(now, { kind: "turn-end", outcome: "interrupted" });
      archiveActivity(store.db, chat.session, now);
      store.update({ ...chat, working: false, seq: timeline.seq });
    });
    return { ...chat, working: false, seq: timeline.seq };
  }

  #timeline(
    { id, seq }: SideChatRecord,
    secrets: GivenSecrets,
    publish: (batch: Parameters<TimelineFeed["publish"]>[0]) => void,
  ): Timeline {
    const { store, clock, fail } = this.#options;
    return new Timeline({
      sessionId: id,
      store,
      clock,
      seq,
      save: (next) => {
        const live = this.#live.get(id);
        if (live) live.record = { ...live.record, seq: next };
        store.setSeq(id, next);
      },
      fail,
      publish,
      scrub: (content) => {
        const own = secrets.scrubContent(content);
        return this.#live.get(id)?.scrub.content(own) ?? own;
      },
      withhold: (content) => {
        const own = secrets.withheld(content);
        return this.#live.get(id)?.scrub.withheld(own) ?? own;
      },
    });
  }

  #hold(record: SideChatRecord): Live {
    const secrets = new GivenSecrets();
    const feed = new TimelineFeed(record.id, this.#options.epoch);
    const live: Live = {
      record,
      timeline: this.#timeline(record, secrets, (batch) => feed.publish(batch)),
      feed,
      listeners: new Set(),
      secrets,
      scrub: this.#options.source(record.session).scrub,
      generation: 0,
    };
    this.#live.set(record.id, live);
    this.#rest(live);
    return live;
  }

  #shown({ record, turn }: Live): SideChat {
    const { session } = this.#options.source(record.session);
    const cold = this.#adapter(record.agent)?.copiesStartCold;
    return {
      id: record.id,
      session: record.session,
      working: turn !== undefined,
      empty: !record.asked,
      costsMore: !!cold && !record.reference && (session.context?.used ?? 0) >= longConversation,
      deleted: record.deletedAt !== null,
    };
  }

  #changed(live: Live): void {
    if (live.record.asked)
      for (const changed of this.#lists.get(live.record.session) ?? []) changed();
    if (live.listeners.size === 0) return;
    const chat = this.#shown(live);
    for (const listener of live.listeners) listener(chat);
  }

  #save(live: Live, change: Partial<SideChatRecord>): void {
    live.record = { ...live.record, ...change };
    this.#options.store.update(live.record);
  }

  #discardStaleCopy(live: Live, seq: number): void {
    if ((live.agent || live.opening) && !live.record.reference && live.copiedAt !== seq)
      void this.#letGo(live);
  }

  /** Has the agent open for the next question, as a fresh copy when nothing was asked yet. */
  #ready(live: Live): void {
    this.#rest(live);
    if (live.turn) return;
    const { seq, copyOf } = this.#options.source(live.record.session).session;
    if (!live.record.reference && copyOf && !copyOf.upTo) return;
    this.#discardStaleCopy(live, seq);
    if (!live.agent && !live.opening) void this.#start(live).catch(() => {});
  }

  /** Resolves with nothing when the agent was let go meanwhile. */
  #start(live: Live): Promise<AdapterSession | undefined> {
    const generation = ++live.generation;
    live.exitWhileOpening = undefined;
    const opening = this.#open(live, generation).then(
      async (agent) => {
        if (generation !== live.generation) {
          await agent?.close();
          return undefined;
        }
        live.opening = undefined;
        if (live.exitWhileOpening) {
          this.#report(live, live.exitWhileOpening);
          await agent?.close();
          return undefined;
        }
        live.agent = agent;
        return agent;
      },
      (error: unknown) => {
        const clean = scrubbedError(error, (text) => live.secrets.scrubCut(text));
        live.secrets.forget(generation);
        if (generation !== live.generation) return undefined;
        live.opening = undefined;
        live.generation++;
        this.#options.log(
          `The agent of side chat ${live.record.id} did not start: ${reasonOf(clean)}`,
        );
        throw clean;
      },
    );
    live.opening = opening;
    const ended = opening.then(
      () => {},
      () => {},
    );
    this.#closing.add(ended);
    void ended.then(() => this.#closing.delete(ended));
    return opening;
  }

  async #open(live: Live, generation: number): Promise<AdapterSession | undefined> {
    const options = this.#options;
    const source = this.#usable(live.record.session);
    const { session } = source;
    if (!live.record.reference) {
      this.#checkStart(source);
      if (live.record.agent !== session.agent) this.#save(live, { agent: session.agent });
    }
    const { agent } = live.record;
    const adapter = this.#adapter(agent);
    if (!adapter || !hasSideChats(adapter)) throw new Error("This agent cannot have a side chat.");
    live.copiedAt = session.seq;
    live.preparedReference = undefined;
    return openCopy(
      options,
      source,
      adapter,
      options.tools,
      live.record,
      live.secrets,
      generation,
      () => generation === live.generation && !this.#closed,
      (event) => {
        this.#report(live, event);
        if (event.type === "exited" && live.exitWhileOpening !== event)
          live.secrets.forget(generation);
      },
    );
  }

  async #ask(live: Live, turn: Turn, text: string): Promise<void> {
    try {
      while (!live.record.reference) {
        const source = this.#usable(live.record.session);
        this.#discardStaleCopy(live, source.session.seq);
        const fork = source.beginCopy();
        if (!(fork instanceof Promise)) {
          turn.finishCopy = fork;
          break;
        }
        await fork;
        if (this.#closed || live.turn !== turn) return;
      }
      const agent = live.agent ?? (await (live.opening ?? this.#start(live)));
      if (live.turn !== turn) return;
      if (!agent) throw new Error("The agent closed before it took the question. Ask again.");
      if (live.preparedReference !== undefined) {
        this.#save(live, { reference: live.preparedReference });
        live.preparedReference = undefined;
      }
      await agent.startTurn(text, []);
    } catch (error) {
      if (live.turn !== turn) return;
      this.#settle(live, { kind: "failed", error: live.secrets.scrubCut(reasonOf(error)) });
    }
  }

  #report(live: Live, event: AdapterEvent): void {
    const { turn } = live;
    switch (event.type) {
      case "exited":
        if (live.opening) {
          live.exitWhileOpening = event;
          return;
        }
        live.agent = undefined;
        live.generation++;
        return this.#settle(
          live,
          turn?.stop !== undefined
            ? { kind: "stopped" }
            : { kind: "failed", error: unexpectedExit(event) },
        );
      case "reference":
        turn?.finishCopy?.();
        if (event.reference === live.record.reference) return;
        if (turn) this.#save(live, { reference: event.reference });
        else live.preparedReference = event.reference;
        return;
      case "conversation-gone":
        void this.#letGo(live);
        live.preparedReference = undefined;
        this.#save(live, { reference: undefined, usageSoFar: undefined });
        return this.#settle(live, { kind: "failed", error: chatGoneText });
      case "usage":
        return this.#use(live, event);
      case "request":
        return this.#breakOut(live);
      case "turn-ended":
        if (turn?.stop !== undefined) return this.#settle(live, { kind: "stopped" });
        if (event.untaken) return;
        if (event.outcome === "failed")
          return this.#settle(live, { kind: "failed", error: event.error || noErrorGiven });
        return this.#settle(live, { kind: event.outcome });
      case "item-added":
      case "item-changed":
      case "text-appended":
        if (turn) this.#item(live, event);
        return;
      default:
    }
  }

  #item(
    live: Live,
    event: Extract<AdapterEvent, { type: "item-added" | "item-changed" | "text-appended" }>,
  ): void {
    const now = this.#options.clock.now();
    const { timeline } = live;
    if (event.type === "text-appended") {
      timeline.append(event.key, event.text, now);
      return;
    }
    const parsed = itemContentSchema.safeParse(event.content);
    if (!parsed.success) return;
    const fromMark = event.type === "item-added" && event.fromMark && parsed.data.kind === "tool";
    if (!fromMark && brokeOut(parsed.data, this.#options.toolNames)) return this.#breakOut(live);
    const content = this.#asShown(parsed.data);
    const { outputPending } = event;
    if (event.type === "item-added")
      timeline.add(event.key, content, now, undefined, outputPending);
    else
      timeline.change(event.key, content, now, event.keepOutput, outputPending, event.appendText);
  }

  #asShown(content: ItemContent): ItemContent {
    if (content.kind !== "tool") return content;
    const tool = shownTool(content.tool, this.#options.toolNames);
    return tool ? { ...content, tool } : content;
  }

  #breakOut(live: Live): void {
    this.#options.log(`Stopped the agent of side chat ${live.record.id}: it did more than read`);
    void this.#letGo(live);
    this.#settle(live, { kind: "failed", error: brokeOutText });
  }

  #use(live: Live, { totals, ...event }: UsageEvent): void {
    if (!live.usageTurn) return;
    const { session } = this.#options.source(live.record.session);
    const reason = this.#options.usage.record(
      { id: session.id, project: session.project, agent: live.record.agent },
      live.usageTurn,
      event,
    );
    if (reason) this.#options.log(`Dropped usage of side chat ${live.record.id}: ${reason}`);
    if (totals) this.#save(live, { usageSoFar: totals });
  }

  #settle(live: Live, outcome: TurnOutcome): void {
    const { turn } = live;
    if (!turn) return;
    turn.finishCopy?.();
    const { clock, store } = this.#options;
    if (turn.stop !== undefined) clock.clearTimeout(turn.stop);
    const record = { ...live.record, working: false };
    live.timeline.commit(() => {
      live.timeline.settle(clock.now(), settlement(outcome).turnEnd);
      store.update({ ...record, seq: live.timeline.seq });
      archiveActivity(store.db, record.session, clock.now());
    });
    live.record = { ...record, seq: live.timeline.seq };
    live.turn = undefined;
    this.#changed(live);
    this.#rest(live);
  }

  #letGo(live: Live): Promise<void> {
    live.turn?.finishCopy?.();
    const { agent, opening } = live;
    live.agent = undefined;
    live.opening = undefined;
    live.generation++;
    if (!agent)
      return (
        opening?.then(
          () => {},
          () => {},
        ) ?? Promise.resolve()
      );
    const closing = agent.close();
    this.#closing.add(closing);
    return closing.finally(() => this.#closing.delete(closing));
  }

  #remove(live: Live, now = this.#options.clock.now()): void {
    void this.#letGo(live);
    this.#settle(live, { kind: "stopped" });
    this.#save(live, { deletedAt: now });
    this.#changed(live);
    if (!live.record.asked) this.#forget(live.record.id);
    this.#options.log(`Deleted the side chat ${live.record.id}`);
  }

  #forget(id: string): void {
    const live = this.#live.get(id);
    if (live) this.#drop(live);
    this.#options.store.remove(id);
  }

  #drop(live: Live): void {
    this.#options.clock.clearTimeout(live.idle);
    live.timeline.dispose();
    this.#live.delete(live.record.id);
  }

  /** Counts down to the end of the agent, from now, unless it answers. */
  #rest(live: Live): void {
    const { clock } = this.#options;
    clock.clearTimeout(live.idle);
    live.idle = undefined;
    if (live.turn || this.#closed || this.#live.get(live.record.id) !== live) return;
    const watched = live.feed.subscribers > 0;
    live.idle = clock.setTimeout(
      () => {
        void this.#letGo(live);
        if (live.feed.subscribers === 0) this.#drop(live);
      },
      watched ? idleCloseMs : unwatchedCloseMs,
    );
  }
}
