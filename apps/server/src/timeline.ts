import { maxSubagents, omissionNotice } from "./subagent-progress.ts";
import { randomUUID } from "node:crypto";
import {
  errorCode,
  itemContentSchema,
  type ApprovalSubject,
  type QuoteLink,
  type Attachment,
  type ItemContent,
} from "@whaleshark/protocol";
import type { MessageMarks } from "./missions/passed-on.ts";
import type { ReportedContent } from "./adapter.ts";
import {
  copyText,
  fitContent,
  jsonBytes,
  jsonTextBytes,
  keepEnd,
  maxContentBytes,
} from "./item-size.ts";
import { MethodError } from "./method-error.ts";
import {
  inDurableTransaction,
  inTransaction,
  withRunChild,
  type StoredItem,
  type TimelineStore,
} from "./session-store.ts";

export interface SessionClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemSessionClock: SessionClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Whether less than `ms` went by since then. False when the clock was put back to before it. */
export function isWithin(clock: Pick<SessionClock, "now">, since: number, ms: number): boolean {
  const age = clock.now() - since;
  return age >= 0 && age < ms;
}

/** How long reported versions wait, at most, before they are committed together. */
export const batchMs = 100;
/** The size above which an item gets at most one new version a second. */
export const largeItemBytes = 256 * 1024;
/** How often a large item gets a new version, at most. */
export const largeItemIntervalMs = 1000;
/**
 * The most bytes of versions that wait for a batch and are not held back by the rule for large
 * items. Past it the batch is committed at once, so that a fast adapter cannot make the server
 * hold more.
 */
export const maxWaitingBytes = 4 * 1024 * 1024;

export function userContent(
  text: string,
  attachments: readonly Attachment[],
  sender?: string,
  quotes?: QuoteLink[],
  { forwarded, suggestion, names }: MessageMarks = {},
): Extract<ItemContent, { kind: "user" }> {
  return {
    kind: "user",
    ...(quotes && { quotes }),
    text,
    ...(attachments.length > 0 && { attachments: [...attachments] }),
    ...(sender !== undefined && { from: { session: sender } }),
    ...(forwarded && { forwarded }),
    ...(names && { names }),
    ...(suggestion && { suggestion }),
  };
}

/** Whether an item is still streaming or running, so that it can change. */
export function isOpen(content: ItemContent): boolean {
  if (content.kind === "agent" || content.kind === "thinking") return content.streaming;
  if (content.kind === "tool" || content.kind === "subagent") return content.status === "running";
  if (content.kind === "request") return content.outcome === "open";
  if (content.kind === "compaction") return content.status === "running";
  return false;
}

/** The content of an item once its turn has ended: no longer streaming, and no longer running. */
export function closed(content: ItemContent, duration: number | null): ItemContent {
  if (content.kind === "agent" || content.kind === "thinking") {
    return content.streaming ? { ...content, streaming: false } : content;
  }
  if (content.kind === "subagent" && content.status === "running") {
    const { awaited: _awaited, ...item } = content;
    return {
      ...item,
      status: "stopped",
      duration,
      ...(item.steps && {
        steps: item.steps.map((step) =>
          step.status === "running" ? { ...step, status: "stopped" as const } : step,
        ),
      }),
    };
  }
  if (content.kind === "tool" && content.status === "running") {
    return { ...content, status: "cancelled", duration: content.duration ?? duration };
  }
  if (content.kind === "request" && content.outcome === "open") {
    return { ...content, outcome: "cancelled" };
  }
  if (content.kind === "compaction" && content.status === "running") {
    return { ...content, status: "cancelled" };
  }
  return content;
}

function isCompletedCommand(
  content: ItemContent,
): content is Extract<ItemContent, { kind: "tool" }> & { tool: { kind: "command" } } {
  return content.kind === "tool" && content.tool.kind === "command" && content.status !== "running";
}

/** Whether an approval of `subject` could be about the tool of `content`. */
function isAlike(content: ItemContent, subject: ApprovalSubject): boolean {
  if (content.kind !== "tool") return false;
  const { kind } = content.tool;
  return subject.kind === "tool" ? kind !== "command" && kind !== "edit" : kind === subject.kind;
}

