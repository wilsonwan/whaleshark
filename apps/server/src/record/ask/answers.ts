import { took } from "@whaleshark/protocol";
import { genAi } from "../genai.ts";
import type { Check } from "./check.ts";
import {
  failures,
  isTimed,
  subjectOf,
  timings,
  type Failure,
  type Range,
  type Subject,
} from "./groups.ts";
import { lengthOf, type RecordedSpan, type Recording } from "./recording.ts";
import { moment, spanWord, subjectWord, table, times } from "./words.ts";

/** Changes when a field that a script may read goes away or changes its meaning. */
export const jsonFormat = 1;

const iso = (time: number) => new Date(time).toISOString();
const seconds = (ms: number) => Math.round(ms) / 1000;
const mostSlow = 10;
const mostListed = 100;

interface Slow {
  span: RecordedSpan;
  ms: number;
}

/** Work that took longer than its operation should, the slowest first. */
function slowest({ spans }: Recording, { from, to }: Range): Slow[] {
  return spans
    .flatMap((span) => {
      const ms = lengthOf(span);
      return ms !== undefined &&
        isTimed(span) &&
        span.seen >= from &&
        span.seen < to &&
        span.attributes["error.type"] !== "cut_off"
        ? [{ span, ms }]
        : [];
    })
    .sort((a, b) => b.ms - a.ms)
    .slice(0, mostSlow);
}

const failureJson = ({ subject, error, version, count, example }: Failure) => ({
  ...subject,
  error,
  version,
  count,
  example: { id: example.id, session: example.session, time: iso(example.time) },
});

const coverage = (recording: Recording, range: Range) => ({
  since: iso(range.from),
  until: iso(range.to),
  recordFrom: recording.from === undefined ? null : iso(recording.from),
  complete: recording.from !== undefined && recording.from <= range.from,
});

function coverageText(recording: Recording, range: Range): string[] {
  const lines = [`From ${moment(range.from)} to ${moment(range.to)}, this computer's time.`];
  if (recording.from === undefined) lines.push("The record is empty.");
  else if (recording.from > range.from)
    lines.push(`The record begins only at ${moment(recording.from)}.`);
  if (recording.skipped > 0)
    lines.push(`Left out ${recording.skipped} entries that this version cannot read.`);
  return lines;
}

const exampleText = ({ example }: Failure) =>
  `last ${moment(example.time)}${example.id ? `  ${example.id}` : ""}`;

export function summaryJson(recording: Recording, range: Range) {
  return {
    format: jsonFormat,
    question: "summary",
    ...coverage(recording, range),
    failures: failures(recording, range).slice(0, mostListed).map(failureJson),
    slowest: slowest(recording, range).map(({ span, ms }) => ({
      ...subjectOf(span),
      id: span.id,
      session: span.attributes[genAi.conversation] ?? null,
      start: iso(span.start),
      seconds: seconds(ms),
    })),
    times: [...timings(recording, range).values()].map(({ subject, lengths, slowest }) => ({
      ...subject,
      count: lengths.count,
      usualSeconds: seconds(lengths.at(0.5)),
      slowEndSeconds: seconds(lengths.at(0.95)),
      slowestSeconds: slowest ? seconds(slowest.ms) : null,
      slowestId: slowest?.span.id ?? null,
    })),
  };
}

export function summaryText(recording: Recording, range: Range): string {
  const failed = failures(recording, range);
  const slow = slowest(recording, range);
  const all = [...timings(recording, range).values()].sort(
    (a, b) => b.lengths.at(0.95) - a.lengths.at(0.95),
  );
  return [
    ...coverageText(recording, range),
    "",
    failed.length ? "Failed:" : "Nothing failed.",
    ...table(
      failed
        .slice(0, mostListed)
        .map((failure) => [
          times(failure.count),
          subjectWord(failure.subject),
          failure.error,
          failure.version ?? "",
          exampleText(failure),
        ]),
    ),
    ...(slow.length
      ? [
          "",
          "Slowest:",
          ...table(
            slow.map(({ span, ms }) => [took(ms), spanWord(span), moment(span.start), span.id]),
          ),
        ]
      : []),
    ...(all.length
      ? [
          "",
          "How long things took:",
          ...table([
            ["", "times", "usually", "slow end (1 in 20)", "slowest"],
            ...all.map(({ subject, lengths, slowest }) => [
              subjectWord(subject),
              String(lengths.count),
              took(lengths.at(0.5)),
              took(lengths.at(0.95)),
              slowest ? took(slowest.ms) : "",
            ]),
          ]),
        ]
      : []),
    ...(failed.some(({ example }) => example.id) || slow.length
      ? ["", "What happened around one of them: record show <id>"]
      : []),
  ].join("\n");
}

export function checkJson(recording: Recording, range: Range, before: Range, result: Check) {
  return {
    format: jsonFormat,
    question: "check",
    ...coverage(recording, range),
    comparedFrom: iso(Math.max(before.from, recording.from ?? before.from)),
    next: iso(range.to),
    found: result.found,
    failures: result.failures.slice(0, mostListed).map((failure) => ({
      ...failureJson(failure),
      before: failure.before,
      why: failure.why,
    })),
    slower: result.slower.map(({ subject, part, now, before, example }) => ({
      ...subject,
      part,
      count: now.count,
      seconds: seconds(now.ms),
      beforeCount: before.count,
      beforeSeconds: seconds(before.ms),
      example: example && { id: example.id, time: iso(example.time) },
    })),
  };
}

const whyText = (subject: Subject, why: "new" | "more" | "server", before: number) =>
  why === "new"
    ? "not in the days before"
    : why === "more"
      ? `much more often than before (${times(before)})`
      : subject.operation === "server_start"
        ? "the server did not start"
        : "the server ended by itself or was cut off";

export function checkText(
  recording: Recording,
  range: Range,
  { found, failures, slower }: Check,
): string {
  const worth = failures.flatMap((failure) =>
    failure.why ? [{ ...failure, why: failure.why }] : [],
  );
  const others = failures.length - worth.length;
  return [
    ...coverageText(recording, range),
    found ? "Worth a look:" : "Nothing new failed, and nothing became clearly slower.",
    ...table(
      worth.map((failure) => [
        "failed",
        times(failure.count),
        subjectWord(failure.subject),
        failure.error,
        failure.version ?? "",
        whyText(failure.subject, failure.why, failure.before),
        exampleText(failure),
      ]),
    ),
    ...table(
      slower.map(({ subject, part, now, before, example }) => [
        "slower",
        subjectWord(subject),
        `${part === "usual" ? "usually" : "at the slow end"} ${took(now.ms)}, before ${took(before.ms)}`,
        example?.id ?? "",
      ]),
    ),
    ...(others > 0 ? [`Other failures, as before or not Whaleshark's: ${others}`] : []),
    `Next time: --since ${iso(range.to)}`,
  ].join("\n");
}
