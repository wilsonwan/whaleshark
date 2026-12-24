import { closeSync, constants, fstatSync, openSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isSystemError } from "../../exit.ts";
import { checkAttributes, type Attributes } from "../attributes.ts";
import {
  eventsFile,
  openFile,
  pieceNames,
  RecordFiles,
  recordFolderName,
  tracesFile,
  type WrittenFile,
} from "../files.ts";
import { readOpenSpans, spanId, traceId } from "../open-spans.ts";
import { eventNames, operations, type EventName, type OperationName } from "../operations.ts";

export interface RecordedSpan {
  id: string;
  trace: string;
  parent?: string | undefined;
  operation: OperationName;
  /** Milliseconds since 1970, as every time here. */
  start: number;
  /** Undefined while it has not ended. */
  end: number | undefined;
  /**
   * When the record could first tell of it: at its end, or at the next start of the server when
   * the server ended without ending it.
   */
  seen: number;
  /** How long the computer slept meanwhile, in milliseconds. */
  slept: number;
  attributes: Attributes;
  version: string | undefined;
}

export interface RecordedEvent {
  name: EventName;
  time: number;
  span: string | undefined;
  attributes: Attributes;
  version: string | undefined;
}

export interface Recording {
  spans: RecordedSpan[];
  events: RecordedEvent[];
  /** The oldest time it tells of. */
  from: number | undefined;
  /** Entries that this version does not know or cannot read. */
  skipped: number;
}

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

function plain(value: unknown): unknown {
  const { stringValue, boolValue, intValue, doubleValue, arrayValue } = fields(value);
  if (intValue !== undefined) return Number(intValue);
  if (arrayValue !== undefined) return list(fields(arrayValue).values).map(plain);
  return stringValue ?? boolValue ?? doubleValue;
}

const sameModel = (name: string) => name;

const attributesOf = (value: unknown): Attributes =>
  checkAttributes(
    Object.fromEntries(
      list(fields(value).attributes).map((entry) => {
        const { key, value } = fields(entry);
        return [String(key), plain(value)];
      }),
    ),
    sameModel,
  ) as Attributes;

const milliseconds = (nanoseconds: unknown) =>
  typeof nanoseconds === "string" && /^\d{7,20}$/.test(nanoseconds)
    ? Number(nanoseconds.slice(0, -6))
    : undefined;

const matching = (pattern: RegExp, value: unknown) =>
  typeof value === "string" && pattern.test(value) ? value : undefined;

const knownOperations: ReadonlySet<string> = new Set(Object.keys(operations));
const knownEvents: ReadonlySet<string> = new Set(eventNames);

const maxTries = 5;

/** Every piece of a file, the oldest first, from one moment, also while the server puts one aside. */
function readPieces(folder: string, file: WrittenFile): string[] {
  const names = pieceNames(file).reverse();
  for (let tries = 1; ; tries++) {
    const opened: { path: string; fd: number }[] = [];
    try {
      for (const name of names) {
        const path = join(folder, name);
        try {
          const fd = openSync(
            path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          opened.push({ path, fd });
        } catch (error) {
          if (!isSystemError(error) || error.code !== "ENOENT") throw error;
        }
      }
      const texts = opened.map(({ fd }) =>
        fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : "",
      );
      const unmoved = opened.every(
        ({ path, fd }) => statSync(path, { throwIfNoEntry: false })?.ino === fstatSync(fd).ino,
      );
      if (unmoved || tries === maxTries) return texts;
    } finally {
      for (const { fd } of opened) closeSync(fd);
    }
  }
}

function* linesOf(text: string): Generator<unknown> {
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      yield JSON.parse(line);
    } catch {
      yield undefined;
    }
  }
}

interface FoundSpan extends RecordedSpan {
  instance: string | undefined;
}

