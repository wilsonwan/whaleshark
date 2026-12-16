import { useSyncExternalStore } from "react";
import type { Session } from "../sessions/model";

const dismissed = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

const turnMark = (session: Session) => `${session.lastActivity}\n${session.suggestion ?? ""}`;

/** The session's suggested next prompt, while it waits for one and the user has not dismissed it. */
export function predictionOf(session: Session): string | undefined {
  const { suggestion } = session;
  if (!suggestion || session.state === "working" || session.state === "needs-you" || session.hold)
    return undefined;
  return dismissed.get(session.id) === turnMark(session) ? undefined : suggestion;
}

/** Hides the session's suggestion until it suggests again after another turn. */
export function dismissPrediction(session: Session): void {
  dismissed.set(session.id, turnMark(session));
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePredictionDismissals(): number {
  return useSyncExternalStore(subscribe, () => version);
}
