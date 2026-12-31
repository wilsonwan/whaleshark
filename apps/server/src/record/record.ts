import type { DataDir } from "../data-dir.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Trace } from "@whaleshark/protocol";
import { z } from "zod";
import { osReason } from "../exit.ts";
import { checkAttributes, type AttributeName, type Attributes } from "./attributes.ts";
import { endingOf } from "./errors.ts";
import {
  eventsFile,
  modelsFile,
  openFile,
  RecordFiles,
  tracesFile,
  type WrittenFile,
} from "./files.ts";
import { ModelNumbers } from "./models.ts";
import { readOpenSpans, type OpenSpans } from "./open-spans.ts";
import { operations, type EventName, type Operation, type OperationName } from "./operations.ts";
import { eventsLine, tracesLine, type Checked, type EventEntry, type SpanEntry } from "./otlp.ts";
import { QuickWork } from "./quick.ts";

/** How long entries are gathered before they are written. */
export const gatherMs = 1000;
export const summaryMs = 5 * 60_000;
const retryMs = 60_000;
/** The most entries held in memory. More are left out, and counted. */
export const maxHeldEntries = 10_000;
const entriesPerLine = 200;

/** Something with a length, from its start until `end` is called. */
export interface Span {
  set(attributes: Attributes): void;
  /** Counts once. An `error.type` makes it a failure. */
  end(attributes?: Attributes): void;
  /** What names it to another computer. Undefined while the record is off. */
  readonly link: Trace | undefined;
}

/** What work is a part of: a span of this record, or work that another program measures. */
export type Parent = Span | Trace;

interface StartOptions {
  /** Without it, the parent is the one whose `run` this happens in, while that one is open. */
  parent?: Parent | undefined;
  /** Written also when it was quick. */
  keep?: boolean;
  /** Part of nothing else. */
  root?: boolean;
  /** Milliseconds since 1970, when it began before now. */
  start?: number;
}

/** Gets each line of the record once it is in its file. Neither method may throw. */
export interface Onward {
  take(file: WrittenFile, line: string): void;
  /** The record was switched off and deleted. */
  forget(): void;
}

export interface RecordOptions {
  now?: () => number;
  /** Milliseconds that never jump. */
  steady?: () => number;
  maxPieceBytes?: number;
}

type Held =
  | {
      kind: "span";
      entry: Omit<SpanEntry, "attributes">;
      attributes: Attributes;
      resource?: Checked;
    }
  | { kind: "event"; entry: Omit<EventEntry, "attributes">; attributes: Attributes };

const savedModels = z.object({
  salt: z.string().regex(/^[0-9a-f]{32}$/),
  models: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(1000),
});

const noSpan: Span = { set() {}, end() {}, link: undefined };

const isTrace = (parent: Parent | undefined): parent is Trace =>
  parent !== undefined && "trace" in parent && !(parent instanceof LiveSpan);

const hex = (bytes: number) => randomBytes(bytes).toString("hex");

class LiveSpan implements Span {
  readonly trace: string;
  readonly id = hex(8);
  readonly start: number;
  readonly steadyStart: number;
  readonly parent: LiveSpan | undefined;
  readonly #remote: Trace | undefined;
  attributes: Attributes;
  ended = false;
  /** Something that is written belongs to it, so it is written as well. */
  needed = false;
  written = false;
  readonly operation: OperationName;
  readonly period: AbortSignal;
  readonly #finished: (span: LiveSpan) => void;

  constructor(
    operation: OperationName,
    attributes: Attributes,
    parent: LiveSpan | Trace | undefined,
    start: number,
    steadyStart: number,
    period: AbortSignal,
    finished: (span: LiveSpan) => void,
  ) {
    this.operation = operation;
    this.attributes = attributes;
    if (parent instanceof LiveSpan) this.parent = parent;
    else this.#remote = parent;
    this.trace = parent?.trace ?? hex(16);
    this.start = start;
    this.steadyStart = steadyStart;
    this.period = period;
    this.#finished = finished;
  }

  get link(): Trace | undefined {
    if (this.period.aborted) return undefined;
    return { trace: this.trace, span: this.id };
  }

