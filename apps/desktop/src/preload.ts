import { ipcRenderer } from "electron";

if (process.argv.includes("--smoke")) {
  // Install the listener before the parser reaches the document's scripts.
  document.addEventListener("securitypolicyviolation", (event) => {
    ipcRenderer.send("csp-violation", event.effectiveDirective, event.blockedURI);
  });
  window.addEventListener("load", () => {
    function checkPlaceholder() {
      const heading = document.querySelector("h1");
      const toggle = document.querySelector("button[aria-pressed]");
      if (heading?.textContent === "Whaleshark" && toggle) ipcRenderer.send("placeholder-loaded");
      else requestAnimationFrame(checkPlaceholder);
    }
    requestAnimationFrame(checkPlaceholder);
  });
}
