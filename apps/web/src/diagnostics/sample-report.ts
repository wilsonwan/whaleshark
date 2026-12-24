import {
  lengthBin,
  type DiagnosticsReport,
  type LongTurn,
  type PartTimes,
  type ReportRange,
  type Thing,
} from "@whaleshark/protocol";
import type { Session } from "../sessions";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const command = "~/.local/share/whaleshark/server/current/whaleshark record";
const askAbout = (found: string) =>
  `Whaleshark's record on this computer says: ${found}. The record has times, counts and errors, but no messages or names.\n\nFind out why, and tell me what would help. These commands show more:\n\n${command} show 00f067aa0ba902b7\n${command} check --since 7d`;

function startsOf(range: ReportRange, now: number): number[] {
  if (range === "day") {
    const first = new Date(now).setMinutes(0, 0, 0) - 23 * hour;
    return Array.from({ length: 24 }, (_, index) => first + index * hour);
  }
  const days = range === "week" ? 7 : 3;
  const today = new Date(now);
  return Array.from({ length: days }, (_, index) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1 + index).getTime(),
  );
}

const week: readonly PartTimes[] = [
  {
    agent: 97 * minute,
    tests: 41 * minute,
    tools: 20 * minute,
    first: 8 * minute,
    person: 40 * minute,
  },
  {
    agent: 142 * minute,
    tests: 66 * minute,
    tools: 32 * minute,
    first: 12 * minute,
    person: 72 * minute,
  },
  {
    agent: 30 * minute,
    tests: 6 * minute,
    tools: 4 * minute,
    first: 3 * minute,
    person: 14 * minute,
  },
  {},
  {
    agent: 122 * minute,
    tests: 58 * minute,
    tools: 27 * minute,
    first: 11 * minute,
    person: 45 * minute,
  },
  {
    agent: 168 * minute,
    tests: 83 * minute,
    tools: 36 * minute,
    first: 20 * minute,
    person: 97 * minute,
  },
  {
    agent: 74 * minute,
    tests: 30 * minute,
    tools: 17 * minute,
    first: 7 * minute,
    person: 22 * minute,
  },
];
const quarter = (parts: PartTimes): PartTimes =>
  Object.fromEntries(Object.entries(parts).map(([part, ms]) => [part, Math.round(ms / 5)]));

function thing(
  key: string,
  name: string,
  [usual, slow, before]: readonly [number, number, number],
  shape: readonly number[],
  columns: number,
): Thing {
  return {
    key,
    name,
    count: 40,
    usual,
    slow,
    bins: [
      [lengthBin(usual), 36],
      [lengthBin(slow), 4],
    ],
    line: Array.from({ length: columns }, (_, index) => ({
      ms: usual * shape[Math.floor((index * shape.length) / columns)]!,
      count: 6,
    })),
    before: { usual: before, bins: [[lengthBin(before), 60]] },
  };
}

function turn(session: string, start: number, minutes: PartTimes): LongTurn {
  const steps: LongTurn["steps"] = [];
  let at = 0;
  const go = (part: keyof PartTimes, name: string, share: number) => {
    const length = Math.round((minutes[part] ?? 0) * minute * share);
    if (length === 0) return;
    let row = steps.find((one) => one.name === name);
    if (!row) steps.push((row = { part, name, ms: 0, bars: [] }));
    row.ms += length;
    row.bars.push([at, at + length]);
    at += length;
  };
  go("first", "Until the first word", 1);
  go("tools", "Reading files", 0.5);
  go("agent", "The agent itself", 0.5);
  go("tests", "Tests", 0.5);
  go("person", "Waited for you", 1);
  go("tools", "Edits", 0.5);
  go("tests", "Tests", 0.5);
  go("agent", "The agent itself", 0.5);
  const parts: PartTimes = {};
  for (const step of steps) parts[step.part] = (parts[step.part] ?? 0) + step.ms;
  return { session, start, ms: at, running: false, parts, steps };
}

/** A report with made-up numbers, for the app without a server. */
export function sampleDiagnostics(
  range: ReportRange,
  sessions: readonly Session[],
  now: number,
): DiagnosticsReport {
  const starts = startsOf(range, now);
  const from = starts[0]!;
  const steady = [1, 0.95, 1.05, 1, 1.1, 1];
  const failed = "Git push failed 6 times";
  const slower = "Starting a session takes 2.6 times as long";
  const [first, second, third] = sessions;
  return {
    from,
    to: now,
    recordFrom: now - 20 * day,
    compared: true,
    findings: [
      {
        kind: "failed",
        title: failed,
        why: "new",
        count: 6,
        before: 0,
        first: now - day,
        last: now - 20 * minute,
        cause: "It took too long",
        ask: askAbout(failed),
      },
      {
        kind: "slower",
        title: slower,
        part: "usual",
        now: 3400,
        before: 1300,
        since: starts[Math.max(0, starts.length - 3)]!,
        ask: askAbout(slower),
      },
    ],
    columns: starts.map((start, index) => ({
      start,
      parts:
        range === "day"
          ? index % 24 < 9
            ? {}
            : quarter(week[index % 7]!)
          : week[(index + 7 - starts.length) % 7]!,
    })),
    things: [
      thing(
        "first_word:claudecode",
        "First word of Claude Code",
        [3000, 7100, 3100],
        steady,
        starts.length,
      ),
      thing("first_word:codex", "First word of Codex", [4100, 9800, 4000], steady, starts.length),
      {
        ...thing(
          "start_session",
          "Start a session",
          [3400, 5200, 1300],
          [0.38, 0.38, 0.4, 0.38, 1, 1],
          starts.length,
        ),
        slower: { name: "Starting a session", times: 2.6 },
      },
      thing("open_session", "Open a session", [120, 400, 118], steady, starts.length),
      thing("send", "Send a message", [45, 90, 44], steady, starts.length),
      thing("git", "Git", [20, 300, 21], [1, 1, 1.6, 1.2, 1, 1], starts.length),
    ],
    turns: [
      ...(first
        ? [
            turn(first.id, now - 26 * hour, {
              agent: 11,
              tests: 14.5,
              tools: 2.1,
              first: 0.3,
              person: 21,
            }),
          ]
        : []),
      ...(second
        ? [turn(second.id, now - 50 * hour, { agent: 18, tests: 9.6, tools: 4.4, first: 0.8 })]
        : []),
      ...(third
        ? [
            turn(third.id, now - 5 * hour, {
              agent: 8.7,
              tests: 6.1,
              tools: 1.9,
              first: 0.3,
              person: 4.8,
            }),
          ]
        : []),
    ],
  };
}
