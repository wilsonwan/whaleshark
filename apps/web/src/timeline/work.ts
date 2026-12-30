import type { TimelineItem, ToolCall } from "./model";
import type { MadeFilesRow } from "./made-files";
import type { NewsRow } from "./news";
import type { OpenedPullsRow } from "./opened-pulls";
import type { ReaderRow, RequestRow } from "./reader";
import { endedWords, toolSubject, toolVerb } from "./tools";
import { count } from "../ui/count";

export type StepRow = Extract<ReaderRow, { kind: "entry" | "files" }>;

/** The steps between two texts, which show as one line that opens. */
export interface WorkRow {
  kind: "work";
  steps: readonly StepRow[];
}

export type TimelineRow =
  | ReaderRow
  | RequestRow
  | WorkRow
  | NewsRow
  | OpenedPullsRow
  | MadeFilesRow;

export const isWorkItem = (item: TimelineItem) =>
  item.kind === "thinking" ||
  (item.kind === "tool" && !(item.tool.kind === "other" && item.tool.app));

export const isStep = (row: ReaderRow | RequestRow): row is StepRow =>
  row.kind === "files" || (row.kind === "entry" && isWorkItem(row.item));

export function groupWork(rows: ReadonlyArray<ReaderRow | RequestRow>): TimelineRow[] {
  const grouped: TimelineRow[] = [];
  let steps: StepRow[] = [];
  for (const row of rows) {
    if (!isStep(row)) {
      steps = [];
      grouped.push(row);
      continue;
    }
    if (steps.length === 0) grouped.push({ kind: "work", steps });
    steps.push(row);
  }
  return grouped;
}

export const itemsOf = (step: StepRow): readonly TimelineItem[] =>
  step.kind === "files" ? step.calls : [step.item];

const callsOf = (steps: readonly StepRow[]) =>
  steps.flatMap(itemsOf).filter((item): item is ToolCall => item.kind === "tool");

const fileName = (path: string) => path.split(/[\\/]/).at(-1)!;

export const hasFailed = ({ tool, status }: ToolCall) =>
  status === "failed" ||
  (tool.kind === "command" && status === "done" && tool.exitCode !== null && tool.exitCode !== 0);

/** What a step works on, by which a later try of the same is known. */
function subjectsOf({ tool }: ToolCall): string[] {
  switch (tool.kind) {
    case "edit":
      return tool.changes.map((change) => change.path);
    case "command":
      return [tool.command];
    case "other":
      return [JSON.stringify([tool.name, tool.input])];
    default:
      return [
        toolSubject(tool)
          .map((part) => part.text)
          .join(""),
      ];
  }
}

/**
  The failed steps that matter: not a look that found nothing, and not one that a later step of
  the same work made good.
*/
export function failedSteps(steps: readonly StepRow[]): StepRow[] {
  const calls = callsOf(steps);
  const matters = (call: ToolCall) => {
    if (!hasFailed(call) || ["read", "search", "fetch"].includes(call.tool.kind)) return false;
    const later = calls.slice(calls.indexOf(call) + 1);
    return !subjectsOf(call).every((subject) =>
      later.some(
        (next) =>
          next.tool.kind === call.tool.kind &&
          next.status === "done" &&
          !hasFailed(next) &&
          subjectsOf(next).includes(subject),
      ),
    );
  };
  return steps.filter((step) => callsOf([step]).some(matters));
}

const counted = (n: number, one: string, many: string) =>
  n === 1 ? one : many.replace("#", count(n));

const nothingWaits: ReadonlySet<string> = new Set();

function callSubject({ tool }: ToolCall): string {
  if (tool.kind === "edit") return tool.changes.map((change) => fileName(change.path)).join(", ");
  if (tool.kind === "read") return fileName(tool.path);
  return toolSubject(tool)
    .map((part) => part.text)
    .join("");
}

function newest(calls: readonly ToolCall[], state: "running" | "waiting"): string[] {
  const call = calls.at(-1);
  if (!call) return [];
  const words = [toolVerb(call.tool, state), callSubject(call)].filter(Boolean).join(" ");
  const more = calls.length > 1 ? ` and ${calls.length - 1} more` : "";
  return [words.charAt(0).toLowerCase() + words.slice(1) + more];
}

