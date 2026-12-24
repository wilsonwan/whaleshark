import {
  reportRanges,
  turnParts,
  type DiagnosticsReport,
  type Finding,
  type LongTurn,
  type PartTimes,
  type ReportRange,
  type Thing,
} from "@whaleshark/protocol";
import { genAi } from "../genai.ts";
import { check, isClearlySlower, type CheckedFailure, type Slower } from "./check.ts";
import { keyOf, timings, type Range, type Subject, type Timing } from "./groups.ts";
import { Lengths } from "./lengths.ts";
import { segmentsOf, type Segment } from "./parts.ts";
import { causeOf, failedTitle, firstWordOf, slowerTitle, stepName, thingWord } from "./plain.ts";
import { sleepOf, type RecordedSpan, type Recording } from "./recording.ts";
import { timeOf } from "./times.ts";

const day = 86_400_000;
const comparedDays = 7;
const leastRecordBefore = day;
const mostDays = 92;
const mostFindings = 20;
const mostTurns = 5;
const mostAgents = 3;
const fewestBefore = 10;
const fewestSince = 5;
const examplesToShow = 3;
/** Bars that are closer than this part of a turn cannot be told apart on a screen. */
const closestBars = 1 / 400;

export interface Asking {
  now: number;
  /** An IANA name of a time zone. */
  zone: string;
  /** What a shell runs for `record`, such as `/opt/whaleshark record`. */
  command: string;
  settleMs: number;
}

interface Column extends Range {
  start: number;
}

function columnsOf(range: ReportRange, recording: Recording, { now, zone }: Asking): Column[] {
  const here = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
  const starts: Temporal.ZonedDateTime[] = [];
  let from: number;
  if (range === "day") {
    const hour = here.round({ smallestUnit: "hour", roundingMode: "floor" });
    for (let back = 23; back >= 0; back--) starts.push(hour.subtract({ hours: back }));
    from = starts[0]!.epochMilliseconds;
  } else {
    const today = here.startOfDay();
    const oldest = (days: number) => today.subtract({ days: days - 1 }).startOfDay();
    const update = timeOf("update", now, recording);
    from =
      range === "week" || typeof update !== "number"
        ? oldest(comparedDays).epochMilliseconds
        : Math.max(update, oldest(mostDays).epochMilliseconds);
    const first = Temporal.Instant.fromEpochMilliseconds(Math.min(from, now))
      .toZonedDateTimeISO(zone)
      .startOfDay();
    for (let at = first; at.epochMilliseconds <= now; at = at.add({ days: 1 }).startOfDay())
      starts.push(at);
  }
  return starts.map((at, index) => ({
    start: at.epochMilliseconds,
    from: Math.max(from, at.epochMilliseconds),
    to: starts[index + 1]?.epochMilliseconds ?? now,
  }));
}

interface Turn {
  span: RecordedSpan;
  segments: Segment[];
}

function turnsOf({ spans, events }: Recording, now: number): Turn[] {
  const childrenOf = new Map<string, RecordedSpan[]>();
  for (const span of spans)
    if (span.parent) {
      const list = childrenOf.get(span.parent);
      if (list) list.push(span);
      else childrenOf.set(span.parent, [span]);
    }
  const sleep = sleepOf(events);
  return spans
    .filter(({ operation }) => operation === "invoke_agent")
    .map((span) => ({
      span,
      segments: segmentsOf(span, childrenOf.get(span.id) ?? [], sleep, now),
    }));
}

function partTimes(segments: Iterable<Pick<Segment, "part" | "from" | "to">>): PartTimes {
  const parts: PartTimes = {};
  for (const { part, from, to } of segments)
    if (part && to > from) parts[part] = (parts[part] ?? 0) + to - from;
  return Object.fromEntries(
    turnParts.flatMap((part) => (parts[part] ? [[part, Math.round(parts[part])]] : [])),
  );
}

const within = (segments: readonly Segment[], { from, to }: Range) =>
  segments.map((segment) => ({
    ...segment,
    from: Math.max(from, segment.from),
    to: Math.min(to, segment.to),
  }));

const awake = (segments: readonly Segment[]) =>
  segments.reduce((sum, { part, from, to }) => sum + (part ? to - from : 0), 0);

function longTurn({ span, segments }: Turn): LongTurn {
  const ms = awake(segments);
  const rows = new Map<string, LongTurn["steps"][number]>();
  let at = 0;
  for (const { part, words, from, to } of segments) {
    if (!part) continue;
    const length = to - from;
    let row = rows.get(words);
    if (!row) rows.set(words, (row = { part, name: stepName(words), ms: 0, bars: [] }));
    row.ms += length;
    const last = row.bars.at(-1);
    if (last && at - last[1] <= ms * closestBars) last[1] = at + length;
    else row.bars.push([at, at + length]);
    at += length;
  }
  return {
    session: span.attributes[genAi.conversation]!,
    start: span.start,
    ms,
    running: span.end === undefined,
    parts: partTimes(segments),
    steps: [...rows.values()],
  };
}

