import { contextBridge, ipcRenderer } from "electron";
import { checkShell } from "./smoke-page";
import { windowChannels } from "./window-channels";

/*
  The desktop interface. The web app reads it from window.whaleshark. Only plain functions
  cross the bridge: never ipcRenderer, an Electron object or a Node API.
*/
contextBridge.exposeInMainWorld("whaleshark", {
  window: {
    minimise: () => ipcRenderer.send(windowChannels.minimise),
    toggleMaximise: () => ipcRenderer.send(windowChannels.toggleMaximise),
    close: () => ipcRenderer.send(windowChannels.close),
    isMaximised: async () => (await ipcRenderer.invoke(windowChannels.isMaximised)) === true,
    onMaximisedChange: (listener: (maximised: boolean) => void) => {
      if (typeof listener !== "function") return () => {};
      const forward = (_event: unknown, maximised: unknown) => listener(maximised === true);
      ipcRenderer.on(windowChannels.maximisedChanged, forward);
      return () => {
        ipcRenderer.off(windowChannels.maximisedChanged, forward);
      };
    },
  },
});

if (process.argv.includes("--smoke")) {
  // Install the listener before the parser reaches the document's scripts.
  document.addEventListener("securitypolicyviolation", (event) => {
    ipcRenderer.send("csp-violation", event.effectiveDirective, event.blockedURI);
  });
  window.addEventListener("load", () => {
    checkShell({
      setColorScheme: (scheme) => ipcRenderer.invoke("smoke-color-scheme", scheme),
    }).then(
      () => ipcRenderer.send("smoke-passed"),
      (error: unknown) =>
        ipcRenderer.send("smoke-failed", error instanceof Error ? error.message : String(error)),
    );
  });
}
