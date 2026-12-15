import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished } from "vite-plus/test";
import { ConnectionNotice } from "../connection/ConnectionNotice";
import { SetupProvider } from "../connection/ServerSetup";
import type { Desktop } from "../desktop/desktop";
import { MachinesProvider } from "../machines/context";
import { createMachinesStore } from "../machines/store";
import { SourceProvider, type SessionSource } from "../sessions/data";
import { SettingsWindow } from "../settings/SettingsWindow";
import { openSettings, resetOverlays } from "../shell/overlays";
import { TooltipProvider } from "../ui/Tooltip";

/** Draws the notice as a page with nothing to show yet does, with the settings window over it. */
export function renderNotice({
  source,
  desktop = {},
}: {
  source: SessionSource;
  desktop?: Desktop;
}) {
  resetOverlays();
  const store = desktop.server && desktop.machines ? createMachinesStore(desktop.machines) : null;
  const user = userEvent.setup();
  const result = render(
    <SourceProvider source={source}>
      <MachinesProvider store={store}>
        <TooltipProvider>
          <SetupProvider desktop={desktop}>
            <ConnectionNotice hasData={false} />
            <SettingsWindow />
          </SetupProvider>
        </TooltipProvider>
      </MachinesProvider>
    </SourceProvider>,
  );
  act(() => {
    const stop = store?.start();
    if (stop) onTestFinished(stop);
  });
  return { user, ...result };
}

export const openConnections = () => act(() => openSettings("connections"));