const longestTurns = (turns: readonly Turn[], { from, to }: Range): LongTurn[] =>
  turns
    .filter(
      ({ span }) =>
        span.attributes[genAi.conversation] !== undefined &&
        (span.end === undefined || (span.seen >= from && span.seen < to)),
    )
    .map((turn) => ({ turn, ms: awake(turn.segments) }))
    .filter(({ ms }) => ms > 0)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, mostTurns)
    .map(({ turn }) => longTurn(turn));

interface ThingAsked {
  key: string;
  name: string;
  has: (subject: Subject) => boolean;
}

const only =
  (operation: Subject["operation"], name: string | null = null) =>
  (subject: Subject) =>
    subject.operation === operation && (name === null || subject.name === name);

function thingsAsked(now: ReadonlyMap<string, Timing>): ThingAsked[] {
  const agents = [...now.values()]
    .filter(({ subject }) => subject.operation === "first_output" && subject.name !== null)
    .sort((a, b) => b.lengths.count - a.lengths.count)
    .slice(0, mostAgents);
  return [
    ...agents.map(({ subject: { name } }) => ({
      key: `first_word:${name}`,
      name: firstWordOf(name),
      has: only("first_output", name),
    })),
    { key: "start_session", name: "Start a session", has: only("start_session") },
    { key: "open_session", name: "Open a session", has: only("app_open_session") },
    { key: "send", name: "Send a message", has: only("app_send") },
    { key: "git", name: "Git", has: only("git") },
    { key: "server_start", name: "Start the server", has: only("server_start") },
  ];
}

function together(all: ReadonlyMap<string, Timing>, has: ThingAsked["has"]): Lengths {
  const lengths = new Lengths();
  for (const timing of all.values()) if (has(timing.subject)) lengths.addAll(timing.lengths);
  return lengths;
}

const tenth = (ms: number) => Math.round(ms * 10) / 10;
const bins = (lengths: Lengths): Thing["bins"] =>
  lengths.bins().map(([bin, count]) => [bin, Math.round(count * 100) / 100]);
const factorOf = ({ now, before }: Slower) => now.ms / before.ms;

type Timings = ReadonlyMap<string, Timing>;

function thingsOf(
  now: Timings,
  before: Timings,
  perColumn: readonly Timings[],
  slowerNow: readonly Slower[],
) {
  return thingsAsked(now).flatMap(({ key, name, has }): Thing[] => {
    const lengths = together(now, has);
    if (lengths.count === 0) return [];
    const was = together(before, has);
    const slower = slowerNow
      .filter(({ subject }) => has(subject))
      .sort((a, b) => factorOf(b) - factorOf(a))[0];
    return [
      {
        key,
        name,
        count: lengths.count,
        usual: tenth(lengths.at(0.5)),
        slow: tenth(lengths.at(0.95)),
        bins: bins(lengths),
        line: perColumn.map((column) => {
          const some = together(column, has);
          return some.count > 0 ? { ms: tenth(some.at(0.5)), count: some.count } : null;
        }),
        ...(was.count >= fewestBefore && {
          before: { usual: tenth(was.at(0.5)), bins: bins(was) },
        }),
        ...(slower && {
          slower: { name: thingWord(slower.subject), times: factorOf(slower) },
        }),
      },
    ];
  });
}

/** The last columns, from the first after which every usual time is nearer to now than to before. */
function sinceWhen({ subject, now, before }: Slower, columns: readonly Column[], per: Timings[]) {
  const middle = Math.sqrt(now.ms * before.ms);
  const lengths = new Lengths();
  let from: number | undefined;
  for (let index = columns.length - 1; index >= 0; index--) {
    const some = per[index]!.get(keyOf(subject))?.lengths;
    if (!some?.count) continue;
    if (some.at(0.5) < middle) break;
    lengths.addAll(some);
    from = columns[index]!.from;
  }
  return from === undefined ? undefined : { from, lengths };
}

/** What takes longer every time since some day is told so, also when that day is not the first. */
function withSince(one: Slower, columns: readonly Column[], per: Timings[], before: Timings) {
  const since = sinceWhen(one, columns, per);
  if (one.part === "usual") return { ...one, since: since?.from };
  const usual = before.get(keyOf(one.subject))!.lengths.at(0.5);
  const now = since?.lengths.at(0.5) ?? 0;
  if (!since || since.lengths.count < fewestSince || !isClearlySlower(now, usual))
    return { ...one, since: undefined };
  return {
    ...one,
    part: "usual" as const,
    now: { count: since.lengths.count, ms: now },
    before: { ...one.before, ms: usual },
    since: since.from,
  };
}