/** Reads the record of a data folder, whether its server runs or not. Undefined when there is none. */
export function readRecording(dataDir: string, uid: number): Recording | undefined {
  const files = new RecordFiles(dataDir, uid);
  if (!files.exists()) return undefined;
  const folder = join(dataDir, recordFolderName);
  let skipped = 0;
  const spans = new Map<string, FoundSpan>();
  const events: RecordedEvent[] = [];

  for (const text of readPieces(folder, tracesFile))
    for (const line of linesOf(text)) {
      if (line === undefined) skipped++;
      for (const group of list(fields(line).resourceSpans)) {
        const resource = attributesOf(fields(group).resource);
        for (const scope of list(fields(group).scopeSpans))
          for (const entry of list(fields(scope).spans)) {
            const given = fields(entry);
            const id = matching(spanId, given.spanId);
            const trace = matching(traceId, given.traceId);
            const start = milliseconds(given.startTimeUnixNano);
            const end = milliseconds(given.endTimeUnixNano);
            const operation = String(given.name).split(" ")[0]!;
            if (!id || !trace || !start || !end || !knownOperations.has(operation)) {
              skipped++;
              continue;
            }
            if (spans.has(id)) continue;
            spans.set(id, {
              id,
              trace,
              parent: matching(spanId, given.parentSpanId),
              operation: operation as OperationName,
              start,
              end,
              seen: end,
              slept: 0,
              attributes: attributesOf(given),
              version: resource["service.version"],
              instance: resource["service.instance.id"],
            });
          }
      }
    }

  const seenEvents = new Set<string>();
  for (const text of readPieces(folder, eventsFile))
    for (const line of linesOf(text)) {
      if (line === undefined) skipped++;
      for (const group of list(fields(line).resourceLogs)) {
        const resource = attributesOf(fields(group).resource);
        for (const scope of list(fields(group).scopeLogs))
          for (const entry of list(fields(scope).logRecords)) {
            const given = fields(entry);
            const time = milliseconds(given.timeUnixNano);
            if (!time || typeof given.eventName !== "string" || !knownEvents.has(given.eventName)) {
              skipped++;
              continue;
            }
            const key = JSON.stringify(entry);
            if (seenEvents.has(key)) continue;
            seenEvents.add(key);
            events.push({
              name: given.eventName as EventName,
              time,
              span: matching(spanId, given.spanId),
              attributes: attributesOf(given),
              version: resource["service.version"],
            });
          }
      }
    }

  const open = readOpenSpans(files.read(openFile));
  const { "service.version": version, "service.instance.id": instance } = (open?.resource ??
    {}) as Attributes;
  for (const span of open?.spans ?? [])
    if (!spans.has(span.span))
      spans.set(span.span, {
        id: span.span,
        trace: span.trace,
        parent: span.parent,
        operation: span.operation,
        start: span.start,
        end: undefined,
        seen: span.start,
        slept: 0,
        attributes: span.attributes as Attributes,
        version,
        instance,
      });

  const found = [...spans.values()].sort((a, b) => a.start - b.start);
  events.sort((a, b) => a.time - b.time);
  dropLoops(found);
  tellWhenCutOffWasSeen(found, events);
  tellSleep(found, events);
  const oldest = [found[0]?.start, events[0]?.time].filter((time) => time !== undefined);
  return {
    spans: found.map(({ instance: _, ...span }) => span),
    events,
    from: oldest.length ? Math.min(...oldest) : undefined,
    skipped,
  };
}

/** Another program can name any parent, also one that is a part of the work itself. */
export function dropLoops(spans: readonly RecordedSpan[]) {
  const byId = new Map(spans.map((span) => [span.id, span]));
  for (const span of spans) {
    const passed = new Set([span.id]);
    for (let up = span.parent; up !== undefined; up = byId.get(up)?.parent) {
      if (passed.has(up)) {
        span.parent = undefined;
        break;
      }
      passed.add(up);
    }
  }
}

function tellWhenCutOffWasSeen(spans: readonly FoundSpan[], events: readonly RecordedEvent[]) {
  const starts = events.filter(({ name }) => name === "server_run.started");
  const nextStart = new Map<string | undefined, number>();
  for (const { id, operation, attributes, instance, end } of spans)
    if (operation === "server_run" && attributes["error.type"] === "cut_off" && end !== undefined) {
      const next = starts.find(({ time, span }) => time >= end && span !== id);
      if (next !== undefined) nextStart.set(instance, next.time);
    }
  for (const span of spans)
    if (span.attributes["error.type"] === "cut_off")
      span.seen = nextStart.get(span.instance) ?? span.seen;
}

export interface Gap {
  from: number;
  to: number;
}

/** The times in which the computer slept. */
export const sleepOf = (events: readonly RecordedEvent[]): Gap[] =>
  events.flatMap(({ name, time, attributes }) =>
    name === "clock_gap"
      ? [{ from: time - (attributes["whaleshark.gap"] ?? 0) * 1000, to: time }]
      : [],
  );

function tellSleep(spans: readonly RecordedSpan[], events: readonly RecordedEvent[]) {
  const gaps = sleepOf(events);
  if (gaps.length === 0) return;
  for (const span of spans) {
    const end = span.end ?? Number.POSITIVE_INFINITY;
    for (const { from, to } of gaps)
      span.slept += Math.max(0, Math.min(end, to) - Math.max(span.start, from));
  }
}

/** How long it took while the computer was awake, in milliseconds. Undefined while it has not ended. */
export function lengthOf({ start, end, slept }: RecordedSpan): number | undefined {
  return end === undefined ? undefined : Math.max(0, end - start - slept);
}
