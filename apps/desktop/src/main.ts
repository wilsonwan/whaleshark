import { app, BrowserWindow, ipcMain, screen, shell } from "electron";
import { join } from "node:path";
import { windowOpenHandler } from "./links";
import { installSmokeChecks } from "./smoke";
import { windowOptions } from "./window";
import { installWindowControls } from "./window-controls";

const smoke = process.argv.includes("--smoke");
// The smoke check starts from empty storage, so it sees the default appearance.
const smokeUserData = app.commandLine.getSwitchValue("smoke-user-data");
if (smoke && smokeUserData) app.setPath("userData", smokeUserData);

function fail(reason: unknown) {
  console.error(reason);
  app.exit(1);
}
async function openWindow() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow(windowOptions(join(__dirname, "preload.cjs"), smoke, workArea));
  installWindowControls(ipcMain, window);
  window.webContents.setWindowOpenHandler(windowOpenHandler((url) => shell.openExternal(url)));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  if (smoke) installSmokeChecks(window, fail, () => app.exit(0));
  const port = app.commandLine.getSwitchValue("web-dev-port");
  if (!smoke && /^\d{1,5}$/.test(port)) await window.loadURL(`http://127.0.0.1:${port}/`);
  else await window.loadFile(join(__dirname, "../../web/dist/index.html"));
}
app.whenReady().then(openWindow).catch(fail);
app.on("window-all-closed", () => (smoke ? app.exit(1) : app.quit()));
