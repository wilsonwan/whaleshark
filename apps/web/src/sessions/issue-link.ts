import type { ForgeIssue } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import type { Session } from "./model";

type Issue = Pick<ForgeIssue, "number" | "state" | "stateReason">;
const listeners = new Set<() => void>();
const prefix = "whaleshark.sessionIssue.";
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function read(key: string) {
  try {
    return localStorage.getItem(prefix + key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    if (read(key) === value) return;
    localStorage.setItem(prefix + key, value);
  } catch {
    return;
  }
  for (const listener of listeners) listener();
}
export function rememberIssue(project: string, issue: Issue) {
  write(
    JSON.stringify([project, issue.number]),
    issue.state === "open" ? "open" : issue.stateReason === "completed" ? "completed" : "closed",
  );
}
export function linkIssue(project: string, session: string, number: number) {
  write(JSON.stringify([project, session]), String(number));
}
export function useIssueLink(session: Session) {
  const number = Number(
    useSyncExternalStore(subscribe, () => read(JSON.stringify([session.project, session.id]))),
  );
  const state = useSyncExternalStore(subscribe, () =>
    number ? read(JSON.stringify([session.project, number])) : null,
  );
  return number > 0 &&
    Number.isSafeInteger(number) &&
    (state === "open" || state === "completed" || state === "closed")
    ? { number, state }
    : null;
}
