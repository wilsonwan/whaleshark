import { useEffect } from "react";
import { localMachine } from "../desktop/server";
import { currentView, getHistory, showView } from "../history/history";
import type { SessionSource } from "../sessions";
import { finishGettingStarted, gettingStartedDone } from "./progress";

export type StartDecision = "wait" | "show" | "finished";

/**
 * Whether Getting started shows at this start: someone with a project never sees it, and it shows
 * once the server on this computer is known to hold no project, not to be installed or not to run.
 * Sample data decides nothing.
 */
export function startDecision(source: SessionSource): StartDecision {
  const state = source.getState();
  if (state && state.projects.length > 0) return "finished";
  const status = (source.forMachine?.(localMachine) ?? source).getConnection();
  if (status.source !== "server") return "wait";
  const { state: server } = status;
  if (server.state === "not-installed" || server.state === "not-running") return "show";
  if (server.state === "connected" && status.live && state) return "show";
  return "wait";
}

/** Opens Getting started on a first start, or marks it finished for someone who has projects. */
export function useStartGate(source: SessionSource) {
  useEffect(() => {
    if (gettingStartedDone()) return;
    let decided = false;
    const decide = () => {
      if (decided) return;
      const decision = startDecision(source);
      if (decision === "wait") return;
      decided = true;
      if (decision === "finished") finishGettingStarted();
      else if (currentView(getHistory()).kind === "new") showView({ kind: "start" });
    };
    const stopState = source.subscribe(decide);
    const stopConnection = source.subscribeConnection(decide);
    decide();
    return () => {
      stopState();
      stopConnection();
    };
  }, [source]);
}
