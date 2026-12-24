import { checkAttributes, type AttributeName, type Attributes } from "../attributes.ts";
import { genAi } from "../genai.ts";
import { otherModel } from "../models.ts";
import { eventNames, operations, type EventName, type OperationName } from "../operations.ts";
import type { Range } from "./groups.ts";
import type { RecordedEvent, RecordedSpan, Recording } from "./recording.ts";

const about =
  "What a Whaleshark server did, how long it took and what failed. It has no messages, commands, names, paths or texts of errors. Read it before you pass it on.";
const format = 1;

const leftOut: ReadonlySet<AttributeName> = new Set<AttributeName>([
  "whaleshark.server.id",
  "service.instance.id",
  "whaleshark.request.id",
  "process.pid",
  genAi.operation,
]);
const numbered = {
  [genAi.conversation]: "session",
  "whaleshark.session.parent.id": "session",
  "whaleshark.project.id": "project",
} as const;

class Numbers {
  #given = new Map<string, number>();
  of(id: string): number {
    let number = this.#given.get(id);
    if (number === undefined) this.#given.set(id, (number = this.#given.size + 1));
    return number;
  }
}

/**
 * The file to pass on, one JSON object on each line. Ids become short numbers, and nothing says
 * which computer it is from. The times stay as they were.
 */
export function shareText(recording: Recording, range: Range): string {
  const within = (time: number) => time >= range.from && time < range.to;
  const spans = recording.spans.filter(({ seen, end }) => end === undefined || within(seen));
  const events = recording.events.filter(({ time }) => within(time));
  const works = new Numbers();
  const ids = { session: new Numbers(), project: new Numbers() };
  for (const { id } of spans) works.of(id);
  const known = new Set(spans.map(({ id }) => id));

  const attributes = (given: Attributes) =>
    Object.fromEntries(
      Object.entries(given).flatMap(([name, value]) => {
        if (value === undefined || leftOut.has(name as AttributeName)) return [];
        if (Object.hasOwn(numbered, name)) {
          const kind = numbered[name as keyof typeof numbered];
          return [[name, `${kind}-${ids[kind].of(String(value))}`]];
        }
        if (name === genAi.model && otherModel.test(String(value))) return [[name, "other"]];
        return [[name, value]];
      }),
    );
  const iso = (time: number) => new Date(time).toISOString();

  const lines = [
    { whaleshark: "record", format, about, from: iso(range.from), to: iso(range.to) },
    ...spans.map((span) => ({
      work: works.of(span.id),
      ...(span.parent && known.has(span.parent) && { in: works.of(span.parent) }),
      what: span.operation,
      start: iso(span.start),
      end: span.end === undefined ? null : iso(span.end),
      ...(span.seen !== span.end && span.end !== undefined && { seen: iso(span.seen) }),
      ...(span.slept > 0 && { slept: Math.round(span.slept) / 1000 }),
      version: span.version,
      ...attributes(span.attributes),
    })),
    ...events.map((event) => ({
      event: event.name,
      at: iso(event.time),
      ...(event.span && known.has(event.span) && { of: works.of(event.span) }),
      version: event.version,
      ...attributes(event.attributes),
    })),
  ];
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const workId = (value: unknown) => (isNumber(value) ? String(value) : undefined);
const timeIn = (value: unknown) => {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
};

function readAttributes(line: Readonly<Record<string, unknown>>): Attributes {
  const checked = checkAttributes(line, (name) => name) as Record<string, unknown>;
  for (const name of Object.keys(numbered)) {
    const value = line[name];
    if (typeof value === "string" && /^(?:session|project)-[1-9]\d{0,8}$/.test(value))
      checked[name] = value;
  }
  return checked as Attributes;
}

const versionIn = (line: Readonly<Record<string, unknown>>) =>
  (checkAttributes({ "service.version": line.version }, String) as Attributes)["service.version"];

/** Reads a file that `shareText` made. Undefined when it is none. */
export function readShared(text: string): Recording | undefined {
  const [first, ...rest] = text.split("\n").flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return typeof value === "object" && value !== null ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
  if (first?.whaleshark !== "record" || first.format !== format) return undefined;
  const spans: RecordedSpan[] = [];
  const events: RecordedEvent[] = [];
  let skipped = 0;
  for (const line of rest) {
    const version = versionIn(line);
    const id = workId(line.work);
    const start = timeIn(line.start);
    const at = timeIn(line.at);
    if (id && start !== undefined && Object.hasOwn(operations, String(line.what))) {
      const end = timeIn(line.end);
      spans.push({
        id,
        trace: id,
        parent: workId(line.in),
        operation: line.what as OperationName,
        start,
        end,
        seen: timeIn(line.seen) ?? end ?? start,
        slept: typeof line.slept === "number" ? line.slept * 1000 : 0,
        attributes: readAttributes(line),
        version,
      });
    } else if (at !== undefined && (eventNames as readonly unknown[]).includes(line.event)) {
      events.push({
        name: line.event as EventName,
        time: at,
        span: workId(line.of),
        attributes: readAttributes(line),
        version,
      });
    } else skipped++;
  }
  dropLoops(spans);
  return { spans, events, from: timeIn(first.from), skipped };
}

function dropLoops(spans: readonly RecordedSpan[]) {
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
