import { TerminalProvider } from "./terminals/context";
import type { TerminalSource } from "./terminals/source";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { useGlobalShortcuts } from "./commands/keyboard";
import { dropMissingDrafts, machineOf } from "./composer/drafts";
import { SetupProvider } from "./connection/ServerSetup";
import { startupDesktop, type Desktop } from "./desktop/desktop";
import { dropMissingCommitDrafts } from "./git/drafts";
import { FilesProvider } from "./files/context";
import type { FilesSource } from "./files/source";
import { GitProvider, type GitSource } from "./git/source";
import { dropMissingViews, getHistory, subscribeHistory } from "./history/history";
import { useMouseHistoryButtons } from "./history/mouse";
import { setCommandMachines } from "./machines/current";
import { PromptDialog } from "./machines/PromptDialog";
import { MachinesProvider } from "./machines/context";
import { keepConversations } from "./machines/memory";
import { createMachinesStore } from "./machines/store";
import { Notifications } from "./notifications/Notifications";
import { CommandPalette } from "./palette/CommandPalette";
import { abandonStart } from "./new-session/start";
import { AddProjectDialog } from "./projects/AddProjectDialog";
import { setCommandSource } from "./sessions/current";
import { SourceProvider, type SessionSource } from "./sessions/data";
import { SettingsWindow } from "./settings/SettingsWindow";
import { CleanupOverlay } from "./worktrees/CleanupDialog";
import { Shell } from "./shell/Shell";
import { TooltipProvider } from "./ui/Tooltip";

function useDropMissing(source: SessionSource) {
  useEffect(() => {
    const sessionsOf = new Map<string, ReadonlySet<string>>();
    const drop = () => {
      const state = source.getState();
      const ids = new Set(state?.sessions.map((session) => session.id));
      dropMissingViews((id) => ids.has(id));
      if (!state) return;
      const status = source.getConnection();
      if (status.source === "server" && status.state.machine === null) return;
      sessionsOf.set(machineOf(status), ids);
      const exists = (id: string) => [...sessionsOf.values()].some((known) => known.has(id));
      dropMissingDrafts(machineOf(status), ids);
      dropMissingCommitDrafts(exists);
    };
    drop();
    return source.subscribe(drop);
  }, [source]);
}

function useRetainHistory(source: SessionSource) {
  useEffect(() => {
    const retain = () => {
      const ids = getHistory().views.flatMap((view) => (view.kind === "session" ? [view.id] : []));
      source.retain([...new Set(ids)]);
    };
    retain();
    return subscribeHistory(retain);
  }, [source]);
}

export function App({
  desktop = startupDesktop,
  source,
  git,
  files,
  terminals,
}: {
  desktop?: Desktop;
  source: SessionSource;
  git: GitSource;
  files?: FilesSource;
  terminals?: TerminalSource;
}) {
  useGlobalShortcuts();
  useMouseHistoryButtons();
  useDropMissing(source);
  useRetainHistory(source);
  useEffect(() => keepConversations(source), [source]);
  const part = desktop.server ? desktop.machines : undefined;
  const machines = useMemo(() => (part ? createMachinesStore(part) : null), [part]);
  useEffect(() => machines?.start(), [machines]);
  useLayoutEffect(() => {
    setCommandSource(source);
    setCommandMachines(machines);
    return () => {
      setCommandSource(null);
      setCommandMachines(null);
      abandonStart();
    };
  }, [source, machines]);
  return (
    <CSPProvider disableStyleElements>
      <SourceProvider source={source}>
        <MachinesProvider store={machines}>
          <GitProvider source={git}>
            <TooltipProvider>
              <SetupProvider desktop={desktop}>
                <FilesProvider source={files}>
                  <TerminalProvider source={terminals}>
                    <Shell desktopWindow={desktop.window} pages={desktop.pages} />
                  </TerminalProvider>
                </FilesProvider>
                <CommandPalette />
                <CleanupOverlay />
                <SettingsWindow />
              </SetupProvider>
              <AddProjectDialog />
              {desktop.notifications && (
                <Notifications desktop={desktop.notifications} machines={machines} />
              )}
              {machines && desktop.prompts ? <PromptDialog prompts={desktop.prompts} /> : null}
            </TooltipProvider>
          </GitProvider>
        </MachinesProvider>
      </SourceProvider>
    </CSPProvider>
  );
}