export interface WorkWords {
  /** Empty when nothing but failed steps can be told. */
  words: string;
  /** Such as "1 failed", or empty when nothing did. */
  failed: string;
}

/**
  What the steps did, in the order they first did it, then what those in `waiting` want to do:
  "Ran 2 commands, wants to edit a.ts". What still runs is said only when there is nothing else.
  A failed command counts among those that ran, and other failed steps only as failed.
*/
export function workWords(
  steps: readonly StepRow[],
  waiting: ReadonlySet<string> = nothingWaits,
): WorkWords {
  const open = callsOf(steps).filter((call) => call.status === "running");
  const done = new Map<string, Set<string>>();
  let failures = 0;
  const note = (what: string, name: string) =>
    done.set(what, (done.get(what) ?? new Set()).add(name));
  for (const call of callsOf(steps)) {
    const { tool, status, id } = call;
    if (status === "running") continue;
    if (hasFailed(call)) failures++;
    if (endedWords[status]) note(status, id);
    else if (status === "failed" && tool.kind !== "command") continue;
    else if (tool.kind === "edit") for (const { path } of tool.changes) note("edit", path);
    else if (tool.kind === "read") note("read", tool.path);
    else if (tool.kind === "other") {
      note("other", id);
      note("names", tool.name);
    } else note(tool.kind, id);
  }
  const names = done.get("names");
  const parts = [...done].flatMap(([what, { size }]) => {
    switch (what) {
      case "command":
        return counted(size, "ran a command", "ran # commands");
      case "edit":
        return counted(size, "edited a file", "edited # files");
      case "read":
        return counted(size, "read a file", "read # files");
      case "search":
        return counted(size, "searched once", "searched # times");
      case "fetch":
        return counted(size, "fetched a page", "fetched # pages");
      case "other":
        return names!.size === 1 ? `used ${[...names!][0]}` : `used ${count(size)} tools`;
      case "names":
        return [];
      default:
        return counted(size, `1 step ${what}`, `# steps ${what}`);
    }
  });
  parts.push(
    ...newest(
      open.filter((call) => waiting.has(call.id)),
      "waiting",
    ),
  );
  if (parts.length === 0 && failures === 0) parts.push(...newest(open, "running"));
  const words = parts.join(", ") || (failures ? "" : "thought");
  return {
    words: words.charAt(0).toUpperCase() + words.slice(1),
    failed: !failures
      ? ""
      : words
        ? `${count(failures)} failed`
        : counted(failures, "1 step failed", "# steps failed"),
  };
}

/** When a running step started, moved on by the time it waited for the person. */
export const workingSince = ({ time, waited = 0 }: ToolCall) => time + waited;

export interface Activity {
  verb: string;
  subject: string;
  /** How many other steps run beside it. */
  others: number;
  /**
   * When the step started, in milliseconds since the epoch, moved on by the time it waited. Absent
   * while the agent thinks.
   */
  start?: number;
}

/** The step that runs now and is not in `waiting`, or null when none does. */
export function activityOf(
  steps: readonly StepRow[],
  waiting: ReadonlySet<string> = nothingWaits,
): Activity | null {
  const running = callsOf(steps).filter(
    (call) => call.status === "running" && !waiting.has(call.id),
  );
  const call = running.at(-1);
  if (call) {
    const { tool } = call;
    const verb = toolVerb(tool, "running");
    const subject = callSubject(call);
    return { verb, subject, others: running.length - 1, start: workingSince(call) };
  }
  const last = steps.at(-1);
  const item = last && itemsOf(last).at(-1);
  return item?.kind === "thinking" && item.streaming
    ? { verb: "Thinking", subject: "", others: 0 }
    : null;
}

/** Whether opening the line would show more than it says. */
export const hasMore = (steps: readonly StepRow[]) =>
  steps.flatMap(itemsOf).some((item) => item.kind !== "thinking" || item.text.trim() !== "");
