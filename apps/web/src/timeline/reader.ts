import type { SavedSettingValue } from "@whaleshark/protocol";
import {
  startsTurn,
  type ThreadsItem,
  type TimelineItem,
  type ToolCall,
  type UserMessage,
} from "./model";
import { beginsTurn, endsTurn } from "./thread-notes";
import { isWorkItem } from "./work";
import type { ThreadNote } from "../missions";
import type { EditCall } from "./EditCards";
import type { RowMark } from "./marks";
import type { ModelList } from "../new-session/models";

export type Mode = SavedSettingValue<"reader.mode">;
export type FileCall = ToolCall & { tool: Extract<ToolCall["tool"], { kind: "read" | "edit" }> };
export type ReaderRow =
  | {
      kind: "entry";
      item: TimelineItem;
      tight: boolean;
      divider?: string;
      /** Whether it is the last part of an answer. */
      closing?: boolean;
      mark?: RowMark;
      /** The threads that the message is about. */
      above?: readonly ThreadNote[];
      /** The threads that were started with the message. */
      below?: readonly ThreadNote[];
      /** The cards with suggested threads that stand after those. */
      suggested?: readonly ThreadsItem[];
    }
  | { kind: "files"; calls: FileCall[]; tight: boolean }
  | { kind: "changes"; edits: EditCall[] };
export type RequestRow = { kind: "request"; seq: number; item?: TimelineItem };

/** What a model and a thinking level are called, when the agent's list of models is known. */
export interface TurnNames {
  model(id: string): string | undefined;
  level(model: string | null, level: string | null): string | undefined;
}

const noNames: TurnNames = { model: () => undefined, level: () => undefined };

/** The names in a listed set of models. A level not chosen is the model's default level. */
export function turnNames(list: ModelList): TurnNames {
  const find = (id: string | null) =>
    list.status === "listed" ? list.models.find((model) => model.id === id) : undefined;
  return {
    model: (id) => find(id)?.name,
    level(id, level) {
      const model = find(id);
      const chosen = level ?? model?.defaultLevel;
      return model?.levels.find((entry) => entry.id === chosen)?.name;
    },
  };
}

function divider(before: UserMessage["turn"], after: UserMessage["turn"], names: TurnNames) {
  if (!before || !after || (before.model === after.model && before.effort === after.effort)) return;
  const effort = after.effort;
  return [
    after.model === null ? "Default model" : (names.model(after.model) ?? after.model),
    names.level(after.model, effort) ??
      (effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : "Default effort"),
  ].join(" · ");
}

const noQuestions: ReadonlySet<number> = new Set();
const progressLine = /^[a-z]+ing (?:an?|the|this|that|our|your) [^.!?\r\n]+$/iu;

function followsProgress(items: readonly TimelineItem[], index: number, message: UserMessage) {
  const before = items[index - 2];
  const update = items[index - 1];
  const after = items[index + 1];
  return (
    before !== undefined &&
    isWorkItem(before) &&
    update?.kind === "agent" &&
    after !== undefined &&
    isWorkItem(after) &&
    progressLine.test(update.text.trim()) &&
    !/[?？؟]$/u.test(message.text.trimEnd())
  );
}

/** Sequences of questions in the part of the history that predates turn markers. */
export function importedQuestions(
  items: readonly TimelineItem[],
  created = 0,
  hasOlder = false,
): ReadonlySet<number> {
  const first = items.find(
    (item) => beginsTurn(item) || (hasOlder && item.kind === "user" && item.time >= created),
  );
  if (first?.kind === "user" && first.turn && first.time < created) return noQuestions;
  const questions = new Set<number>();
  for (const [index, item] of items.entries()) {
    if (item === first) break;
    if (item.kind === "user" && !followsProgress(items, index, item)) questions.add(item.seq);
  }
  return questions;
}

export function opensMinimalTurn(item: TimelineItem | undefined, questions: ReadonlySet<number>) {
  return beginsTurn(item) || (item?.kind === "user" && questions.has(item.seq));
}

