// First, so that zod loads without generating code: see jitless.ts.
import "./jitless";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startupDesktop } from "./desktop/desktop";
import { createForgeNavigation } from "./forge/navigation";
import { initLayout } from "./layout/layout";
import { createWorkspace } from "./machines/workspace";
import { initAppearance } from "./theme/appearance";
import "./style.css";

initAppearance();
initLayout();
const root = document.getElementById("root");
if (root) {
  const workspace = createWorkspace(startupDesktop);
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
