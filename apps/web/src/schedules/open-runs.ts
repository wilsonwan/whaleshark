import type { View } from "../history";
import { families, openRuns, runOf, useSourceState, type RunState } from "../sessions";

export const runWords: Record<RunState, string> = {
  "needs-you": "A run of an automation needs you",
  working: "A run of an automation works",
};

/** The run that asks for the most attention, and whether the view shows Automations or one of its runs. */
export function useOpenRuns(view: View) {
  const sessions = useSourceState()?.sessions;
  const tree = families(sessions);
  const session = view.kind === "session" ? tree.directory.get(view.id) : undefined;
  return {
    run: openRuns(sessions)[0],
    inOne: view.kind === "schedules" || (!!session && !!runOf(session, tree)),
  };
}
