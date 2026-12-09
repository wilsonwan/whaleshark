import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { windowOptions } from "./window";

const smoke = process.argv.includes("--smoke");
function fail(reason: unknown) {
  console.error(reason);
  app.exit(1);
}
async function openWindow() {
  const window = new BrowserWindow(windowOptions(join(__dirname, "preload.cjs"), smoke));
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  if (smoke) {
    ipcMain.on("csp-violation", (_event, directive, uri) =>
      fail(`CSP violation: ${directive} ${uri}`),
    );
    window.webContents.on("preload-error", (_event, path, error) =>
      fail(`Preload failed: ${path}: ${error.message}`),
    );
    window.webContents.on("render-process-gone", (_event, details) => fail(details.reason));
    window.webContents.on("did-fail-load", (_event, code, description) =>
      fail(`Load failed: ${code} ${description}`),
    );
    ipcMain.once("placeholder-loaded", () => app.exit(0));
  }
  const port = app.commandLine.getSwitchValue("web-dev-port");
  if (!smoke && /^\d{1,5}$/.test(port)) await window.loadURL(`http://127.0.0.1:${port}/`);
  else await window.loadFile(join(__dirname, "../../web/dist/index.html"));
}
app.whenReady().then(openWindow).catch(fail);
app.on("window-all-closed", () => (smoke ? app.exit(1) : app.quit()));
