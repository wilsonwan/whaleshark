import { app, BrowserWindow, ipcMain, screen, shell } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDirFromArgs, displayPath, socketPathFor } from "./data-dir";
import { windowOpenHandler } from "./links";
import { installServerBridge } from "./server-bridge";
import { ServerConnection } from "./server-connection";
import { installSmokeChecks } from "./smoke";
import { socketCarrier } from "./socket-carrier";
import { windowOptions } from "./window";
import { installWindowControls } from "./window-controls";

const smoke = process.argv.includes("--smoke");
// The smoke check starts from empty storage, so it sees the default appearance.
const smokeUserData = app.commandLine.getSwitchValue("smoke-user-data");
if (smoke && smokeUserData) app.setPath("userData", smokeUserData);

// One connection to the server for the life of the app, opened before the window loads. The
// app never starts a server, and never creates or removes the data folder or the socket.
const home = homedir();
const socketPath = socketPathFor(dataDirOrQuit());
const shownSocket = displayPath(socketPath, home);
const connection = new ServerConnection({
  openCarrier: socketCarrier(socketPath, shownSocket),
  socket: shownSocket,
  app: { name: "whaleshark-desktop", version: app.getVersion() },
  log: (line) => console.error(line),
});
connection.start();
// Quitting never waits on the server.
app.on("will-quit", () => connection.close());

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
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow(windowOptions(join(__dirname, "preload.cjs"), smoke, workArea));
  installWindowControls(ipcMain, window);
  installServerBridge(ipcMain, window, connection);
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