function askText(found: string, ids: readonly string[], range: Range, command: string): string {
  const show = ids.slice(0, examplesToShow).map((id) => `${command} show ${id}`);
  return [
    `Whaleshark's record on this computer says: ${found}. The record has times, counts and errors, but no messages or names.`,
    "",
    "Find out why, and tell me what would help. These commands show more:",
    "",
    ...show,
    `${command} check --since ${new Date(range.from).toISOString()}`,
  ].join("\n");
}

const worst = ["server", "new", "more"] as const;

function failedFindings(failures: readonly CheckedFailure[], range: Range, command: string) {
  const byThing = new Map<string, (CheckedFailure & { why: (typeof worst)[number] })[]>();
  for (const failure of failures) {
    const { why } = failure;
    if (why === null) continue;
    const thing = failedTitle(failure.subject, 1);
    byThing.set(thing, [...(byThing.get(thing) ?? []), { ...failure, why }]);
  }
  return [...byThing.values()]
    .map((same): Finding => {
      const count = same.reduce((sum, one) => sum + one.count, 0);
      const before = new Map(
        same.map((one) => [`${keyOf(one.subject)} ${one.error}`, one.before] as const),
      );
      const found = new Set(same.map(({ error }) => causeOf(error)));
      const [cause] = found;
      const title = failedTitle(same[0]!.subject, count);
      return {
        kind: "failed",
        title,
        why: worst.find((why) => same.some((one) => one.why === why))!,
        count,
        before: [...before.values()].reduce((sum, one) => sum + one, 0),
        first: Math.min(...same.map(({ first }) => first)),
        last: Math.max(...same.map(({ example }) => example.time)),
        ...(cause !== undefined && found.size === 1 && { cause }),
        ask: askText(
          title,
          same.flatMap(({ example }) => (example.id ? [example.id] : [])),
          range,
          command,
        ),
      };
    })
    .sort(
      (a, b) =>
        Number(b.kind === "failed" && b.why === "server") -
        Number(a.kind === "failed" && a.why === "server"),
    );
}

function slowerFindings(
  slower: readonly ReturnType<typeof withSince>[],
  range: Range,
  command: string,
): Finding[] {
  const told = new Set<string>();
  return slower.flatMap((one): Finding[] => {
    const thing = thingWord(one.subject);
    if (told.has(thing)) return [];
    told.add(thing);
    const title = slowerTitle(one.subject, one.part, factorOf(one));
    return [
      {
        kind: "slower",
        title,
        part: one.part,
        now: tenth(one.now.ms),
        before: tenth(one.before.ms),
        ...(one.since !== undefined && { since: one.since }),
        ask: askText(title, one.example ? [one.example.id] : [], range, command),
      },
    ];
  });
}

function reportOf(
  recording: Recording,
  turns: readonly Turn[],
  name: ReportRange,
  asking: Asking,
): DiagnosticsReport {
  const { now, settleMs, command } = asking;
  const columns = columnsOf(name, recording, asking);
  const from = columns[0]?.from ?? now;
  const whole = { from, to: now };
  const range = { from, to: Math.max(from, now - settleMs) };
  const before = { from: from - comparedDays * day, to: from };
  const checked = check(recording, range, before);
  const per = columns.map((column) => timings(recording, column));
  const was = timings(recording, before);
  const slower = checked.slower.map((one) => withSince(one, columns, per, was));
  return {
    from,
    to: now,
    ...(recording.from !== undefined && { recordFrom: Math.max(0, recording.from) }),
    compared: recording.from !== undefined && recording.from <= from - leastRecordBefore,
    findings: [
      ...failedFindings(checked.failures, range, command),
      ...slowerFindings(slower, range, command),
    ].slice(0, mostFindings),
    columns: columns.map((column) => ({
      start: column.start,
      parts: partTimes(turns.flatMap(({ segments }) => within(segments, column))),
    })),
    things: thingsOf(timings(recording, whole), was, per, slower),
    turns: longestTurns(turns, whole),
  };
}

export type Reports = Record<ReportRange, DiagnosticsReport>;

/** What the Diagnostics page of the apps shows, for each range it offers. */
export function reports(recording: Recording, asking: Asking): Reports {
  const turns = turnsOf(recording, asking.now);
  return Object.fromEntries(
    reportRanges.map((range) => [range, reportOf(recording, turns, range, asking)]),
  ) as Reports;
}
