import { useEffect } from "react";
import { type DesktopLinux, localMachine } from "../desktop";
import { currentView, getHistory, showView } from "../history/history";
import type { SessionSource } from "../sessions";
import { finishGettingStarted, gettingStartedDone } from "./progress";

export type StartDecision = "wait" | "show" | "finished";

/**
 * Whether Getting started shows at this start: someone with a project never sees it, and it shows
 * once the server on this computer is known to hold no project, not to be installed or not to run.
 * Sample data decides nothing.
 */
export function startDecision(source: SessionSource, canChooseServer = false): StartDecision {
  const state = source.getState();
  if (state && state.projects.length > 0) return "finished";
  const status = (source.forMachine?.(localMachine) ?? source).getConnection();
  if (status.source !== "server") return "wait";
  const { state: server } = status;
  if (canChooseServer && (server.state === "unavailable" || server.state === "incompatible"))
    return "show";
  if (server.state === "not-installed" || server.state === "not-running") return "show";
  if (server.state === "connected" && status.live && state) return "show";
  return "wait";
}

/** Shows how Linux is being put on this computer, when the app starts in the middle of that. */
export function useLinuxSetupGate(linux: DesktopLinux | undefined) {
  useEffect(() => {
    let active = true;
    void linux?.state().then(({ setup }) => {
      if (active && setup && currentView(getHistory()).kind === "new") showView({ kind: "start" });
    });
    return () => {
      active = false;
    };
  }, [linux]);
}

/** Opens Getting started on a first start, or marks it finished for someone who has projects. */
export function useStartGate(source: SessionSource, canChooseServer = false) {
  useEffect(() => {
    if (gettingStartedDone()) return;
    let decided = false;
    const decide = () => {
      if (decided || gettingStartedDone()) return;
      const decision = startDecision(source, canChooseServer);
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
  }, [source, canChooseServer]);
}
