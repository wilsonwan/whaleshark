import { parseVersion } from "@whaleshark/protocol";

const updateStates = ["download", "wait", "install", "check", "undo"] as const;
const updateOutcomes = ["done", "failed", "cancelled", "undone"] as const;

/** An update that a computer has taken over. */
export interface RunningUpdate {
  id: string;
  /** `itself` when no person pressed Update. */
  by: "person" | "itself";
  state: (typeof updateStates)[number];
  version: string;
}

/** How the last update that a computer took over ended. */
export interface UpdateResult {
  /** `undone` is a version that a person went back from. */
  outcome: (typeof updateOutcomes)[number];
  version: string;
  /** What went wrong, for a person. Empty when nothing did. */
  problem: string;
}

/** Reads the value of a probe's `update` line: null for `none`, undefined when it makes no sense. */
export function parseRunningUpdate(value: string): RunningUpdate | null | undefined {
  if (value === "none") return null;
  const [id = "", by, state, version = "", ...rest] = value.split(" ");
  const known = updateStates.find((one) => one === state);
  if (
    !/^[a-f0-9]{12}$/.test(id) ||
    (by !== "person" && by !== "itself") ||
    known === undefined ||
    !parseVersion(version) ||
    rest.length > 0
  )
    return undefined;
  return { id, by, state: known, version };
}

/** Reads the value of a probe's `result` line: null for `none`, undefined when it makes no sense. */
export function parseUpdateResult(value: string): UpdateResult | null | undefined {
  if (value === "none") return null;
  const [outcome, version = "", ...problem] = value.split(" ");
  const known = updateOutcomes.find((one) => one === outcome);
  if (known === undefined || !parseVersion(version)) return undefined;
  return { outcome: known, version, problem: problem.join(" ").trim() };
}
