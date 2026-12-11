import { CSPProvider } from "@base-ui/react/csp-provider";
import { useEffect, useLayoutEffect } from "react";
import { useGlobalShortcuts } from "./commands/keyboard";
import { dropMissingDrafts } from "./composer/drafts";
import { startupDesktop, type Desktop } from "./desktop/desktop";
import { dropMissingCommitDrafts } from "./git/drafts";
import { GitProvider, type GitSource } from "./git/source";
import { dropMissingViews, getHistory, subscribeHistory } from "./history/history";
import { useMouseHistoryButtons } from "./history/mouse";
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
  their composers.
*/
function useDropMissing(source: SessionSource) {
  useEffect(() => {
    const drop = () => {
      const state = source.getState();
      if (!state) return;
      const ids = new Set(state.sessions.map((session) => session.id));
      const exists = (id: string) => ids.has(id);
      dropMissingViews(exists);
      dropMissingDrafts(exists);
      dropMissingCommitDrafts(exists);
    };
    drop();
    return source.subscribe(drop);
  }, [source]);
}

/** Tells the source which sessions the history of views may show again. */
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
}: {
  desktop?: Desktop;
  source: SessionSource;
  git: GitSource;
}) {
  useGlobalShortcuts();
  useMouseHistoryButtons();
  useDropMissing(source);
  useRetainHistory(source);
  useLayoutEffect(() => {
    setCommandSource(source);
    return () => {
      setCommandSource(null);
      abandonStart();
    };
  }, [source]);
  return (
    // The content security policy allows no inline style elements. style.css holds their rules.
    <CSPProvider disableStyleElements>
      <SourceProvider source={source}>
        <GitProvider source={git}>
          <TooltipProvider>
            <Shell desktopWindow={desktop.window} />
            <CommandPalette />
            <SettingsWindow />
            <AddProjectDialog />
          </TooltipProvider>
        </GitProvider>
      </SourceProvider>
    </CSPProvider>
  );
}
