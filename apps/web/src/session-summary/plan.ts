import type { PlanStep } from "../sessions";
import type { TimelineItem } from "../timeline";

export type Plan = { kind: "steps"; steps: readonly PlanStep[] } | { kind: "unreadable" };

const stepStates: Readonly<Record<string, PlanStep["state"]>> = {
  pending: "todo",
  in_progress: "doing",
  completed: "done",
};

function readSteps(input: string): PlanStep[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || !("todos" in parsed)) return null;
  const { todos } = parsed;
  if (!Array.isArray(todos)) return null;
  const steps: PlanStep[] = [];
  for (const todo of todos as unknown[]) {
    if (typeof todo !== "object" || todo === null) return null;
    const { content, status } = todo as { content?: unknown; status?: unknown };
    const state = typeof status === "string" ? stepStates[status] : undefined;
    if (typeof content !== "string" || state === undefined) return null;
    steps.push({ text: content, state });
  }
  return steps;
}

/**
  The to-do list the agent wrote last, read from Claude Code's TodoWrite calls, for a server that
  does not send the session's plan. Null when the conversation holds none.
*/
export function latestPlan(items: readonly TimelineItem[]): Plan | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "agent-switch") return null;
    if (item.kind !== "tool" || item.tool.kind !== "other" || item.tool.name !== "TodoWrite")
      continue;
    if (item.status !== "done") continue;
    const steps = item.tool.input === null ? null : readSteps(item.tool.input);
    return steps ? { kind: "steps", steps } : { kind: "unreadable" };
  }
  return null;
}
