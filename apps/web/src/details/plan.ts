import type { TimelineItem } from "../timeline/model";

export type PlanStepStatus = "pending" | "in_progress" | "completed";

export interface PlanStep {
  text: string;
  status: PlanStepStatus;
}

export type Plan = { kind: "steps"; steps: readonly PlanStep[] } | { kind: "unreadable" };

const stepStatuses: readonly string[] = ["pending", "in_progress", "completed"];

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
    if (typeof content !== "string" || typeof status !== "string") return null;
    if (!stepStatuses.includes(status)) return null;
    steps.push({ text: content, status: status as PlanStepStatus });
  }
  return steps;
}

/**
  The to-do list the agent wrote last, read from Claude Code's TodoWrite calls. Null when the
  conversation holds none.
*/
export function latestPlan(items: readonly TimelineItem[]): Plan | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind !== "tool" || item.tool.kind !== "other" || item.tool.name !== "TodoWrite")
      continue;
    if (item.status === "failed" || item.status === "declined") continue;
    const steps = item.tool.input === null ? null : readSteps(item.tool.input);
    return steps ? { kind: "steps", steps } : { kind: "unreadable" };
  }
  return null;
}