function isAbout(content: ItemContent, subject: ApprovalSubject): boolean {
  if (content.kind !== "tool") return false;
  const { tool } = content;
  if (subject.kind === "command")
    return tool.kind === "command" && tool.command.trim() === subject.command.trim();
  if (subject.kind === "tool") return tool.kind === "other" && tool.name === subject.name;
  const paths = new Set(subject.changes.map((change) => change.path));
  return tool.kind === "edit" && tool.changes.some((change) => paths.has(change.path));
}

interface Entry {
  id: string;
  key: string | undefined;
  seq: number | undefined;
  time: number;
  /** How long the item waited for the person, in milliseconds. */
  held: number;
  heldSince: number | undefined;
  content: ItemContent;
  size: number;
  open: boolean;
  outputPending?: boolean;
  textBefore: number;
  lastWritten: number | undefined;
  pending: boolean;
  waiting: number;
}

const finished = Symbol("finished");

/** How long an item ran by now, without the time it waited for the person. */
function ran({ time, held, heldSince }: Entry, now: number): number {
  return Math.max(0, (heldSince ?? now) - time - held);
}

export interface TimelineOptions {
  sessionId: string;
  store: TimelineStore;
  clock: SessionClock;
  /** The session's sequence number. */
  seq: number;
  /** Stores the session's sequence number. Called inside each transaction the timeline runs. */
  save: (seq: number) => void;
  /**
   * Escalates the error of every transaction the timeline runs that fails, whoever ran it: the
   * versions it gave `seq` and `rev` were not stored, so what the timeline holds in memory no
   * longer follows on from what was published. The server exits, and starts again from what it
   * stored.
   */
  fail: (error: unknown) => void;
  /**
   * Receives each committed batch of versions, once it has been committed: the `seq` before it,
   * the `seq` after it, and its versions in `rev` order.
   */
  publish?: (batch: CommittedBatch) => void;
  /**
   * Replaces what no stored or published version may hold. It runs on an item's whole content
   * before fitting and again on every version, so it must leave content it has already scrubbed
   * unchanged.
   */
  scrub?: (content: ItemContent) => ItemContent;
  /**
   * Leaves out of a version of an item that is still growing what could be the start of a value
   * `scrub` replaces. It runs on a copy, so that the timeline keeps the whole text.
   */
  withhold?: (content: ItemContent) => ItemContent;
  /** Told each reported item it took, whole, before the item is stored. */
  taken?: (key: string, content: ItemContent, added: boolean) => void;
}

export interface CommittedBatch {
  /** The session's `seq` before the batch. */
  previous: number;
  /** The session's `seq` after it. */
  seq: number;
  /** Its versions, in `rev` order. */
  versions: readonly StoredItem[];
}

/**
 * Every version is committed before any client can read it, and each committed batch is
 * published after its commit, by the caller that ran the transaction.
 */
export class Timeline {
  #options: TimelineOptions;
  #seq: number;
  #keys = new Map<string, Entry | typeof finished>();
  #subagents = new Map<string, Entry>();
  #held = new Map<string, Entry>();
  #omission?: { id: string; seq: number; time: number; count: number };
  #childRuns = new Map<string, string | undefined>();
  #pending = new Set<Entry>();
  #waitingBytes = 0;
  #timer: unknown;
  #timerAt = 0;
  #published: number;
  #unpublished: StoredItem[] = [];
  #failed = false;
  #jumped = false;

  constructor(options: TimelineOptions) {
    this.#options = options;
    this.#seq = options.seq;
    this.#published = options.seq;
  }

  /** The session's sequence number: the last `seq` or `rev` it gave. */
  get seq(): number {
    return this.#seq;
  }

  #sender?: string;

  withSender<T>(sender: string | null, send: () => T): T {
    const previous = this.#sender;
    this.#sender = sender ?? undefined;
    try {
      return send();
    } finally {
      this.#sender = previous;
    }
  }

