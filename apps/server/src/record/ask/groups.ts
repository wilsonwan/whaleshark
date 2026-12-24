import type { Attributes } from "../attributes.ts";
import { genAi } from "../genai.ts";
import { operations, type Operation, type OperationName } from "../operations.ts";
import { Lengths } from "./lengths.ts";
import { lengthOf, type RecordedEvent, type RecordedSpan, type Recording } from "./recording.ts";

export interface Range {
  /** Milliseconds since 1970. */
  from: number;
  /** The first moment that is not part of it. */
  to: number;
}

const inside = ({ from, to }: Range, time: number) => time >= from && time < to;

/** What was compared or counted: an operation of the record, or a part of one. */
export interface Subject {
  operation: OperationName | "first_output" | "hub" | "connection" | "record";
  name: string | null;
}

export const keyOf = ({ operation, name }: Subject) => `${operation} ${name ?? ""}`;

export function subjectOf({ operation, attributes }: RecordedSpan): Subject {
  const { named }: Operation = operations[operation];
  const name = named && attributes[named];
  return { operation, name: typeof name === "string" ? name : null };
}

const lengthIsTheWorks: ReadonlySet<OperationName> = new Set([
  "server_run",
  "invoke_agent",
  "execute_tool",
  "wait_for_person",
  "agent_process",
]);

const reachesTheServer: ReadonlySet<Subject["operation"]> = new Set(["app_connect", "app_step"]);

/** Whether an app tried to reach the server. It fails whenever the device is away or offline. */
export const isConnecting = ({ operation }: Pick<Subject, "operation">) =>
  reachesTheServer.has(operation);

export const isTimed = (span: RecordedSpan) =>
  !lengthIsTheWorks.has(span.operation) &&
  !(isConnecting(span) && span.attributes["error.type"] !== undefined);

export interface Timing {
  subject: Subject;
  lengths: Lengths;
  slowest: { span: RecordedSpan; ms: number } | undefined;
}

/** How long each thing took that Whaleshark can be slow at. */
export function timings({ spans, events }: Recording, range: Range): Map<string, Timing> {
  const found = new Map<string, Timing>();
  const of = (subject: Subject) => {
    const key = keyOf(subject);
    let timing = found.get(key);
    if (!timing) found.set(key, (timing = { subject, lengths: new Lengths(), slowest: undefined }));
    return timing;
  };
  const add = (subject: Subject, span: RecordedSpan, ms: number) => {
    const timing = of(subject);
    timing.lengths.add(ms);
    if (!timing.slowest || ms > timing.slowest.ms) timing.slowest = { span, ms };
  };
  for (const span of spans) {
    const ms = lengthOf(span);
    if (ms === undefined || !inside(range, span.seen)) continue;
    const { attributes } = span;
    if (attributes["error.type"] === "cut_off") continue;
    if (isTimed(span)) add(subjectOf(span), span, ms);
    const first = attributes["whaleshark.turn.first_output"];
    if (first !== undefined && span.slept === 0)
      add({ operation: "first_output", name: attributes[genAi.agent] ?? null }, span, first * 1000);
  }
  for (const { name, time, attributes } of events) {
    if (name !== "quick_work" || !inside(range, time)) continue;
    const operation = attributes["whaleshark.quick.operation"] as OperationName | undefined;
    const counts = attributes["whaleshark.quick.lengths"];
    if (operation === undefined || counts === undefined) continue;
    const { counted }: Operation = operations[operation];
    const value = counted && attributes[counted];
    of({ operation, name: typeof value === "string" ? value : null }).lengths.addCounts(counts);
  }
  return found;
}

export interface Failure {
  subject: Subject;
  error: string;
  version: string | null;
  count: number;
  /** When it first failed so. */
  first: number;
  /** The last one. `id` is a span of the record, when it has one. */
  example: { id: string | null; session: string | null; time: number };
}

function subjectOfEvent({ name, attributes }: RecordedEvent): Subject | undefined {
  if (name === "entries_lost") return { operation: "record", name: "entries_lost" };
  if (attributes["error.type"] === undefined) return undefined;
  if (name === "hub.changed")
    return { operation: "hub", name: attributes["whaleshark.hub.line"] ?? null };
  if (name === "client.disconnected")
    return { operation: "connection", name: attributes["whaleshark.app"] ?? null };
  return undefined;
}

const toldWhenCutOff: ReadonlySet<OperationName> = new Set(["server_run", "invoke_agent"]);

/**
 * What failed, by operation, error and version, the most frequent first. Work that failed because
 * a part of it failed the same way counts once, as that part.
 */
export function failures({ spans, events }: Recording, range: Range): Failure[] {
  const found = new Map<string, Failure>();
  const add = (
    subject: Subject,
    {
      error,
      version,
      ...example
    }: Failure["example"] & {
      error: string;
      version: string | undefined;
    },
  ) => {
    const key = JSON.stringify([keyOf(subject), error, version]);
    const failure = found.get(key);
    if (failure) {
      failure.count++;
      failure.first = Math.min(failure.first, example.time);
      if (example.time >= failure.example.time) failure.example = example;
    } else
      found.set(key, {
        subject,
        error,
        version: version ?? null,
        count: 1,
        first: example.time,
        example,
      });
  };
  const parts = new Set(
    spans.flatMap(({ parent, attributes }) => {
      const error = attributes["error.type"];
      return parent && error && error !== "cut_off" ? [`${parent} ${error}`] : [];
    }),
  );
  for (const span of spans) {
    const error = span.attributes["error.type"];
    if (error === undefined || span.end === undefined || !inside(range, span.seen)) continue;
    if (
      error === "cut_off" ? !toldWhenCutOff.has(span.operation) : parts.has(`${span.id} ${error}`)
    )
      continue;
    add(subjectOf(span), {
      error,
      version: span.version,
      id: span.id,
      session: span.attributes[genAi.conversation] ?? null,
      time: span.end,
    });
  }
  for (const event of events) {
    const subject = subjectOfEvent(event);
    if (!subject || !inside(range, event.time)) continue;
    add(subject, {
      error: errorOf(event.attributes, event.name),
      version: event.version,
      id: null,
      session: null,
      time: event.time,
    });
  }
  return [...found.values()].sort((a, b) => b.count - a.count || b.example.time - a.example.time);
}

const errorOf = (attributes: Attributes, name: string) =>
  attributes["whaleshark.hub.state"] ?? attributes["error.type"] ?? name;

/** How often each thing was done, failed or not. */
export function counts(recording: Recording, range: Range): Map<string, number> {
  const found = new Map<string, number>();
  for (const [key, { lengths }] of timings(recording, range)) found.set(key, lengths.count);
  for (const span of recording.spans) {
    if (isTimed(span) || span.end === undefined || !inside(range, span.seen)) continue;
    const key = keyOf(subjectOf(span));
    found.set(key, (found.get(key) ?? 0) + 1);
  }
  return found;
}