function closingAnswers(
  items: readonly TimelineItem[],
  mode: Mode,
  active: boolean,
  rested: number,
  questions: ReadonlySet<number>,
) {
  const minimal = mode === "Minimal";
  const closing = new Set<TimelineItem>();
  let answer: TimelineItem | undefined;
  for (const item of items) {
    if (minimal ? opensMinimalTurn(item, questions) || endsTurn(item) : item.kind === "user") {
      if (answer) closing.add(answer);
      answer = undefined;
    }
    if (item.kind === "agent") answer = item;
    if (minimal && (item.kind === "tool" || item.kind === "thinking" || item.kind === "user"))
      answer = undefined;
  }
  if (answer && (!active || (minimal && answer.seq <= rested))) closing.add(answer);
  return closing;
}

export function readerRows(
  items: readonly TimelineItem[],
  mode: Mode,
  active: boolean,
  names: TurnNames = noNames,
  revealed?: string,
  rested = -1,
  questions = mode === "Minimal" ? importedQuestions(items) : noQuestions,
) {
  const rows: ReaderRow[] = [];
  const closing = closingAnswers(items, mode, active, rested, questions);
  let previous: UserMessage["turn"];
  let lastModel: string | null = null;
  let tight = false;
  let edits: EditCall[] = [];
  function finish() {
    if (edits.length) rows.push({ kind: "changes", edits });
    edits = [];
    tight = false;
  }
  for (const item of items) {
    let label: string | undefined;
    if (startsTurn(item) || item.kind === "agent-switch" || item.kind === "session-move") {
      finish();
      if (item.kind === "user") {
        label = divider(previous, item.turn, names);
        previous = item.turn;
      } else if (item.kind === "agent-switch" || item.kind === "session-move") {
        previous = undefined;
        lastModel = null;
      }
    }
    if (item.kind === "agent") {
      if (mode === "Minimal" && item.id !== revealed && !closing.has(item)) continue;
      if (!previous && lastModel && item.model && lastModel !== item.model) label = item.model;
      if (item.model) lastModel = item.model;
    }
    if (mode === "Minimal" && isWorkItem(item)) continue;
    if (item.kind === "tool" && (item.tool.kind === "edit" || item.tool.kind === "read")) {
      if (item.tool.kind === "edit" && item.status === "done") edits.push(item as EditCall);
      const last = rows.at(-1);
      if (
        last?.kind === "files" &&
        last.calls[0]?.tool.kind === item.tool.kind &&
        last.calls[0].status === item.status
      ) {
        last.calls.push(item as FileCall);
      } else rows.push({ kind: "files", calls: [item as FileCall], tight });
      tight = true;
      continue;
    }
    const line =
      item.kind === "tool" ||
      item.kind === "thinking" ||
      item.kind === "request" ||
      item.kind === "subagent" ||
      item.kind === "compaction";
    rows.push({
      kind: "entry",
      item,
      tight: tight && line,
      divider: label,
      ...(closing.has(item) && { closing: true }),
    });
    tight = line;
    if (item.kind === "turn-end") finish();
  }
  if (!active) finish();
  return rows;
}

function placeOf(row: ReaderRow) {
  if (row.kind === "entry") return row.item.seq;
  return row.kind === "files" ? row.calls[0]!.seq : row.edits.at(-1)!.seq;
}

/**
  The rows with the open request placed at `seq` as a row of its own, in place of its line. It has
  its place also while the conversation does not hold its item.
*/
export function withRequest(
  rows: readonly ReaderRow[],
  seq: number | undefined,
): Array<ReaderRow | RequestRow> {
  if (seq === undefined) return [...rows];
  const at = rows.findIndex((row) => row.kind === "entry" && row.item.seq === seq);
  const held = rows[at];
  const next = held ? at : rows.findIndex((row) => placeOf(row) > seq);
  const start = next === -1 ? rows.length : next;
  const [after, ...rest] = rows.slice(held ? start + 1 : start);
  return [
    ...rows.slice(0, start),
    { kind: "request", seq, ...(held?.kind === "entry" && { item: held.item }) },
    ...(after ? [after.kind === "changes" ? after : { ...after, tight: false }] : []),
    ...rest,
  ];
}

export function checkName(command: string) {
  const match =
    /^(?:(?:pnpm|npm|yarn|bun|npx)\s+(?:(?:run|exec)\s+)?)?(test(?::[\w-]+)?|vitest|jest|pytest|vp test|lint|eslint|oxlint|vp lint)(?:\s|$)/.exec(
      command.trim(),
    );
  if (!match || /[;&|\n]/.test(command) || /^test(?:\s|$)/.test(command.trim())) return;
  return match[1]!.includes("lint") ? "Lint" : "Test";
}
