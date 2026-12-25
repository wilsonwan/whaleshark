import type { ScheduleRun } from "@whaleshark/protocol";
import { agoText, states, type RunState } from "../sessions";
import type { Row } from "./source";

type Outcome = ScheduleRun["outcome"];
type State = keyof typeof states;

export const outcomes: Record<Outcome, readonly [string, State]> = {
  starting: ["Starting", "working"],
  started: ["Started", "done"],
  sent: ["Sent", "done"],
  "no-work": ["No work", "idle"],
  skipped: ["Skipped", "idle"],
  missed: ["Missed", "error"],
  failed: ["Failed", "error"],
  interrupted: ["Interrupted", "stopped"],
};

export interface LastResult {
  text: string;
  tone: "asks" | "working" | "failed" | "quiet";
}

/** What came of the last run, in a few words. `run` says how its session stands. */
export function lastResult(
  last: NonNullable<Row["data"]["lastRun"]>,
  now: number,
  run: RunState | undefined,
): LastResult {
  const { outcome, at } = last;
  if (run === "needs-you") return { text: states[run][1], tone: "asks" };
  if (outcome === "starting") return { text: "Starting", tone: "working" };
  if (run === "working") return { text: "Working", tone: "working" };
  if (outcome === "failed") return { text: "Last run failed", tone: "failed" };
  const word = outcome === "started" || outcome === "sent" ? "Done" : outcomes[outcome][0];
  return {
    text: `${word} ${agoText(at, now)}`,
    tone: outcome === "missed" ? "failed" : "quiet",
  };
}