  /** Adds the user's message. The caller runs it through `commit`, while no turn runs. */
  addUser(
    text: string,
    now: number,
    attachments: readonly Attachment[] = [],
    turn?: Extract<ItemContent, { kind: "user" }>["turn"],
    id?: string,
    quotes?: QuoteLink[],
    marks?: MessageMarks,
  ): void {
    const content = userContent(text, attachments, this.#sender, quotes, marks);
    if (turn) content.turn = turn;
    const entry = this.#entry(undefined, content, now);
    if (id !== undefined) entry.id = id;
    this.#write([this.#version(entry, now)]);
  }

  /**
   * Writes an item the server adds itself during a turn, with the id given, after every waiting
   * version, so that it follows what was reported before it. The caller runs it through `commit`.
   */
  addNow(id: string, content: ItemContent, now: number): StoredItem {
    const versions = this.#plan(now, true);
    const entry = this.#entry(undefined, content, now);
    entry.id = id;
    const version = this.#version(entry, now);
    this.#write([...versions, version]);
    return version;
  }

  /**
   * Leaves a gap that no client has a version for, so that every one loads the timeline anew. For
   * a change that takes stored items away. The caller runs it through `commit`, while no turn runs.
   */
  jump(): void {
    this.#seq += 2;
    this.#jumped = true;
    this.#options.save(this.#seq);
  }

  /** Writes a new version of an item that is not in the turn's batch. The caller runs it through `commit`. */
  rewrite(
    item: { id: string; seq: number; time: number },
    content: ItemContent,
    now: number,
  ): void {
    const entry = this.#entry(undefined, content, now);
    entry.id = item.id;
    entry.seq = item.seq;
    entry.time = item.time;
    this.#write([this.#version(entry, now)]);
  }

  /** A new item reported by the adapter. Returns why it was dropped, if it was. */
  add(
    key: string,
    reported: ReportedContent,
    now: number,
    replacesSubagent?: string,
    outputPending = false,
  ): string | undefined {
    if (this.#keys.has(key) || this.#subagents.has(key))
      return "an item added with a key already in use";
    const parsed = itemContentSchema.safeParse(reported);
    if (!parsed.success) return "an item that fails its schema";
    const content = parsed.data;
    if (
      content.kind === "user" ||
      content.kind === "session-move" ||
      content.kind === "agent-switch" ||
      content.kind === "page" ||
      content.kind === "build" ||
      content.kind === "proof" ||
      content.kind === "threads" ||
      content.kind === "turn-end" ||
      content.kind === "request"
    ) {
      return `an item of the kind ${content.kind}, which only the server adds`;
    }
    const entry = this.#entry(key, this.#withDuration(content, 0), now);
    if (content.kind === "subagent") {
      if (replacesSubagent !== undefined && this.#subagents.get(replacesSubagent)?.open === false)
        this.#subagents.delete(replacesSubagent);
      if (!this.#trackable()) return "too many running subagents";
      this.#subagents.set(key, entry);
    }
    entry.outputPending = outputPending && isCompletedCommand(content);
    this.#keys.set(key, entry);
    this.#options.taken?.(key, entry.content, true);
    this.#mark(entry, now);
    return undefined;
  }

  /**
   * The whole new content of an item, apart from a tool's output when `keepOutput` says to keep the
   * one it has. Returns why it was dropped, if it was.
   */
  change(
    key: string,
    reported: ReportedContent,
    now: number,
    keepOutput = false,
    outputPending = false,
    appendText = false,
  ): string | undefined {
    const tracked = this.#subagents.get(key);
    const entry = tracked ?? this.#keys.get(key);
    if (entry === undefined) return "a change for a key it does not know";
    if (entry === finished || (!entry.open && !tracked && !entry.outputPending)) {
      return "a change to an item that is no longer running or streaming";
    }
    const parsed = itemContentSchema.safeParse(reported);
    if (!parsed.success) return "an item that fails its schema";
    let content = this.#scrubbed(parsed.data);
    const current = entry.content;
    if (
      content.kind !== current.kind ||
      (content.kind === "tool" &&
        current.kind === "tool" &&
        current.tool.kind !== "other" &&
        content.tool.kind !== current.tool.kind)
    ) {
      return "a change to another kind of item";
    }
    if (
      keepOutput &&
      content.kind === "tool" &&
      current.kind === "tool" &&
      "output" in content.tool &&
      "output" in current.tool
    ) {
      const { output, outputTruncated } = current.tool;
      content = this.#scrubbed({ ...content, tool: { ...content.tool, output, outputTruncated } });
    }
    if (
      appendText &&
      (content.kind === "agent" || content.kind === "thinking") &&
      (current.kind === "agent" || current.kind === "thinking")
    ) {
      content = this.#scrubbed({ ...content, text: current.text + content.text });
    } else if ((content.kind === "agent" || content.kind === "thinking") && entry.textBefore > 0) {
      if (content.text.length < entry.textBefore) return "a change that takes back finished text";
      content = {
        ...content,
        text: copyText(content.text.slice(entry.textBefore)),
      };
    }
    if (entry.outputPending) {
      if (!isCompletedCommand(current) || !isCompletedCommand(content))
        return "a change that reopens a finished command";
      content = {
        ...current,
        tool: {
          ...current.tool,
          output: content.tool.output,
          outputTruncated: content.tool.outputTruncated,
        },
      };
      entry.outputPending = false;
    } else entry.outputPending = outputPending && isCompletedCommand(content);
    entry.content = this.#withDuration(content, ran(entry, now));
    entry.open = isOpen(entry.content);
    entry.size = jsonBytes(entry.content);
    this.#options.taken?.(key, entry.content, false);
    if (tracked && !this.#keys.has(key) && tracked.seq !== undefined) {
      const item = { id: tracked.id, seq: tracked.seq, time: tracked.time };
      this.commit(() => this.rewrite(item, entry.content, now));
      return undefined;
    }
    this.#mark(entry, now);
    return undefined;
  }

  /** Stops the clock of the running tool that an approval of `subject` is about. */
  hold(request: string, subject: ApprovalSubject, now: number): void {
    const running = [...this.#keys.values()].filter(
      (entry): entry is Entry =>
        entry !== finished &&
        entry.open &&
        entry.heldSince === undefined &&
        isAlike(entry.content, subject),
    );
    const entry =
      running.findLast(({ content }) => isAbout(content, subject)) ??
      (running.length === 1 ? running[0] : undefined);
    if (entry === undefined) return;
    entry.heldSince = now;
    this.#held.set(request, entry);
  }

  /** Lets the clock run on that `hold` stopped for this request. */
  release(request: string, now: number): void {
    const entry = this.#held.get(request);
    if (entry?.heldSince === undefined) return;
    this.#held.delete(request);
    entry.held += now - entry.heldSince;
    entry.heldSince = undefined;
    if (entry.open && entry.held > 0) this.#mark(entry, now);
  }

  #trackable() {
    if (this.#subagents.size + this.#childRuns.size < maxSubagents) return true;
    const ended = [...this.#subagents].find(([, item]) => !item.open);
    return ended !== undefined && this.#subagents.delete(ended[0]);
  }

  beginTurn() {
    this.#omission = undefined;
  }

  omitSubagents(time: number, count = 1) {
    if (this.#omission) {
      this.#omission.count += count;
      this.rewrite(this.#omission, omissionNotice(this.#omission.count), time);
    } else {
      const { id, seq } = this.addNow(randomUUID(), omissionNotice(count), time);
      this.#omission = { id, seq, time, count };
    }
  }

  /** Without a child the run is on another computer. */
  startChild(child: string | undefined, content: ItemContent, time: number) {
    if (!this.#trackable()) {
      this.omitSubagents(time);
      return;
    }
    const id = randomUUID();
    this.#childRuns.set(id, child);
    const { seq } = this.addNow(id, content, time);
    if (child !== undefined) this.#options.store.linkRun(this.#options.sessionId, id, child);
    return { id, seq, time };
  }

  finishChild(item: { id: string; seq: number; time: number }, content: ItemContent, now: number) {
    this.rewrite(item, content, now);
    this.#childRuns.delete(item.id);
  }

  hasRunningSubagent(): boolean {
    return [...this.#subagents.values()].some((entry) => entry.open);
  }

  runningTool() {
    for (const entry of this.#keys.values()) {
      if (entry === finished || entry.content.kind !== "tool" || !isOpen(entry.content)) continue;
      const { tool } = entry.content;
      return tool.kind === "command" ? tool.command : tool.kind === "other" ? tool.name : tool.kind;
    }
  }

  hasRunningTool(): boolean {
    return this.runningTool() !== undefined;
  }

  /** Whether a tool, a subagent or a compaction of the agent runs. */
  hasRunningStep(): boolean {
    return this.hasRunningTool() || this.hasRunningSubagent() || !!this.runningCompaction();
  }

  /** What began the compaction that runs. */
  runningCompaction() {
    for (const entry of this.#keys.values())
      if (entry !== finished && entry.content.kind === "compaction" && isOpen(entry.content))
        return entry.content.trigger;
  }

  runningSubagent(id: string): string | undefined {
    for (const [key, entry] of this.#subagents) {
      if (entry.id === id && entry.open) return key;
    }
    return undefined;
  }

  /** The id of the item of a subagent's key. */
  subagentItem(key: string): string | undefined {
    return this.#subagents.get(key)?.id;
  }

  forgetSubagents(now: number): void {
    if (!this.#subagents.size) return;
    this.commit(() => this.stopSubagents(now));
    this.#subagents.clear();
  }

  stopSubagents(now: number): void {
    for (const [key, entry] of this.#subagents) {
      if (!entry.open) continue;
      entry.content = closed(entry.content, Math.max(0, now - entry.time));
      entry.open = false;
      if (this.#keys.has(key)) this.#mark(entry, now, false);
      else if (entry.seq !== undefined)
        this.rewrite({ id: entry.id, seq: entry.seq, time: entry.time }, entry.content, now);
    }
  }

  /** Text added to the end of an item's growing text. Returns why it was dropped, if it was. */
  append(key: string, text: string, now: number): string | undefined {
    const entry = this.#keys.get(key);
    if (entry === undefined) return "text appended for a key it does not know";
    if (entry === finished || !entry.open) {
      return "text appended to an item that is no longer running or streaming";
    }
    const content = entry.content;
    if (content.kind === "agent" || content.kind === "thinking") {
      entry.content = { ...content, text: content.text + text };
      entry.size += jsonTextBytes(text);
    } else if (content.kind === "tool" && "output" in content.tool) {
      const tool = content.tool;
      // `null` takes two bytes more than the empty string it becomes.
      entry.size += jsonTextBytes(text) - (tool.output === null ? 2 : 0);
      const output = (tool.output ?? "") + text;
      entry.content = { ...content, tool: { ...tool, output } };
      if (entry.size > 2 * maxContentBytes) {
        const scrubbed = this.#scrubbed(entry.content) as typeof content;
        const scrubbedTool = scrubbed.tool as typeof tool;
        const whole = scrubbedTool.output ?? "";
        const kept = keepEnd(whole, maxContentBytes);
        entry.content = {
          ...scrubbed,
          tool: {
            ...scrubbedTool,
            output: kept,
            outputTruncated: tool.outputTruncated || kept !== whole,
          },
        };
        entry.size = jsonBytes(entry.content);
      }
    } else {
      return "text appended to an item with no growing text";
    }
    this.#mark(entry, now);
    return undefined;
  }

  /**
   * Runs a change in one transaction and, once it committed, publishes what it wrote to the
   * timeline. When it fails, nothing it wrote is published, and the error is escalated as well as
   * thrown.
   */
  commit(change: () => void): void {
    Timeline.commitAll([this], change);
  }

  /**
   * Runs a change that writes to several timelines in one transaction and, once it committed,
   * publishes what it wrote to each. When it fails, nothing is published, each timeline discards
   * what it wrote, and the error is escalated once as well as thrown. The timelines share one
   * database.
   */
  static commitAll(
    timelines: readonly Timeline[],
    change: () => void,
    durable = false,
    fail?: (error: unknown) => void,
  ): void {
    const [first] = timelines;
    if (first === undefined) return;
    const db = first.#options.store.db;
    const commit = durable ? inDurableTransaction : inTransaction;
    let started = false;
    try {
      commit(db, () => {
        started = true;
        change();
      });
    } catch (error) {
      if (!started && error instanceof MethodError && error.code === errorCode.storageFull)
        throw error;
      for (const timeline of timelines) {
        timeline.#unpublished = [];
        timeline.#jumped = false;
        timeline.#failed = true;
      }
      if (fail) fail(error);
      else first.#options.fail(error);
      throw error;
    }
    for (const timeline of timelines) timeline.#publish();
  }

  /** Commits the waiting versions, but holds back a large item's version within its second. */
  flush(): void {
    this.#clearTimer();
    const now = this.#options.clock.now();
    const versions = this.#plan(now, false);
    if (versions.length > 0) this.commit(() => this.#write(versions));
    this.#schedule(now);
  }

  /**
   * Ends the turn's items: every item still streaming stops streaming, and every tool call or
   * compaction still running becomes `cancelled`. It writes them with every waiting version and,
   * when given, the turn's end, and returns the content of each item it ended. The caller runs it
   * through `commit`, with the change of the session's state.
   */
  settle(now: number, turnEnd: ItemContent | undefined): ItemContent[] {
    this.#clearTimer();
    const ended: ItemContent[] = [];
    for (const entry of this.#keys.values()) {
      if (entry === finished || !entry.open || entry.content.kind === "subagent") continue;
      entry.content = closed(entry.content, ran(entry, now));
      entry.open = false;
      ended.push(entry.content);
      this.#mark(entry, now, false);
    }
    const versions = this.#plan(now, true);
    if (turnEnd !== undefined)
      versions.push(this.#version(this.#entry(undefined, turnEnd, now), now));
    this.#write(versions);
    this.#omission = undefined;
    this.#keys.clear();
    this.#held.clear();
    this.#pending.clear();
    this.#waitingBytes = 0;
    return ended;
  }

  /** Commits every waiting version, large or not, for a server that stops. */
  flushAll(): void {
    this.#clearTimer();
    const now = this.#options.clock.now();
    const versions = this.#plan(now, true);
    if (versions.length > 0) this.commit(() => this.#write(versions));
  }

  /** Stops the batch timer, for a server that stops. */
  dispose(): void {
    this.#clearTimer();
  }

  #entry(key: string | undefined, content: ItemContent, now: number): Entry {
    return {
      id: randomUUID(),
      key,
      seq: undefined,
      time: now,
      held: 0,
      heldSince: undefined,
      content,
      size: jsonBytes(content),
      open: isOpen(content),
      textBefore: 0,
      lastWritten: undefined,
      pending: false,
      waiting: 0,
    };
  }

  #scrubbed(content: ItemContent): ItemContent {
    return this.#options.scrub?.(content) ?? content;
  }

  #withDuration(content: ItemContent, duration: number): ItemContent {
    if (content.kind !== "tool" || content.status === "running" || content.duration !== null) {
      return content;
    }
    return { ...content, duration };
  }

  #mark(entry: Entry, now: number, pressure = true): void {
    if (!entry.pending) {
      entry.pending = true;
      this.#pending.add(entry);
    }
    const waiting = entry.seq === undefined || !entry.open ? entry.size : 0;
    this.#waitingBytes += waiting - entry.waiting;
    entry.waiting = waiting;
    if (!pressure) return;
    const tooLong =
      (entry.content.kind === "agent" || entry.content.kind === "thinking") &&
      entry.size > maxContentBytes;
    if (tooLong || this.#waitingBytes > maxWaitingBytes) {
      this.flush();
      return;
    }
    this.#scheduleAt(now + batchMs);
  }

  #plan(now: number, all: boolean): StoredItem[] {
    const versions: StoredItem[] = [];
    for (const entry of this.#pending) {
      entry.content = this.#scrubbed(entry.content);
      const streaming = isOpen(entry.content);
      const fitted = fitContent(entry.content);
      const ending = !isOpen(fitted.content);
      if (
        !all &&
        !ending &&
        entry.lastWritten !== undefined &&
        isWithin(this.#options.clock, entry.lastWritten, largeItemIntervalMs) &&
        jsonBytes(fitted.content) > largeItemBytes
      ) {
        continue;
      }
      this.#pending.delete(entry);
      entry.pending = false;
      this.#waitingBytes -= entry.waiting;
      entry.waiting = 0;
      entry.content = fitted.content;
      entry.open = isOpen(fitted.content);
      versions.push(this.#version(entry, now));
      let last = entry;
      let rest = fitted.rest;
      while (rest !== undefined) {
        const original = last.content as Extract<ItemContent, { kind: "agent" | "thinking" }>;
        const next = this.#entry(entry.key, { ...original, text: rest, streaming: true }, now);
        next.textBefore = last.textBefore + original.text.length;
        const part = fitContent(next.content);
        next.content = {
          ...(part.content as typeof original),
          streaming: part.rest === undefined && streaming,
        };
        next.open = isOpen(next.content);
        if (next.open && (next.content.kind === "agent" || next.content.kind === "thinking"))
          next.content.text = copyText(next.content.text);
        next.size = jsonBytes(next.content);
        versions.push(this.#version(next, now));
        last = next;
        rest = part.rest;
      }
      if (entry.key !== undefined) {
        this.#keys.set(entry.key, last.open || last.outputPending ? last : finished);
      }
    }
    return versions;
  }

  #version(entry: Entry, now: number): StoredItem {
    entry.content = fitContent(this.#scrubbed(entry.content)).content;
    entry.open = isOpen(entry.content);
    const rev = ++this.#seq;
    entry.seq ??= rev;
    entry.lastWritten = now;
    entry.size = jsonBytes(entry.content);
    const growing =
      entry.open &&
      (entry.content.kind === "agent" ||
        entry.content.kind === "thinking" ||
        entry.content.kind === "tool");
    const shown = growing
      ? (this.#options.withhold?.(entry.content) ?? entry.content)
      : entry.content;
    const item = {
      id: entry.id,
      seq: entry.seq,
      rev,
      time: entry.time,
      ...shown,
      ...(shown.kind === "tool" &&
        shown.status === "running" &&
        entry.held > 0 && { waited: entry.held }),
    };
    return {
      seq: entry.seq,
      id: entry.id,
      rev,
      open: entry.open,
      body: JSON.stringify(item),
    };
  }

  #write(versions: readonly StoredItem[]): void {
    const { store, sessionId } = this.#options;
    for (const version of versions) {
      if (version.seq === version.rev) store.insertItem(sessionId, version);
      else store.updateItem(sessionId, version);
      const child = this.#childRuns.get(version.id);
      this.#unpublished.push(
        child === undefined ? version : { ...version, body: withRunChild(version.body, child) },
      );
    }
    this.#options.save(this.#seq);
  }

  #publish(): void {
    const versions = this.#unpublished;
    const jumped = this.#jumped;
    if (versions.length === 0 && !jumped) return;
    this.#unpublished = [];
    this.#jumped = false;
    const previous = this.#published + (jumped ? 1 : 0);
    this.#published = this.#seq;
    this.#options.publish?.({ previous, seq: this.#seq, versions });
  }

  #schedule(now: number): void {
    let at: number | undefined;
    for (const entry of this.#pending) {
      const due =
        entry.lastWritten === undefined ? now + batchMs : entry.lastWritten + largeItemIntervalMs;
      at = at === undefined ? due : Math.min(at, due);
    }
    if (at !== undefined) this.#scheduleAt(Math.max(at, now));
  }

  #scheduleAt(at: number): void {
    if (this.#timer !== undefined && this.#timerAt <= at) return;
    this.#clearTimer();
    const { clock } = this.#options;
    this.#timerAt = at;
    this.#timer = clock.setTimeout(
      () => {
        this.#timer = undefined;
        try {
          this.flush();
        } catch (error) {
          if (!this.#failed) this.#options.fail(error);
        }
      },
      Math.min(largeItemIntervalMs, Math.max(at - clock.now(), 0)),
    );
  }

  #clearTimer(): void {
    if (this.#timer === undefined) return;
    this.#options.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
