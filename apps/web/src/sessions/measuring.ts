import {
  AppRecord,
  recordFeature,
  type AppOperation,
  type AppWork,
  type Params,
} from "@whaleshark/protocol";
import type { RequestOutcome, ServerState } from "../desktop";

type Ending = Parameters<AppWork["end"]>[0];

const failures = {
  not_connected: "connection_lost",
  connection_lost: "connection_lost",
  timeout: "timeout",
  invalid: "app_failed",
} as const;

export function endingOf(outcome: RequestOutcome): Ending {
  if (outcome.outcome === "result") return {};
  return { error: outcome.outcome === "error" ? outcome.code : failures[outcome.reason] };
}

/** Measures what the person waits for, and gives it to the server that keeps the record of it. */
export function createMeasuring(
  current: () => ServerState,
  add: (params: Params<"record.add">) => Promise<RequestOutcome>,
) {
  const isTaken = () => {
    const state = current();
    return state.state === "connected" && state.features.includes(recordFeature);
  };
  const handOver = () =>
    void record.handOver(async (params) => {
      if (!isTaken()) return false;
      const outcome = await add(params);
      return outcome.outcome !== "failure" || outcome.reason === "timeout";
    });
  const record = new AppRecord({ ended: handOver });
  return {
    /** Undefined when the server takes no such measures. */
    start: (operation: AppOperation, session: string) =>
      isTaken() ? record.start(operation, { session }) : undefined,
    handOver,
  };
}
