import { CSPProvider } from "@base-ui/react/csp-provider";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { useGlobalShortcuts } from "./commands/keyboard";
import { dropMissingDrafts } from "./composer/drafts";
import { startupDesktop, type Desktop } from "./desktop/desktop";
import { dropMissingCommitDrafts } from "./git/drafts";
import { GitProvider, type GitSource } from "./git/source";
import { dropMissingViews } from "./history/history";
import { useMouseHistoryButtons } from "./history/mouse";
import { setCommandMachines } from "./machines/current";
import { MachinesProvider } from "./machines/context";
import { reopenRemembered } from "./machines/memory";
import { createMachinesStore } from "./machines/store";
import { CommandPalette } from "./palette/CommandPalette";
import { abandonStart } from "./new-session/start";
import { AddProjectDialog } from "./projects/AddProjectDialog";
import { setCommandSource } from "./sessions/current";
import { SourceProvider, type SessionSource } from "./sessions/data";
import { SettingsWindow } from "./settings/SettingsWindow";
import { Shell } from "./shell/Shell";
import { TooltipProvider } from "./ui/Tooltip";

/**
  Drops from the history the views of sessions the source no longer has, and the drafts of
  their composers. A source with no data, as after a change of machine, has no sessions, so
  every view of one goes. Its drafts stay until it has data to judge them by.
*/
function useDropMissing(source: SessionSource) {
  useEffect(() => {
    const drop = () => {
      const state = source.getState();
      const ids = new Set(state?.sessions.map((session) => session.id));
      const exists = (id: string) => ids.has(id);
      dropMissingViews(exists);
      if (!state) return;
      dropMissingDrafts(exists);
      dropMissingCommitDrafts(exists);
    };
    drop();
    return source.subscribe(drop);
  }, [source]);
}

/** Brings back the conversation last open on a machine once it is chosen again. */
function useReopenConversation(source: SessionSource) {
  useEffect(() => source.subscribeConnection(() => reopenRemembered(source)), [source]);
}

export function App({
  desktop = startupDesktop,
  source,
  git,
}: {
  desktop?: Desktop;
  source: SessionSource;
  git: GitSource;
}) {
  useGlobalShortcuts();
  useMouseHistoryButtons();
  useDropMissing(source);
  useReopenConversation(source);
  // Machines belong to the desktop app's server. With sample data there are none.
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
    // The content security policy allows no inline style elements. style.css holds their rules.
    <CSPProvider disableStyleElements>
      <SourceProvider source={source}>
        <MachinesProvider store={machines}>
          <GitProvider source={git}>
            <TooltipProvider>
              <Shell desktopWindow={desktop.window} />
              <CommandPalette />
              <SettingsWindow />
              <AddProjectDialog />
            </TooltipProvider>
          </GitProvider>
        </MachinesProvider>
      </SourceProvider>
    </CSPProvider>
  );
}
