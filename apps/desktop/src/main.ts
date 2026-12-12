import { app, BrowserWindow, ipcMain, net, screen, shell } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDirFromArgs, displayPath, socketPathFor } from "./data-dir";
import { windowOpenHandler } from "./links";
import { installMachinesBridge, installPromptsBridge, installServerBridge } from "./server-bridge";
import { ServerConnection, connectionNumbers } from "./server-connection";
import { installSmokeChecks } from "./smoke";
import { AskpassServer } from "./ssh/askpass-server";
import { killRunningSsh } from "./ssh/carrier";
import { sshLinks } from "./ssh/link";
import { MachineRegistry } from "./ssh/machines";
import { MachineStore } from "./ssh/store";
import { socketCarrier } from "./socket-carrier";
import { windowOptions } from "./window";
import { installWindowControls } from "./window-controls";

const smoke = process.argv.includes("--smoke");
// The smoke check starts from empty storage, so it sees the default appearance.
const smokeUserData = app.commandLine.getSwitchValue("smoke-user-data");
if (smoke && smokeUserData) app.setPath("userData", smokeUserData);

const home = homedir();
const socketPath = socketPathFor(dataDirOrQuit());
const shownSocket = displayPath(socketPath, home);
const log = (line: string) => console.error(line);
const nextConnection = connectionNumbers();
const connection = new ServerConnection({
  openCarrier: socketCarrier(socketPath, shownSocket),
  socket: shownSocket,
  app: { name: "whaleshark-desktop", version: app.getVersion() },
  log,
  nextConnection,
});
const prompts = new AskpassServer();
const links = sshLinks({
  prompts,
  app: { name: "whaleshark-desktop", version: app.getVersion() },
  env: process.env,
  log,
  nextConnection,
});
const registry = new MachineRegistry({
  local: connection,
  store: new MachineStore(app.getPath("userData")),
  gate: links.gate,
  connect: links.connect,
  describe: links.describe,
  // Electron has no event for a change of this, and `net` works only once the app is ready.
  online: () => !app.isReady() || net.online,
  log,
});
const prepared = prompts.listen(links.folder, process.execPath, join(__dirname, "askpass.cjs"));
registry.start();
app.on("will-quit", () => {
  registry.close();
  prompts.close();
});
process.on("exit", killRunningSsh);

/** The data folder from the command line. A switch with no path ends the app with code 2. */
function dataDirOrQuit(): string {
  try {
    return dataDirFromArgs(process.argv, process.cwd(), home);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    app.exit(2);
    return process.exit(2);
  }
}

function fail(reason: unknown) {
  console.error(reason);
  app.exit(1);
}
async function openWindow() {
  await prepared;
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow(windowOptions(join(__dirname, "preload.cjs"), smoke, workArea));
  installWindowControls(ipcMain, window);
  installServerBridge(ipcMain, window, registry.server);
  installMachinesBridge(ipcMain, window, registry.machines);
  installPromptsBridge(ipcMain, window, prompts, (address) => shell.openExternal(address));
  window.webContents.setWindowOpenHandler(windowOpenHandler((url) => shell.openExternal(url)));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  if (smoke) {
    const project = app.commandLine.getSwitchValue("smoke-project");
    installSmokeChecks(window, { project, fail, pass: () => app.exit(0) });
  }
  const port = app.commandLine.getSwitchValue("web-dev-port");
  if (!smoke && /^\d{1,5}$/.test(port)) await window.loadURL(`http://127.0.0.1:${port}/`);
  else await window.loadFile(join(__dirname, "../../web/dist/index.html"));
}
app.whenReady().then(openWindow).catch(fail);
app.on("window-all-closed", () => (smoke ? app.exit(1) : app.quit()));
