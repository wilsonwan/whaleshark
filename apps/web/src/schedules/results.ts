import type { ScheduleRun } from "@whaleshark/protocol";
import { agoText, states, type RunState, type Session } from "../sessions";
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

function lastSessionState(last: Row["data"]["lastRun"], latest?: Session) {
  if (last?.outcome === "started" && latest && latest.created >= last.at) return latest.state;
}

export function failed(last: Row["data"]["lastRun"], latest?: Session) {
  return last?.outcome === "failed" || lastSessionState(last, latest) === "error";
}

/** What came of the last run, in a few words. `run` says how its session stands. */
export function lastResult(
  last: NonNullable<Row["data"]["lastRun"]>,
  now: number,
  run: RunState | undefined,
  latest?: Session,
): LastResult {
  const { outcome, at } = last;
  if (run === "needs-you") return { text: states[run][1], tone: "asks" };
  if (outcome === "starting") return { text: "Starting", tone: "working" };
  if (run === "working") return { text: "Working", tone: "working" };
  if (failed(last, latest)) return { text: "Last run failed", tone: "failed" };
  let word = outcomes[outcome][0];
  if (lastSessionState(last, latest) === "stopped") word = states.stopped[1];
  else if (outcome === "started" || outcome === "sent") word = "Done";
  return {
    text: `${word} ${agoText(at, now)}`,
    tone: outcome === "missed" ? "failed" : "quiet",
  };
}
