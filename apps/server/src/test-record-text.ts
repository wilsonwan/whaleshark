import { took } from "@whaleshark/protocol";
import { failures, isTimed, type Range } from "./record/ask/groups.ts";
import { lengthOf, readRecording, type RecordedSpan } from "./record/ask/recording.ts";
import { spanWord, subjectWord, table, times } from "./record/ask/words.ts";

const mostLines = 5;
const worthMs = 100;

function listed(title: string, rows: string[][]): string[] {
  if (rows.length === 0) return [];
  const left = rows.length - mostLines;
  return [
    `  ${title}`,
    ...table(rows.slice(0, mostLines), "    "),
    ...(left > 0 ? [`    and ${left} more`] : []),
  ];
}

const startedAt = (span: RecordedSpan, range: Range) =>
  `at ${took(Math.max(0, span.start - range.from))}`;

const livesOn: ReadonlySet<string> = new Set(["server_run", "agent_process"]);
const stoppedOutcomes: readonly unknown[] = ["stopped", "cut_off"];

const isUnended = ({ end, attributes }: RecordedSpan) =>
  end === undefined ||
  attributes["error.type"] === "cut_off" ||
  stoppedOutcomes.includes(attributes["whaleshark.outcome"]);

/**
 * What a server's record says of a check that failed: what failed, what did not end by itself and what was
 * slow, in a few lines. Undefined when the server wrote no record.
 */
export function shortRecord(dataDir: string, range: Range): string | undefined {
  const recording = readRecording(dataDir, process.getuid?.() ?? -1);
  if (!recording) return undefined;
  const within = recording.spans.filter(
    (span) =>
      !livesOn.has(span.operation) &&
      span.start < range.to &&
      (span.end === undefined || span.end >= range.from),
  );
  const unended = within.filter(isUnended);
  const slow = within
    .flatMap((span) => {
      const ms = lengthOf(span);
      return ms !== undefined && ms >= worthMs && isTimed(span) && !unended.includes(span)
        ? [{ span, ms }]
        : [];
    })
    .sort((a, b) => b.ms - a.ms);
  const lines = [
    ...listed(
      "Failed:",
      failures(recording, range).map(({ subject, error, count, example }) => [
        times(count),
        subjectWord(subject),
        error,
        example.id ?? "",
      ]),
    ),
    ...listed(
      "Did not end by itself:",
      unended.map((span) => [spanWord(span), `began ${startedAt(span, range)}`, span.id]),
    ),
    ...listed(
      "Slowest:",
      slow.map(({ span, ms }) => [took(ms), spanWord(span), startedAt(span, range), span.id]),
    ),
  ];
  return (lines.length ? lines : ["  Nothing failed, and nothing was slow."]).join("\n");
}
