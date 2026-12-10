import { CSPProvider } from "@base-ui/react/csp-provider";
import { useEffect } from "react";
import { useGlobalShortcuts } from "./commands/keyboard";
import { startupDesktop, type Desktop } from "./desktop/desktop";
import { dropMissingViews } from "./history/history";
import { useMouseHistoryButtons } from "./history/mouse";
import { CommandPalette } from "./palette/CommandPalette";
import { SourceProvider, type SessionSource } from "./sessions/data";
import { SettingsWindow } from "./settings/SettingsWindow";
import { Shell } from "./shell/Shell";
import { TooltipProvider } from "./ui/Tooltip";

/** Drops from the history the views of sessions the source no longer has. */
function useDropMissingViews(source: SessionSource) {
  useEffect(() => {
    const drop = () => {
      const state = source.getState();
      if (!state) return;
      const ids = new Set(state.sessions.map((session) => session.id));
      dropMissingViews((id) => ids.has(id));
    };
    drop();
    return source.subscribe(drop);
  }, [source]);
}

export function App({
  desktop = startupDesktop,
  source,
}: {
  desktop?: Desktop;
  source: SessionSource;
}) {
  useGlobalShortcuts();
  useMouseHistoryButtons();
  useDropMissingViews(source);
  return (
    // The content security policy allows no inline style elements. style.css holds their rules.
    <CSPProvider disableStyleElements>
      <SourceProvider source={source}>
        <TooltipProvider>
          <Shell desktopWindow={desktop.window} />
          <CommandPalette />
          <SettingsWindow />
        </TooltipProvider>
      </SourceProvider>
    </CSPProvider>
  );
}
