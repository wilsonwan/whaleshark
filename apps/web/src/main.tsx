// First, so that zod loads without generating code: see jitless.ts.
import "./jitless";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startupDesktop } from "./desktop/desktop";
import { createForgeNavigation } from "./forge";
import { initLayout } from "./layout/layout";
import { createWorkspace } from "./machines/workspace";
import { moveEarlierSettings } from "./saved-settings/earlier";
import { initShowOnly } from "./sidebar-filter";
import { initAppearance } from "./theme";
import "./styles";

moveEarlierSettings();
initAppearance(startupDesktop.zoom);
initLayout();
initShowOnly();
const root = document.getElementById("root");
if (root) {
  const workspace = createWorkspace(startupDesktop);
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) workspace.close();
  });
  createRoot(root).render(
    <App
      desktop={startupDesktop}
      source={workspace.source}
      forge={createForgeNavigation(workspace.source)}
      workspace={workspace}
      git={workspace.fallback.git}
    />,
  );
}
