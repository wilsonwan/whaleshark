import { createContext, useContext, useMemo } from "react";
import type { ApprovalSubject } from "../requests";
import type { TimelineItem, ToolCall } from "./model";

const none: ReadonlySet<string> = new Set();
const WaitingContext = createContext(none);

export const WaitingStepsProvider = WaitingContext.Provider;

/** The ids of the steps that wait for an answer. */
export const useWaitingSteps = () => useContext(WaitingContext);

function alike({ tool }: ToolCall, subject: ApprovalSubject) {
  if (subject.kind === "tool") return tool.kind !== "command" && tool.kind !== "edit";
  return tool.kind === subject.kind;
}

function same({ tool }: ToolCall, subject: ApprovalSubject) {
  if (subject.kind === "command")
    return tool.kind === "command" && tool.command.trim() === subject.command.trim();
  if (subject.kind === "tool") return tool.kind === "other" && tool.name === subject.name;
  const paths = new Set(subject.changes.map((change) => change.path));
  return tool.kind === "edit" && tool.changes.some((change) => paths.has(change.path));
}

/**
  The steps that an open approval is about. A request does not name its step, so it is the running
  one with the same subject, or the only running one of the same kind.
*/
export function waitingSteps(items: readonly TimelineItem[]): ReadonlySet<string> {
  const running = items.filter(
    (item): item is ToolCall => item.kind === "tool" && item.status === "running",
  );
  if (running.length === 0) return none;
  const waiting = new Set<string>();
  for (const item of items) {
    if (
      item.kind !== "request" ||
      item.background ||
      item.outcome !== "open" ||
      item.details.kind !== "approval"
    )
      continue;
    const { subject } = item.details;
    const left = running.filter((call) => !waiting.has(call.id) && alike(call, subject));
    const step =
      left.findLast((call) => same(call, subject)) ?? (left.length === 1 ? left[0] : undefined);
    if (step) waiting.add(step.id);
  }
  return waiting;
}

/** The steps of `items` that wait, as the same set until others do. */
export function useWaitingStepsOf(items: readonly TimelineItem[]): ReadonlySet<string> {
  const ids = JSON.stringify([...waitingSteps(items)]);
  return useMemo(() => new Set(JSON.parse(ids) as string[]), [ids]);
}
