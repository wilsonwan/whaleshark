import type { ScheduleRun } from "@whaleshark/protocol";
import { agoText, states } from "../sessions";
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
  tone: "working" | "failed" | "quiet";
}

/** What came of the last run, in a few words. `working` says that its session still works. */
export function lastResult(
  last: NonNullable<Row["data"]["lastRun"]>,
  now: number,
  working: boolean,
): LastResult {
  const { outcome, at } = last;
  if (outcome === "starting") return { text: "Starting", tone: "working" };
  if (working) return { text: "Working", tone: "working" };
  if (outcome === "failed") return { text: "Last run failed", tone: "failed" };
  const word = outcome === "started" || outcome === "sent" ? "Done" : outcomes[outcome][0];
  return {
    text: `${word} ${agoText(at, now)}`,
    tone: outcome === "missed" ? "failed" : "quiet",
  };
}
