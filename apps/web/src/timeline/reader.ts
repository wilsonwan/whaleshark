import type { TimelineItem, ToolCall, UserMessage } from "./model";
import type { EditCall } from "./EditCards";

export const modes = ["Minimal", "Balanced", "Full"] as const;
export type Mode = (typeof modes)[number];
export type FileCall = ToolCall & { tool: Extract<ToolCall["tool"], { kind: "read" | "edit" }> };
export type ReaderRow =
  | { kind: "entry"; item: TimelineItem; tight: boolean; divider?: string }
  | { kind: "files"; calls: FileCall[]; tight: boolean }
  | { kind: "changes"; edits: EditCall[] };

function divider(before: UserMessage["turn"], after: UserMessage["turn"]) {
  if (!before || !after || (before.model === after.model && before.effort === after.effort)) return;
  const effort = after.effort;
  return [
    after.model ?? "Default model",
    effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : "Default effort",
  ].join(" · ");
}

export function readerRows(items: readonly TimelineItem[], mode: Mode, active: boolean) {
  const rows: ReaderRow[] = [];
  let previous: UserMessage["turn"];
  let lastModel: string | null = null;
  let tight = false;
  let edits: EditCall[] = [];
  let lastAnswer: TimelineItem | undefined;
  const finalAnswers = new Set<TimelineItem>();
  for (const item of items) {
    if (item.kind === "user" || item.kind === "turn-end" || item.kind === "agent-switch") {
      if (lastAnswer) finalAnswers.add(lastAnswer);
      lastAnswer = undefined;
    }
    if (item.kind === "agent") lastAnswer = item;
    if (item.kind === "tool" || item.kind === "thinking") lastAnswer = undefined;
  }
  if (lastAnswer && !active) finalAnswers.add(lastAnswer);
  function finish() {
    if (edits.length) rows.push({ kind: "changes", edits });
    edits = [];
    tight = false;
  }
  for (const item of items) {
    let label: string | undefined;
    if (item.kind === "user" || item.kind === "agent-switch") {
      finish();
      if (item.kind === "user") {
        label = divider(previous, item.turn);
        previous = item.turn;
      } else {
        previous = undefined;
        lastModel = null;
      }
    }
    if (item.kind === "agent") {
      if (mode === "Minimal" && !finalAnswers.has(item)) continue;
      if (!previous && lastModel && item.model && lastModel !== item.model) label = item.model;
      if (item.model) lastModel = item.model;
    }
    if (mode === "Minimal" && (item.kind === "thinking" || item.kind === "tool")) continue;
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
    rows.push({ kind: "entry", item, tight: tight && line, divider: label });
    tight = line;
    if (item.kind === "turn-end") finish();
  }
  if (!active) finish();
  return rows;
}

export function checkName(command: string) {
  const match =
    /^(?:(?:pnpm|npm|yarn|bun|npx)\s+(?:(?:run|exec)\s+)?)?(test(?::[\w-]+)?|vitest|jest|pytest|vp test|lint|eslint|oxlint|vp lint)(?:\s|$)/.exec(
      command.trim(),
    );
  if (!match || /[;&|\n]/.test(command) || /^test(?:\s|$)/.test(command.trim())) return;
  return match[1]!.includes("lint") ? "Lint" : "Test";
}
