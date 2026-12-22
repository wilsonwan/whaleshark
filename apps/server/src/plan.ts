import { maxPlanStepLength, maxPlanSteps, type PlanStep } from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { cutString } from "./item-size.ts";

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const states: Readonly<Record<string, PlanStep["state"]>> = {
  pending: "todo",
  in_progress: "doing",
  inProgress: "doing",
  completed: "done",
};

const oneLine = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();

function readSteps(list: unknown, textField: string): PlanStep[] | null {
  if (!Array.isArray(list)) return null;
  const steps: PlanStep[] = [];
  for (const entry of list) {
    if (!isFields(entry)) return null;
    if (entry.status === "cancelled") continue;
    const text = entry[textField];
    const state = typeof entry.status === "string" ? states[entry.status] : undefined;
    if (typeof text !== "string" || state === undefined) return null;
    if (oneLine(text)) steps.push({ text, state });
  }
  return steps;
}

/**
  Keeps the first `maxPlanSteps` steps, each scrubbed, put on one line and cut to
  `maxPlanStepLength` characters, so that a plan always fits the session's entry in the directory.
*/
export function boundedPlan(
  steps: readonly PlanStep[],
  scrub: (text: string) => string,
): PlanStep[] {
  return steps.slice(0, maxPlanSteps).map((step) => ({
    text: cutString(oneLine(scrub(step.text)), maxPlanStepLength),
    state: step.state,
  }));
}

function planEvent(steps: PlanStep[] | null): AdapterEvent | null {
  return steps === null ? null : { type: "plan", steps };
}

/** An ACP `plan` update, whose entries carry `content` and `status`. Null when it cannot be read. */
export function acpPlan(update: Fields): AdapterEvent | null {
  return planEvent(readSteps(update.entries, "content"));
}

/** The params of Codex's `turn/plan/updated`, whose steps carry `step` and `status`. */
export function codexPlan(params: unknown): AdapterEvent | null {
  return isFields(params) ? planEvent(readSteps(params.plan, "step")) : null;
}

/**
  The input of an older Claude Code's TodoWrite call or of OpenCode's experimental todowrite call,
  whose todos carry `content` and `status`. Cancelled todos are left out.
*/
export function todoWritePlan(input: unknown): AdapterEvent | null {
  return isFields(input) ? planEvent(readSteps(input.todos, "content")) : null;
}
