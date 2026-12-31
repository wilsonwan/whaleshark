import { fileMode } from "../../private-files.ts";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { exitCode, isSystemError, osReason } from "../../exit.ts";
import { resolveDataDir } from "../../paths.ts";
import { check } from "./check.ts";
import { checkJson, checkText, jsonFormat, summaryJson, summaryText } from "./answers.ts";
import { readRecording, type Recording } from "./recording.ts";
import { readShared, shareText } from "./share.ts";
import { reports } from "./report.ts";
import { nodeJson, story, storyText } from "./story.ts";
import { durationMs, timeOf } from "./times.ts";
import { isZone, recordCommand } from "./here.ts";

const questions = ["summary", "check", "show", "export", "report"] as const;
type Question = (typeof questions)[number];

const defaultSince = "24h";
const defaultCompare = "7d";
/** The server gathers what it writes for a second, so the last moments may not be there yet. */
export const settleMs = 5000;
const maxFileBytes = 64 * 1024 * 1024;

export const help = `The record says what this computer's Whaleshark server did, how long it took and what
failed, for the last days. It holds no messages, names or code. This works while the server
runs and when it does not, and it changes nothing.

  record summary              What failed, and what was slow? Start here.
  record show <id>            Why did this session, turn or call take so long, or fail?
  record check                Did anything new fail, or become clearly slower? For a script.
  record export               Give me a file to pass on, without anything that names a person,
                              a folder or a computer.
  record report               The numbers of the page Diagnostics in the apps, as JSON: of the last
                              24 hours, of 7 days and since the update.

Options:
  --since <time>              Where to begin. ${defaultSince} without it. One of:
                              90m, 24h or 7d         that long ago
                              2026-12-23T08:00:00Z   a time
                              0.0.2                  when this version of the server first ran
                              update                 when the version last changed
  --until <time>              Where to end. Now without it.
  --compare <length>          For check: how many days before it to compare with. ${defaultCompare} without it.
  --json                      The same answer for a program. Not for export.
  --out <file>                For export: write a new file instead of printing.
  --file <file>               Read an exported file instead of this computer's record.
  --zone <name>               For report: whose days, such as Europe/Lisbon. This computer's
                              time zone without it.
  --data-dir <path>           The server's data folder. ~/.whaleshark without it.

Examples:
  record summary --since 1h
  record summary --since update
      What failed or was slow since the server got its last new version?
  record show 0b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11
      Where did the time of each turn of this session go? The id is that of the session.
      Every id that summary and check print works too, and so does the beginning of one.
  record check --since 2026-12-23T08:00:00Z --json
      Is anything worth a look since then? "next" is the --since of the next time.
  record export --since 3h --out what-happened.jsonl

What the words mean:
  app: ...                    Measured by the app on another device, which hands it over. What the
                              app led to on this computer is shown below it.
  usually, slow end           Half of the times were shorter. 19 of 20 times were shorter.
  cut_off                     The server ended before this ended: it was killed or it crashed.
  tool_failed                 The agent's own command or edit failed, such as tests that fail.
  _OTHER                      It failed with an error that has no name of its own.

Exit codes:
  0   Answered. For check: nothing is worth a look.
  2   The question is not right.
  4   There is no record here: it is turned off, or no server has run. Or it cannot be read.
  11  Only from check: something is worth a look.
  12  Only from show: nothing in the record has this id.

JSON: "format" is ${jsonFormat} as long as no field goes away or changes its meaning. "complete" is false
when the record begins only after "since". "found" of check says the same as its exit code, and
"why" is null for a failure that is not worth a look. "id" is what show takes.

Work that went through the hub has the same "trace" on both computers. show takes it on each.

This does not say whether the server runs now: ask "status" in place of "record" for that.

From another computer, with the server that an app installed:
  ssh <computer> .local/share/whaleshark/server/current/whaleshark record summary
In a checkout of Whaleshark:
  pnpm -s server record summary`;

interface Asked {
  question: Question;
  id: string | undefined;
  since: string;
  until: string | undefined;
  compareMs: number;
  json: boolean;
  out: string | undefined;
  file: string | undefined;
  dataDir: string | undefined;
  zone: string | undefined;
}

export function parseRecordArgs(args: readonly string[]): Asked | "help" | { error: string } {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        since: { type: "string" },
        until: { type: "string" },
        compare: { type: "string" },
        json: { type: "boolean" },
        out: { type: "string" },
        file: { type: "string" },
        "data-dir": { type: "string" },
        zone: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (error) {
    return { error: (error as Error).message };
  }
  const { values, positionals } = parsed;
  const [word, id, ...more] = positionals;
  if (word === undefined || word === "help" || values.help) return "help";
  const question = questions.find((name) => name === word);
  if (!question)
    return { error: `Unknown question: ${word}. Use one of: ${questions.join(", ")}.` };
  if (more.length > 0 || (id !== undefined && question !== "show"))
    return { error: `Too much was given after ${question}.` };
  if (question === "show" && id === undefined)
    return { error: "Give show an id, of a session or from summary or check." };
  const only: [keyof typeof values, readonly Question[]][] = [
    ["compare", ["check"]],
    ["out", ["export"]],
    ["zone", ["report"]],
    ["file", ["summary", "check", "show", "export"]],
    ["json", ["summary", "check", "show"]],
    ["since", ["summary", "check", "export"]],
    ["until", ["summary", "check", "export"]],
  ];
  for (const [option, takenBy] of only)
    if (values[option] !== undefined && !takenBy.includes(question))
      return { error: `${question} does not take --${option}.` };
  for (const option of ["since", "until", "out", "file", "data-dir", "zone"] as const)
    if (values[option] === "") return { error: `The option --${option} needs a value.` };
  if (values.file !== undefined && values["data-dir"] !== undefined)
    return { error: "Use --file or --data-dir, not both." };
  if (values.zone !== undefined && !isZone(values.zone))
    return { error: "--zone needs the name of a time zone, such as Europe/Lisbon." };
  const compareMs = durationMs(values.compare ?? defaultCompare);
  if (!compareMs) return { error: "--compare needs a length such as 7d." };
  return {
    question,
    id,
    since: values.since ?? defaultSince,
    until: values.until,
    compareMs,
    json: values.json ?? false,
    out: values.out,
    file: values.file,
    dataDir: values["data-dir"],
    zone: values.zone,
  };
}

