import type { PlacedRow } from "./card-places";
import { rowKey } from "./keep-rows";
import type { TimelineItem, ToolCall } from "./model";
import { type ReaderRow, readerRows, type RequestRow } from "./reader";
import { placeOf } from "./row-groups";
import { beginsTurn, endsTurn } from "./thread-notes";
import { isStep, itemsOf, type StepRow } from "./work";

/** What failed for good in one turn, told in place of its hidden steps. */
export interface FailureRow {
  kind: "failures";
  words: string;
  steps: readonly StepRow[];
}

const isLine = (row: ReaderRow | RequestRow | undefined) =>
  row?.kind === "files" ||
  (row?.kind === "entry" &&
    ["tool", "thinking", "request", "subagent", "compaction"].includes(row.item.kind));

/** The rows without the steps, each as if they had never been there. */
export function withoutSteps(
  rows: ReadonlyArray<ReaderRow | RequestRow>,
): Array<ReaderRow | RequestRow> {
  const kept: Array<ReaderRow | RequestRow> = [];
  let isJoined = true;
  for (const row of rows) {
    const step = isStep(row) ? row : null;
    if (step) {
      isJoined &&= step.tight;
      continue;
    }
    const isLoose = row.kind === "entry" && row.tight && !(isJoined && isLine(kept.at(-1)));
    kept.push(isLoose ? { ...row, tight: false } : row);
    isJoined = true;
  }
  return kept;
}

const lostTools: Readonly<Record<string, string>> = {
  mission_start_session: "A thread could not be started.",
  mission_follow_up: "A message did not reach its thread.",
  mission_suggest: "Threads could not be suggested.",
  mission_ask: "A question for you could not be shown.",
  mission_decide: "A decision could not be written down.",
  mission_remember: "The memory of the project could not be changed.",
};
const lostEdit = "A file could not be changed.";
const toolName = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${Object.keys(lostTools).join("|")})$`, "u");

function mattersOf({ tool }: ToolCall): { words: string; about: readonly string[] } | null {
  if (tool.kind === "edit") {
    const paths = new Set(tool.changes.map(({ path }) => `file:${path}`));
    return { words: lostEdit, about: paths.size ? [...paths] : ["file:"] };
  }
  const name = tool.kind === "other" && toolName.exec(tool.name)?.[1];
  return name ? { words: lostTools[name]!, about: [`tool:${name}`] } : null;
}

interface Failure {
  call: ToolCall;
  words: string;
}

function failuresIn(items: readonly TimelineItem[]): readonly Failure[] {
  const failures: Failure[] = [];
  const open = new Map<string, Failure[]>();
  for (const item of items) {
    if (item.kind !== "tool" || (item.status !== "failed" && item.status !== "done")) continue;
    const matters = mattersOf(item);
    if (!matters) continue;
    const failure = { call: item, words: matters.words };
    if (item.status === "failed") failures.push(failure);
    for (const about of matters.about) {
      const before = open.get(about) ?? [];
      open.set(about, item.status === "failed" ? [...before, failure] : before.slice(0, -1));
    }
  }
  const left = new Set([...open.values()].flat());
  return failures.filter((failure) => left.has(failure));
}

interface Turn {
  items: TimelineItem[];
  before: number;
  isOver: boolean;
}

function turnsOf(items: readonly TimelineItem[], isLastOver: boolean): readonly Turn[] {
  const turns: Turn[] = [];
  let turn: Turn | undefined;
  const close = (before: number) => {
    if (turn) Object.assign(turn, { before, isOver: true });
    turn = undefined;
  };
  for (const item of items) {
    if (beginsTurn(item)) close(item.seq);
    if (endsTurn(item)) {
      close(item.kind === "turn-end" ? item.seq + 1 : item.seq);
      continue;
    }
    if (!turn) turns.push((turn = { items: [], before: Infinity, isOver: isLastOver }));
    turn.items.push(item);
  }
  return turns;
}

const isSameStep = (a: StepRow, b: StepRow) => {
  const [one, other] = [itemsOf(a), itemsOf(b)];
  return one.length === other.length && one.every((item, index) => item === other[index]);
};

const isSame = (a: FailureRow, b: FailureRow) =>
  a.words === b.words &&
  a.steps.length === b.steps.length &&
  a.steps.every((step, index) => isSameStep(step, b.steps[index]!));

function rowOf(failures: readonly Failure[]): FailureRow {
  const calls = failures.map(({ call }) => call);
  return {
    kind: "failures",
    words: [...new Set(failures.map(({ words }) => words))].join(" "),
    steps: readerRows(calls, "Full", false).filter((row): row is StepRow => row.kind !== "changes"),
  };
}

export interface FailureFacts {
  /** Whether the agent works or waits. */
  active: boolean;
  /** Whether there are messages after the items. */
  hasNewer: boolean;
  /** The first sequence number outside the folded days. */
  foldedBefore?: number | undefined;
}

/**
 * Puts a line after each turn that is over and in which something failed for good. When news of
 * several turns is one row, their lines stand after the last of these turns.
 */
export function withFailures(
  rows: readonly PlacedRow[],
  items: readonly TimelineItem[],
  { active, hasNewer, foldedBefore = -Infinity }: FailureFacts,
  before: readonly PlacedRow[] = [],
): readonly PlacedRow[] {
  const turns = turnsOf(items, !active && !hasNewer);
  const turnOf = new Map(turns.flatMap((turn) => turn.items.map(({ id }) => [id, turn] as const)));
  const lastOf = new Map<Turn, Turn>();
  for (const row of rows) {
    if (row.kind !== "news") continue;
    const told = row.rows.flatMap((inner) => {
      const turn = inner.kind === "entry" && turnOf.get(inner.item.id);
      return turn ? [turn] : [];
    });
    for (const turn of told) lastOf.set(turn, told.at(-1)!);
  }
  const known = new Map(
    before.flatMap((row) => (row.kind === "failures" ? [[rowKey(row), row]] : [])),
  );
  const lines = new Map<number, FailureRow[]>();
  for (const turn of turns) {
    if (turn.before <= foldedBefore) continue;
    const failures = turn.isOver ? failuresIn(turn.items) : [];
    const last = lastOf.get(turn) ?? turn;
    if (!failures.length || (hasNewer && last === turns.at(-1) && last.before === Infinity))
      continue;
    const next = rows.findIndex((row) => (placeOf(row) ?? -Infinity) >= last.before);
    const at = next < 0 ? rows.length : next;
    const row = rowOf(failures);
    const held = known.get(rowKey(row));
    lines.set(at, [...(lines.get(at) ?? []), held && isSame(held, row) ? held : row]);
  }
  if (!lines.size) return rows;
  return [...rows, null].flatMap((row, index) => [
    ...(lines.get(index) ?? []),
    ...(row ? [row] : []),
  ]);
}

/** The places of the steps, which are not on the page while they are hidden. */
export const placesOfSteps = (items: readonly TimelineItem[]): ReadonlySet<number> =>
  new Set(
    readerRows(items, "Full", true)
      .filter(isStep)
      .flatMap(itemsOf)
      .map(({ seq }) => seq),
  );
