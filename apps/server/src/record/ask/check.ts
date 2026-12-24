import type { OperationName } from "../operations.ts";
import {
  counts,
  failures,
  isConnecting,
  keyOf,
  timings,
  type Failure,
  type Range,
  type Subject,
} from "./groups.ts";
import type { Recording } from "./recording.ts";

const clearlySlower = 2.2;
const leastSlowerMs = 100;
const fewest = { now: 5, before: 10 } as const;
const enoughForTheSlowEnd = 40;
const oftenMore = 3;
const fewestMore = 5;

export const isClearlySlower = (now: number, before: number) =>
  now >= before * clearlySlower && now - before >= leastSlowerMs;

const ownWorkOfAgents: ReadonlySet<Subject["operation"]> = new Set(["execute_tool"]);
const alwaysTold: ReadonlySet<Subject["operation"]> = new Set<OperationName>([
  "server_run",
  "server_start",
]);
const forThePerson: ReadonlySet<string> = new Set([
  "usage_limit",
  "signed_out",
  "untrusted_project",
]);

export interface CheckedFailure extends Failure {
  /** How often it failed so in the days before. */
  before: number;
  /** Why it is worth a look. Null when it is not. */
  why: "new" | "more" | "server" | null;
}

export interface Slower {
  subject: Subject;
  /** Which part of the times grew: the usual one, or the slow end. */
  part: "usual" | "slow_end";
  now: { count: number; ms: number };
  before: { count: number; ms: number };
  example: { id: string; time: number } | null;
}

export interface Check {
  /** Whether anything new failed or became clearly slower. */
  found: boolean;
  failures: CheckedFailure[];
  slower: Slower[];
}

const sameFailure = ({ subject, error }: Failure) => `${keyOf(subject)} ${error}`;

/** Compares a time with the days before it. */
export function check(recording: Recording, range: Range, before: Range): Check {
  const earlier = new Map<string, number>();
  for (const failure of failures(recording, before)) {
    const key = sameFailure(failure);
    earlier.set(key, (earlier.get(key) ?? 0) + failure.count);
  }
  const done = { now: counts(recording, range), before: counts(recording, before) };
  const current = failures(recording, range);
  const inAllVersions = new Map<string, number>();
  for (const failure of current) {
    const key = sameFailure(failure);
    inAllVersions.set(key, (inAllVersions.get(key) ?? 0) + failure.count);
  }

  const checked = current.map((failure): CheckedFailure => {
    const key = sameFailure(failure);
    const was = earlier.get(key) ?? 0;
    const is = inAllVersions.get(key)!;
    const share = (count: number, all: number | undefined) => count / Math.max(all ?? 0, count, 1);
    const grew =
      is >= fewestMore &&
      share(is, done.now.get(keyOf(failure.subject))) >=
        oftenMore * share(was, done.before.get(keyOf(failure.subject)));
    const { operation } = failure.subject;
    const why = alwaysTold.has(operation)
      ? "server"
      : ownWorkOfAgents.has(operation) ||
          isConnecting(failure.subject) ||
          forThePerson.has(failure.error)
        ? null
        : was === 0
          ? "new"
          : grew
            ? "more"
            : null;
    return { ...failure, before: was, why };
  });

  const slower = slowerThings(recording, range, before);
  return {
    found: slower.length > 0 || checked.some(({ why }) => why !== null),
    failures: checked.sort((a, b) => Number(b.why !== null) - Number(a.why !== null)),
    slower,
  };
}

function slowerThings(recording: Recording, range: Range, before: Range): Slower[] {
  const earlier = timings(recording, before);
  const found: Slower[] = [];
  for (const [key, { subject, lengths, slowest }] of timings(recording, range)) {
    const was = earlier.get(key)?.lengths;
    if (isConnecting(subject) || !was || lengths.count < fewest.now || was.count < fewest.before)
      continue;
    const grew = (part: number, least: number) =>
      isClearlySlower(lengths.at(part), was.at(part)) && lengths.at(part) > least;
    const many = lengths.count >= enoughForTheSlowEnd && was.count >= enoughForTheSlowEnd;
    const part = grew(0.5, many ? 0 : was.at(0.9))
      ? "usual"
      : many && grew(0.95, 0)
        ? "slow_end"
        : undefined;
    if (!part) continue;
    const at = part === "usual" ? 0.5 : 0.95;
    found.push({
      subject,
      part,
      now: { count: lengths.count, ms: lengths.at(at) },
      before: { count: was.count, ms: was.at(at) },
      example: slowest ? { id: slowest.span.id, time: slowest.span.start } : null,
    });
  }
  return found.sort((a, b) => b.now.ms / b.before.ms - a.now.ms / a.before.ms);
}
