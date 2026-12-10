import { ipcRenderer } from "electron";
import { checkGallery } from "./smoke-page";

if (process.argv.includes("--smoke")) {
  // Install the listener before the parser reaches the document's scripts.
  document.addEventListener("securitypolicyviolation", (event) => {
    ipcRenderer.send("csp-violation", event.effectiveDirective, event.blockedURI);
  });
  window.addEventListener("load", () => {
    checkGallery({
      setColorScheme: (scheme) => ipcRenderer.invoke("smoke-color-scheme", scheme),
    }).then(
      () => ipcRenderer.send("smoke-passed"),
      (error: unknown) =>
        ipcRenderer.send("smoke-failed", error instanceof Error ? error.message : String(error)),
    );
  });
}
