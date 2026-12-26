import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished } from "vite-plus/test";
import { ConnectionNotice, SetupProvider } from "../connection";
import type { Desktop } from "../desktop/desktop";
import { resetHistory } from "../history";
import { MachinesProvider } from "../machines/context";
import { createMachinesStore } from "../machines/store";
import { SourceProvider, type SessionSource } from "../sessions";
import { SettingsWindow } from "../settings/SettingsWindow";
import { openSettings, resetOverlays, useOverlays } from "../shell/overlays";
import { TooltipProvider } from "../ui/Tooltip";

function Notice() {
  return useOverlays().settings ? null : <ConnectionNotice hasData={false} />;
}

export function renderNotice({
  source,
  desktop = {},
}: {
  source: SessionSource;
  desktop?: Desktop;
}) {
  resetHistory();
  resetOverlays();
  const store = desktop.server && desktop.machines ? createMachinesStore(desktop.machines) : null;
  const user = userEvent.setup();
  const result = render(
    <SourceProvider source={source}>
      <MachinesProvider store={store}>
        <TooltipProvider>
          <SetupProvider desktop={desktop}>
            <Notice />
            <SettingsWindow inUse="local" />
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