  get definition(): Operation {
    return operations[this.operation];
  }

  /** The nearest span above it that is or will be written. */
  get writtenParent(): LiveSpan | undefined {
    let { parent } = this;
    while (parent?.ended && !parent.written) parent = parent.parent;
    return parent;
  }

  get writtenParentId(): string | undefined {
    return this.writtenParent?.id ?? this.#outside?.span;
  }

  /** The work of another program that it is a part of, itself or through its parents. */
  get #outside(): Trace | undefined {
    return this.parent ? this.parent.#outside : this.#remote;
  }

  set(attributes: Attributes): void {
    if (!this.ended && !this.period.aborted)
      this.attributes = { ...this.attributes, ...attributes };
  }

  end(attributes: Attributes = {}): void {
    if (this.ended || this.period.aborted) return;
    this.set(attributes);
    this.ended = true;
    this.#finished(this);
  }
}

/**
 * The record of what happened and how long it took. It is off until `gather`. From then on it holds
 * what comes, and `keep` decides whether that is written. Nothing here throws, and nothing waits
 * for a write.
 */
export class Record {
  #state: "off" | "gathering" | "on" = "off";
  #now: () => number;
  #steady: () => number;
  #maxPieceBytes: number | undefined;
  #period = new AbortController();
  #deletedAt = Number.NEGATIVE_INFINITY;
  #active = new AsyncLocalStorage<LiveSpan | Trace>();
  #held: Held[] = [];
  #lost = 0;
  #quick = new QuickWork();
  #summaryAt = 0;
  #tracked = new Set<LiveSpan>();
  #trackedChanged = false;
  #resource: Attributes = {};
  #files: RecordFiles | undefined;
  #models = new ModelNumbers();
  #log: (line: string) => void = () => {};
  #timer: NodeJS.Timeout | undefined;
  #urgent = false;
  #writing: Promise<void> = Promise.resolve();
  #onward: Onward | undefined;
  #failedAt: number | undefined;

  constructor(options: RecordOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#steady = options.steady ?? (() => performance.now());
    this.#maxPieceBytes = options.maxPieceBytes;
  }

  get period(): AbortSignal {
    return this.#period.signal;
  }

  get isOn(): boolean {
    return this.#state === "on";
  }

