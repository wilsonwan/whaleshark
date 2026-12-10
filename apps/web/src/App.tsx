import { CSPProvider } from "@base-ui/react/csp-provider";
import { useGlobalShortcuts } from "./commands/keyboard";
import { startupDesktop, type Desktop } from "./desktop/desktop";
import { CommandPalette } from "./palette/CommandPalette";
import { SettingsWindow } from "./settings/SettingsWindow";
import { Shell } from "./shell/Shell";
import { TooltipProvider } from "./ui/Tooltip";

export function App({ desktop = startupDesktop }: { desktop?: Desktop }) {
  useGlobalShortcuts();
  return (
    // The content security policy allows no inline style elements. style.css holds their rules.
    <CSPProvider disableStyleElements>
      <TooltipProvider>
        <Shell desktopWindow={desktop.window} />
        <CommandPalette />
        <SettingsWindow />
      </TooltipProvider>
    </CSPProvider>
  );
}