export interface Answer {
  code: number;
  out?: string;
  err?: string;
}

function recordingOf({ file, dataDir }: Asked): Recording | { error: string } {
  try {
    if (file !== undefined) {
      if (lstatSync(file).size > maxFileBytes) return { error: "This file is too large." };
      return (
        readShared(readFileSync(file, "utf8")) ?? { error: "This file is not an exported record." }
      );
    }
    const uid = process.getuid?.();
    return (
      (uid === undefined ? undefined : readRecording(resolveDataDir(dataDir), uid)) ?? {
        error:
          "There is no record here. It is turned off in the settings, or no server has run with this data folder.",
      }
    );
  } catch (error) {
    return { error: `Cannot read the record: ${osReason(error)}` };
  }
}

/** The answer to the arguments that follow `record`. */
export function answer(args: readonly string[], now: number = Date.now()): Answer {
  const asked = parseRecordArgs(args);
  if (asked === "help") return { code: 0, out: help };
  if ("error" in asked)
    return { code: exitCode.usage, err: `${asked.error}\nrecord help explains every question.` };
  const failed = (code: number, error: string): Answer => ({
    code,
    err: error,
    ...(asked.json && {
      out: JSON.stringify({ format: jsonFormat, question: asked.question, error }),
    }),
  });
  const recording = recordingOf(asked);
  if ("error" in recording) return failed(exitCode.unusable, recording.error);
  const print = (value: unknown) => JSON.stringify(value, null, 2);

  if (asked.question === "show") {
    const found = story(recording, asked.id!, now);
    if (found.kind === "none")
      return failed(exitCode.notFound, "Nothing in the record has this id. It may be too old.");
    if (found.kind === "several")
      return failed(
        exitCode.usage,
        `This is the beginning of several ids:\n${found.ids.slice(0, 20).join("\n")}`,
      );
    return {
      code: 0,
      out: asked.json
        ? print({
            format: jsonFormat,
            question: "show",
            kind: found.kind,
            id: found.id,
            work: found.nodes.map(nodeJson),
          })
        : storyText(found),
    };
  }

  if (asked.question === "report") {
    const zone = asked.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const command = recordCommand(asked.dataDir);
    return {
      code: 0,
      out: JSON.stringify(reports(recording, { now, zone, command, settleMs })),
    };
  }

  const from = timeOf(asked.since, now, recording);
  if (typeof from !== "number") return failed(exitCode.usage, from.error);
  const to = asked.until === undefined ? now : timeOf(asked.until, now, recording);
  if (typeof to !== "number") return failed(exitCode.usage, to.error);

  if (asked.question === "check") {
    const range = { from, to: Math.min(to, now - settleMs) };
    if (range.to < from) range.to = from;
    const before = { from: from - asked.compareMs, to: from };
    const result = check(recording, range, before);
    return {
      code: result.found ? exitCode.found : 0,
      out: asked.json
        ? print(checkJson(recording, range, before, result))
        : checkText(recording, range, result),
    };
  }
  if (to <= from) return failed(exitCode.usage, "--until must be later than --since.");
  const range = { from, to };
  if (asked.question === "summary")
    return {
      code: 0,
      out: asked.json ? print(summaryJson(recording, range)) : summaryText(recording, range),
    };

  const text = shareText(recording, range);
  if (asked.out === undefined) return { code: 0, out: text.trimEnd() };
  try {
    writeFileSync(asked.out, text, { flag: "wx", mode: fileMode(asked.out) });
  } catch (error) {
    return failed(exitCode.unusable, `Cannot write the file: ${osReason(error)}`);
  }
  return {
    code: 0,
    err: `Wrote ${text.split("\n").length - 1} lines. Read the file before you pass it on.`,
  };
}

export async function runRecordCommand(args: readonly string[]): Promise<void> {
  const { code, out, err } = answer(args);
  process.stdout.on("error", (error) => {
    if (isSystemError(error) && error.code === "EPIPE") process.exit(code);
    process.stderr.write(`Cannot write the answer: ${osReason(error)}\n`);
    process.exit(exitCode.unusable);
  });
  process.exitCode = code;
  if (err !== undefined) process.stderr.write(`${err}\n`);
  if (out !== undefined) process.stdout.write(`${out}\n`);
}