  /** Holds what comes until `keep` says what to do with it. */
  gather(resource: Attributes): void {
    if (this.#state !== "off") return;
    this.#state = "gathering";
    this.#resource = { ...resource, "service.instance.id": randomUUID() };
    this.#summaryAt = this.#steady();
  }

  useFolder(
    options: { dataDir: string; log: (line: string) => void } & (
      | { identity: DataDir["identity"] }
      | { uid: number }
    ),
  ): void {
    const owner = "identity" in options ? options.identity : options.uid;
    this.#files = new RecordFiles(options.dataDir, owner, this.#maxPieceBytes);
    this.#log = options.log;
  }

  describe(resource: Attributes): void {
    this.#resource = { ...this.#resource, ...resource };
  }

  /** Writes from now on, or stops and removes what was written. */
  keep(on: boolean): void {
    const files = this.#files;
    if (!files) return;
    if (!on) {
      this.#state = "off";
      this.#forget();
      this.#writing = this.#writing
        .then(() => {
          this.#onward?.forget();
          return files.remove();
        })
        .catch(this.#failed);
      return;
    }
    if (this.#state === "on") return;
    if (this.#state === "off") {
      this.gather(this.#resource);
      this.#models = new ModelNumbers();
      this.#trackedChanged = true;
    } else this.#open(files);
    this.#state = "on";
    this.#schedule(true);
  }

  /** Hands on what is recorded from now on, and nothing from before. */
  async sendTo(onward: Onward | undefined): Promise<void> {
    if (this.#state === "on") this.#write();
    this.#writing = this.#writing.then(() => {
      this.#onward = onward;
    });
    await this.#writing;
  }

  start(operation: OperationName, attributes: Attributes = {}, options: StartOptions = {}): Span {
    if (this.#state === "off") return noSpan;
    if (options.parent instanceof LiveSpan && options.parent.period.aborted) return noSpan;
    const active = options.root ? undefined : (options.parent ?? this.#active.getStore());
    const parent =
      active instanceof LiveSpan && !active.period.aborted && !active.ended ? active : undefined;
    const remote = isTrace(active) ? active : undefined;
    const now = this.#now();
    const start = options.start ?? now;
    const span = new LiveSpan(
      operation,
      attributes,
      parent ?? remote,
      start,
      this.#steady() - (now - start),
      this.period,
      this.#finish,
    );
    if (options.keep) span.needed = true;
    const { tracked, announced } = span.definition;
    if (tracked) {
      this.#tracked.add(span);
      this.#trackedChanged = true;
    }
    if (announced) {
      if (parent) parent.needed = true;
      this.#add({
        kind: "event",
        entry: {
          name: `${operation}.started`,
          time: start,
          trace: span.trace,
          span: span.id,
          warns: false,
        },
        attributes,
      });
      this.#schedule(true);
    } else if (tracked) this.#schedule();
    return span;
  }

  /** Runs work whose spans and events belong to a span, or to work that another program measures. */
  run<T>(parent: Parent | undefined, work: () => T): T {
    return parent instanceof LiveSpan || isTrace(parent) ? this.#active.run(parent, work) : work();
  }

  /** The work of another program that what runs now is a part of. */
  get remote(): Trace | undefined {
    const active = this.#active.getStore();
    return isTrace(active) ? active : undefined;
  }

  /** What names the work that runs now to another computer. */
  get link(): Trace | undefined {
    const active = this.#active.getStore();
    return this.#state !== "off" && active instanceof LiveSpan ? active.link : undefined;
  }

  /** Takes work that another program measured, with its times by this computer's clock. */
  add(
    operation: OperationName,
    attributes: Attributes,
    work: Trace & { parent?: string | undefined; start: number; end: number },
  ): void {
    if (this.#state === "off") return;
    const { trace, span, parent, start, end } = work;
    if (start < this.#deletedAt) return;
    this.#add({
      kind: "span",
      entry: {
        trace,
        span,
        ...(parent && { parent }),
        name: operation,
        kind: operations[operation].kind,
        start,
        end,
        failed: attributes["error.type"] !== undefined,
      },
      attributes,
    });
    this.#schedule();
  }

  /** Measures work from now until it returned, or until its promise settled. */
  time<T>(operation: OperationName, attributes: Attributes, work: (span: Span) => T): T {
    if (this.#state === "off") return work(noSpan);
    const span = this.start(operation, attributes);
    let result: T;
    try {
      result = this.run(span, () => work(span));
    } catch (error) {
      span.end(endingOf(error));
      throw error;
    }
    if (!(result instanceof Promise)) {
      span.end();
      return result;
    }
    result.then(
      () => span.end(),
      (error: unknown) => span.end(endingOf(error)),
    );
    return result;
  }

  /** What the work that runs now, or what it is part of, says of an attribute. */
  inherited<N extends AttributeName>(name: N): Attributes[N] {
    const active = this.#active.getStore();
    let span = active instanceof LiveSpan && !active.period.aborted ? active : undefined;
    while (span && span.attributes[name] === undefined) span = span.parent;
    return span?.attributes[name];
  }

  event(name: EventName, attributes: Attributes = {}, of?: Span): void {
    if (this.#state === "off") return;
    const span = of ?? this.#active.getStore();
    this.#add({
      kind: "event",
      entry: {
        name,
        time: this.#now(),
        warns: attributes["error.type"] !== undefined,
        ...(span instanceof LiveSpan ? span.link : isTrace(span) ? span : undefined),
      },
      attributes,
    });
    this.#schedule();
  }

  /** Counts short work without the cost of a span. */
  count(operation: OperationName, attributes: Attributes, ms: number): void {
    if (this.#state !== "off") this.#quick.add(operation, attributes, ms);
  }

  /** The time a span would take as its start. */
  steady(): number {
    return this.#steady();
  }

  /** Writes a summary of the quick work when it is time for one. */
  summarise(): void {
    if (this.#state !== "on" || this.#steady() - this.#summaryAt < summaryMs) return;
    this.#addSummaries();
    this.#schedule();
  }

  /** Ends what is still open and writes the rest. `run` says how the server ended. It resolves once that is on the disk. */
  async close(run: Attributes = {}): Promise<void> {
    if (this.#state === "off") return this.#writing;
    this.#endRest({ "whaleshark.outcome": "cut_off" }, run);
    this.#addSummaries();
    clearTimeout(this.#timer);
    const files = this.#files;
    if (this.#state === "on" && files) {
      this.#write();
      this.#writing = this.#writing.then(() => files.close()).catch(this.#failed);
    }
    this.#state = "off";
    await this.#writing;
  }

  /**
   * Writes the rest while the process ends with a failure. When no one has said yet whether to keep
   * the record, a folder of an earlier start says so.
   */
  closeNow(run: Attributes): void {
    const files = this.#files;
    if (this.#state === "off" || !files) return;
    try {
      if (this.#state === "gathering") {
        if (!files.exists()) return;
        this.#open(files);
      }
      this.#endRest({ "whaleshark.outcome": "cut_off", "error.type": "cut_off" }, run);
      this.#addSummaries();
      const batch = this.#takeBatch();
      for (const [file, line] of batch.lines) files.appendNow(file, line);
      files.replaceNow(openFile, batch.open ?? { resource: {}, spans: [] });
    } catch (error) {
      this.#failed(error);
    } finally {
      this.#state = "off";
    }
  }

  /** Resolves when everything held so far was written. */
  async flushed(): Promise<void> {
    if (this.#state === "on") this.#write();
    await this.#writing;
  }

  #finish = (span: LiveSpan): void => {
    if (this.#state === "off") return;
    const { attributes, definition, operation } = span;
    if (this.#tracked.delete(span)) this.#trackedChanged = true;
    const ms = this.#steady() - span.steadyStart;
    const failed = attributes["error.type"] !== undefined;
    if (!failed && !span.needed && ms < definition.slowMs) {
      this.#quick.add(operation, attributes, ms);
      return;
    }
    span.written = true;
    const parent = span.writtenParent;
    if (parent) parent.needed = true;
    this.#add({
      kind: "span",
      entry: {
        trace: span.trace,
        span: span.id,
        ...(span.writtenParentId && { parent: span.writtenParentId }),
        name: operation,
        kind: definition.kind,
        start: span.start,
        end: Math.max(span.start, this.#now()),
        failed,
      },
      attributes,
    });
    this.#schedule();
  };

  #open(files: RecordFiles): void {
    const saved = savedModels.safeParse(files.read(modelsFile));
    this.#models = new ModelNumbers(saved.success ? saved.data : undefined);
    const last = files.lastWritten();
    const left = readOpenSpans(files.read(openFile));
    if (left && last !== undefined) this.#cutOff(left, last);
    this.#trackedChanged = true;
  }

  #cutOff({ resource, spans }: OpenSpans, last: number): void {
    for (const { operation, trace, span, parent, start, attributes } of spans) {
      const definition: Operation = operations[operation];
      this.#held.push({
        kind: "span",
        entry: {
          trace,
          span,
          ...(parent && { parent }),
          name: operation,
          kind: definition.kind,
          start,
          end: Math.max(start, last),
          failed: true,
        },
        attributes: {
          ...(attributes as Attributes),
          "whaleshark.outcome": "cut_off",
          "error.type": "cut_off",
        },
        resource,
      });
    }
  }

  #endRest(others: Attributes, run: Attributes): void {
    for (const span of [...this.#tracked].reverse())
      span.end(span.operation === "server_run" ? run : others);
  }

  #addSummaries(): void {
    this.#summaryAt = this.#steady();
    for (const attributes of this.#quick.take())
      this.#add({
        kind: "event",
        entry: { name: "quick_work" satisfies EventName, time: this.#now(), warns: false },
        attributes,
      });
  }

  #add(entry: Held): void {
    if (this.#held.length < maxHeldEntries) this.#held.push(entry);
    else this.#lost++;
  }

  #schedule(urgent = false): void {
    if (this.#state !== "on") return;
    if (urgent) {
      if (this.#urgent) return;
      this.#urgent = true;
      setImmediate(() => {
        this.#urgent = false;
        if (this.#state === "on") this.#write();
      });
      return;
    }
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#state === "on") this.#write();
    }, gatherMs);
    this.#timer.unref();
  }

  #write(): void {
    const files = this.#files;
    if (!files) return;
    const period = this.period;
    this.#writing = this.#writing.then(async () => {
      if (period.aborted) return;
      if (this.#failedAt !== undefined && this.#steady() - this.#failedAt < retryMs) {
        this.#schedule();
        return;
      }
      const batch = this.#takeBatch();
      try {
        for (const [file, line] of batch.lines) {
          await files.append(file, line);
          this.#onward?.take(file, line);
        }
        if (batch.open) await files.replace(openFile, batch.open);
        if (batch.models) await files.replace(modelsFile, batch.models);
        this.#failedAt = undefined;
      } catch (error) {
        this.#lost += batch.entries;
        this.#trackedChanged = true;
        this.#failed(error);
      }
    });
  }

  #takeBatch() {
    const lost = this.#lost;
    const entries = this.#held.length + lost;
    if (lost > 0) {
      this.#lost = 0;
      this.#held.push({
        kind: "event",
        entry: { name: "entries_lost" satisfies EventName, time: this.#now(), warns: true },
        attributes: { "whaleshark.lost": lost },
      });
    }
    const held = this.#held;
    this.#held = [];
    const own = this.#check(this.#resource);
    const spans = new Map<Checked, SpanEntry[]>();
    const events: EventEntry[] = [];
    for (const item of held) {
      const attributes = this.#check(item.attributes);
      if (item.kind === "event") {
        events.push({ ...item.entry, attributes });
        continue;
      }
      const resource = item.resource ?? own;
      const list = spans.get(resource) ?? [];
      list.push({
        ...item.entry,
        name: spanName(item.entry.name as OperationName, attributes),
        attributes,
      });
      spans.set(resource, list);
    }
    const lines: [WrittenFile, string][] = [
      ...[...spans].flatMap(([resource, list]) =>
        inPieces(list).map(
          (some) => [tracesFile, tracesLine(resource, some)] as [typeof tracesFile, string],
        ),
      ),
      ...inPieces(events).map(
        (some) => [eventsFile, eventsLine(own, some)] as [typeof eventsFile, string],
      ),
    ];
    const open = this.#trackedChanged ? this.#openSpans(own) : undefined;
    this.#trackedChanged = false;
    return { lines, open, models: this.#models.takeChanged(), entries };
  }

  #openSpans(resource: Checked): OpenSpans {
    return {
      resource,
      spans: [...this.#tracked].map((span) => ({
        operation: span.operation,
        trace: span.trace,
        span: span.id,
        parent: span.writtenParentId,
        start: span.start,
        attributes: this.#check(span.attributes),
      })),
    };
  }

  #check(attributes: Attributes): Checked {
    return checkAttributes(attributes, (name) => this.#models.name(name));
  }

  #failed = (error: unknown): void => {
    const first = this.#failedAt === undefined;
    this.#failedAt = this.#steady();
    if (first) this.#log(`Cannot write the record of what happened: ${osReason(error)}`);
  };

  #forget(): void {
    this.#deletedAt = this.#now();
    this.#period.abort();
    this.#period = new AbortController();
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#held = [];
    this.#lost = 0;
    this.#tracked.clear();
    this.#quick.take();
    this.#failedAt = undefined;
  }
}

function spanName(operation: OperationName, attributes: Checked): string {
  const { named }: Operation = operations[operation];
  const value = named && attributes[named];
  return typeof value === "string" ? `${operation} ${value}` : operation;
}

function inPieces<T>(entries: readonly T[]): T[][] {
  const some: T[][] = [];
  for (let start = 0; start < entries.length; start += entriesPerLine)
    some.push(entries.slice(start, start + entriesPerLine));
  return some;
}
