import { windowsLocal } from "./windows-server";
import { windowsStart } from "./windows-server-start";
import { installMedia } from "./media";
import { spawn } from "node:child_process";
import { logsFolderName } from "@whaleshark/server-release";
import { browsers } from "./browser/views";
import { windowsUpdate } from "./update/windows";
import { installation } from "./update/installation";
import { releaseFeed } from "./update/feed";
import { releaseNotes } from "./update/notes";
import { Requests } from "./update/requests";
import { Updates } from "./update/controller";
import { UpdateStore } from "./update/store";
import { forgetKept, forgetTry, NotStarted, prepareBackup } from "./update/images";
import { ownArguments, passedOnArguments, Successor, updateTokenSwitch } from "./restart";
import { updateBridge } from "./update/bridge";
import { Forwards } from "./browser/forwards";
import { registerPageScheme } from "./page-view";
import type { DrawVisual } from "./page-drawing";
import { installPages } from "./pages";
import { installNotifications } from "./notifications";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Notification,
  ipcMain,
  Menu,
  nativeImage,
  net,
  powerMonitor,
  powerSaveBlocker,
  screen,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import { mkdir } from "node:fs/promises";
import { homedir, hostname, networkInterfaces } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Setup } from "./setup/actions";
import { LeftVersion } from "./setup/left-version";
import { ServerUpdates } from "./setup/updates";
import { carriedRelease, carriedServer, installer } from "./carried-server";
import { desktopEntry } from "./desktop-entry";
import { appThatStartedThis, storageHeldMessage, waitForStorage } from "./app-before";
import { keyMenu } from "./key-menu";
import { instanceFor, startInstance, takeOverSwitch } from "./instance";
import { dataDirFromArgs, displayPath, socketPathFor } from "./data-dir";
import { externalLinkOpener } from "./links";
import { allowOwnWindows, ownWindowProblem } from "./own-windows";
import {
  installBackgroundBridge,
  installBrowserBridge,
  installLinuxBridge,
  installWindowsServerBridge,
  installLogsBridge,
  installReleaseNotesBridge,
  installMicrophoneBridge,
  installMcpSignInBridge,
  installSetupBridge,
  installMachinesBridge,
  installPromptsBridge,
  installLinuxPhonesBridge,
  installServerBridge,
} from "./server-bridge";
import { linuxTrayProbe } from "./linux-tray";
import { Background, backgroundSwitch } from "./background";
import { checkWhenBack, networkOf } from "./back";
import { ServerConnection, connectionNumbers, type OpenBrowser } from "./server-connection";
import { installSmokeChecks } from "./smoke";
import { recoverPage, tellStopped } from "./page-recovery";
import { platformFor } from "./platform";
import { installQuitKeyBridge, QuitKey, watchQuitKey } from "./quit-key";
import { AskpassServer } from "./ssh/askpass-server";
import { killRunningSsh } from "./ssh/carrier";
import { HubWays } from "./ssh/hub-ways";
import { sshLinks } from "./ssh/link";
import { MachineRegistry } from "./ssh/machines";
import { plainText } from "./ssh/text";
import { OwnSshFiles } from "./ssh/own-files";
import { MachineStore } from "./ssh/store";
import { doorPort } from "./wsl/door";
import { Firewall } from "./wsl/firewall";
import { LinuxHere } from "./wsl/local";
import { LinuxPhones } from "./wsl/phones";
import { watchEnd } from "./smoke-end";
import { noteEnd, notePassed } from "./smoke-timing";
import { socketCarrier } from "./socket-carrier";
import { askToQuit, showTray, tellWhere, trayImage } from "./tray";
import {
  installPermissions,
  sizeWithoutScreen,
  windowOptions,
  workAreas,
  guardNavigation,
  placeSwitch,
  readPlace,
  restoreState,
  showWindow,
  startedAgain,
  windowPlace,
} from "./window";
import { rememberedPlace, rememberPlace } from "./window-memory";
import { quitKeyChannels, restartDevExitCode } from "./window-channels";
import { installWindowControls, reportScreenLock } from "./window-controls";

registerPageScheme();
const quitLimitMs = 10_000;
const smoke = process.argv.includes("--smoke");
if (smoke) app.commandLine.appendSwitch("use-fake-device-for-media-stream");
const platform = platformFor(
  process.platform,
  smoke ? { localDrives: () => new Set() } : undefined,
);
const home = homedir();
const dataDir = dataDirOrQuit();
const instance = instanceFor(dataDir, home);
const log = (line: string) => console.error(line);
const nextConnection = connectionNumbers();
let pages: ReturnType<typeof installPages> | undefined;
const drawVisual: DrawVisual = async (...request) => {
  if (!pages) throw new Error("The app's window is not open.");
  return pages.draw(...request);
};
const openBrowser: OpenBrowser = async (machine, connection, agent, params, signal) => {
  const target = registry.target(machine);
  if (!panes || !target?.active || target.connection.liveConnection !== connection)
    throw new Error("The browser is unavailable.");
  return panes.openAgent(
    { machine, route: target.route, session: params.session },
    connection,
    agent,
    params,
    signal,
  );
};
function localConnection(start?: ReturnType<typeof windowsStart>) {
  const socketPath = socketPathFor(dataDir);
  const shownSocket = displayPath(socketPath, home);
  const open = socketCarrier(dataDir, shownSocket);
  const server: ServerConnection = new ServerConnection({
    openCarrier: start ? start.wrap(open, () => server) : open,
    socket: shownSocket,
    app: { name: "whaleshark-desktop", version: app.getVersion() },
    log,
    drawVisual,
    openBrowser,
    nextConnection,
  });
  return server;
}
const carried = platform.localServer
  ? carriedServer(app.isPackaged, instance, process.resourcesPath, log)
  : undefined;
const icon = join(process.resourcesPath, "icon.png");
const linuxIcon = app.isPackaged && platform.localServer ? icon : undefined;
const carriedList = () =>
  carriedRelease(app.isPackaged, process.resourcesPath, app.getVersion(), carried);
const release = carriedList();
const installed = (list: typeof release) =>
  installation({
    packaged: app.isPackaged,
    smoke,
    instance: instance.kind,
    os: process.platform,
    arch: process.arch,
    version: app.getVersion(),
    carried: list,
    resources: process.resourcesPath,
    executable: process.execPath,
    env: process.env,
  });
const appImage =
  app.isPackaged && platform.name === "linux" ? process.env.APPIMAGE || undefined : undefined;
if (appImage && !smoke && instance.kind === "default") {
  try {
    prepareBackup(
      appImage,
      new UpdateStore(join(app.getPath("appData"), "whaleshark")),
      app.getVersion(),
    );
  } catch (error) {
    log(`Could not prepare the version before: ${String(error)}`);
  }
}
const copy = installed(release);
const windows =
  copy?.platform === "windows" && platform.name === "windows"
    ? windowsUpdate(
        platform,
        copy,
        app.getPath("home"),
        app.commandLine.getSwitchValue(updateTokenSwitch),
        (execPath) => {
          app.relaunch({ execPath, args: passedOnArguments(process.argv) });
          process.exit(0);
        },
      )
    : undefined;
let appWindow: BrowserWindow | undefined;
const quitKey = new QuitKey({
  quit: () => app.quit(),
  hint: (hint) => {
    if (appWindow && !appWindow.isDestroyed() && !appWindow.webContents.isDestroyed())
      appWindow.webContents.send(quitKeyChannels.hint, hint);
  },
});
watchQuitKey(app, quitKey);
const successor = new Successor(process.argv, process.env);
async function prepareRestart(starting = true) {
  const result: unknown = await appWindow?.webContents
    .executeJavaScript(`whaleshark.window.prepareRestart(${starting})`)
    .catch(() => undefined);
  // A page that cannot answer has no recording to keep.
  return result !== false;
}
async function replaceWith(image: string) {
  const window = appWindow;
  if (!window) throw new Error("The app has no window");
  try {
    await successor.start(image, windowPlace(window));
  } catch (error) {
    await prepareRestart(false);
    throw error;
  }
  window.webContents.session.flushStorageData();
  setTimeout(() => app.exit(0), quitLimitMs);
  app.quit();
}
const appBefore =
  platform.localServer && app.commandLine.hasSwitch(takeOverSwitch)
    ? appThatStartedThis()
    : undefined;
const sandboxOff = startInstance(
  app,
  instance,
  (args) => {
    if (!successor.sees(args)) {
      if (process.platform === "linux") showMainWindow();
      else startedAgain(appWindow, args);
    }
  },
  (code) => process.exit(code),
  platform,
  app.isPackaged,
);
const storageHeldBy = platform.localServer
  ? waitForStorage(app.getPath("userData"), appBefore)
  : undefined;
if (smoke) watchEnd(app, process, app.getPath("userData"));
if (app.isPackaged && platform.localServer) app.setDesktopName("whaleshark.desktop");
const choice = windowsLocal({
  platform: platform.name,
  arch: process.arch,
  smoke,
  packaged: app.isPackaged,
  instance: instance.kind,
  folder: app.getPath("userData"),
});
const nativeWindows = choice?.active === "windows";
const startup = choice?.canStart
  ? windowsStart({
      resources: process.resourcesPath,
      version: app.getVersion(),
      dataDir,
      env: process.env,
    })
  : undefined;
const connection = platform.localServer || nativeWindows ? localConnection(startup) : undefined;
const linux =
  choice?.active === "wsl"
    ? new LinuxHere({
        platform,
        env: process.env,
        folder: app.getPath("userData"),
        app: { name: "whaleshark-desktop", version: app.getVersion() },
        log,
        drawVisual,
        openBrowser,
        nextConnection,
        stayAwake: () => {
          const id = powerSaveBlocker.start("prevent-app-suspension");
          return () => powerSaveBlocker.stop(id);
        },
        install: {
          download: (url, signal, limit, receive) =>
            new Requests(app.getVersion()).file(url, signal, limit, receive),
          app: process.execPath,
        },
      })
    : undefined;
const linuxPhones =
  linux &&
  new LinuxPhones({
    linux,
    connection: linux.connection,
    firewall: new Firewall(process.execPath, doorPort, { env: process.env, platform, spawn }),
    program: process.execPath,
    folder: app.getPath("userData"),
    log,
  });
function showMainWindow() {
  if (!appWindow) return;
  background?.opened();
  showWindow(appWindow);
}
const nativeLinux = process.platform === "linux" && !smoke;
const background =
  choice || nativeLinux
    ? new Background({
        app,
        folder: app.getPath("userData"),
        program:
          choice && app.isPackaged && instance.kind === "default" ? process.execPath : undefined,
        tray: nativeLinux
          ? {
              check: linuxTrayProbe(),
              restore: showMainWindow,
              close: () => appWindow?.close(),
            }
          : undefined,
        entry: windows?.install.entry,
        showIcon: () => {
          const image = trayImage(
            nativeImage,
            app.getAppPath(),
            screen.getPrimaryDisplay().scaleFactor,
            linuxIcon,
          );
          if (nativeLinux && image.isEmpty()) throw new Error("The tray icon could not be loaded.");
          return showTray({ Tray, Menu }, image, {
            open: showMainWindow,
            quit: () => void background?.quit(),
          });
        },
        tellWhere: () =>
          tellWhere((options) => new Notification(options), showMainWindow, nativeLinux),
        askToQuit: () => askToQuit(dialog, nativeLinux),
        env: process.env,
        platform,
        spawn,
        log,
      })
    : undefined;
const startsHidden =
  !!choice && !!background?.state.on && app.commandLine.hasSwitch(backgroundSwitch);
const localServer = platform.localServer || !!choice;
const store = new UpdateStore(app.getPath("userData"));
const updater =
  copy &&
  new Updates({
    version: copy.version,
    feed: releaseFeed(copy.version, copy.key, copy.platform),
    image: copy.image,
    windows,
    store,
    eligible: () => {
      const current = installed(carriedList());
      return (
        current?.platform === copy.platform &&
        current.key === copy.key &&
        current.version === copy.version &&
        current.image?.path === copy.image?.path
      );
    },
    beforeRestart: prepareRestart,
    restart: async (execPath, token) => {
      if (copy.platform === "linux")
        return replaceWith(execPath).catch((error: unknown) => {
          log(`The new version did not start: ${String(error)}`);
          throw new NotStarted();
        });
      const own = ownArguments(process.argv, appWindow?.isVisible() === false);
      app.relaunch({
        execPath,
        args: token ? [...own, `--${updateTokenSwitch}=${token}`] : own,
      });
      app.quit();
    },
  });
const attachUpdates = updater && updateBridge(ipcMain, updater);
const refresh = () => desktopEntry("refresh", home, process.env, icon);
if (platform.localServer && app.isPackaged && !smoke && instance.kind === "default") {
  refreshIfIdle();
  function refreshIfIdle() {
    try {
      if (!store.read().attempt) refresh();
    } catch {
      return;
    }
  }
}
const install =
  connection &&
  carried &&
  installer(carried, home, process.env, () => {
    const message = desktopEntry("install", home, process.env, icon);
    connection.expectStart();
    connection.retry();
    return message;
  });

const prompts = new AskpassServer();
const ownSshFiles = new OwnSshFiles(app.getPath("userData"), platform);
const hubWays = new HubWays({
  connection: (machine) => registry.target(machine)?.connection,
  prompts,
  log,
});
const links = sshLinks({
  instance: instance.kind === "other" ? instance.id : undefined,
  platform,
  files: ownSshFiles,
  prompts,
  hubWays,
  app: { name: "whaleshark-desktop", version: app.getVersion() },
  env: process.env,
  log,
  drawVisual,
  openBrowser,
  nextConnection,
});
const commands = {
  get: (link: ServerConnection) =>
    link === linux?.connection ? linux.commands : links.commands.get(link),
};
const registry = new MachineRegistry({
  local: connection ?? linux?.connection,
  nativeWindows,
  store: new MachineStore(app.getPath("userData"), Date.now, platform),
  gate: links.gate,
  connect: links.connect,
  describe: links.describe,
  reached: links.reached,
  check: links.check,
  findWay: links.findWay,
  knownKeys: links.knownKeys,
  keyLine: links.keyLine,
  target: links.target,
  acceptsWay: links.acceptsWay,
  typedWay: links.typedWay,
  files: ownSshFiles,
  deviceName: () => hostname().split(".", 1)[0]!,
  // Electron has no event for a change of this, and `net` works only once the app is ready.
  online: () => !app.isReady() || net.online,
  network: () => networkOf(networkInterfaces()),
  hubWays,
  log,
});
let browserChanged: ((revision: number) => void) | undefined;
let panes: ReturnType<typeof browsers> | undefined;
const forwards = new Forwards({
  registry,
  platform,
  commands: links.commands,
  log,
  open: (target, connection, text) => panes?.open(target, connection, text),
  usesLocalPort: (port) => panes?.usesLocalPort(port) ?? false,
  changed: (revision) => {
    panes?.sync();
    browserChanged?.(revision);
  },
});
const left = new LeftVersion(app.getPath("userData"));
const setup = new Setup({
  home,
  env: process.env,
  registry,
  commands,
  release,
  linux,
  local:
    carried && install ? { version: carried.version, folder: carried.folder, install } : undefined,
  left,
});
const serverUpdates = new ServerUpdates({ registry, setup, left, remoteOnly: nativeWindows });
const helper = platform.sshMultiplexing
  ? join(__dirname, "askpass.cjs")
  : join(app.isPackaged ? process.resourcesPath : __dirname, "whaleshark-askpass.exe");
const prepared = prompts.listen(links.folder, process.execPath, helper, platform);
registry.start();
void linux?.setup?.resume();
app.on("will-quit", () => {
  background?.stop();
  panes?.close();
  updater?.stop();
  forwards.close();
  serverUpdates.close();
  registry.close();
  startup?.close();
  links.close();
  linuxPhones?.close();
  linux?.close();
  prompts.close();
});
process.on("exit", killRunningSsh);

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
  if (smoke) noteEnd(app.getPath("userData"), `The check failed: ${String(reason)}`);
  app.exit(1);
}
function keepNewVersion(image: string) {
  try {
    forgetKept(image, process.getuid!());
  } catch (error) {
    log(`Could not remove the version before: ${String(error)}`);
  }
}
async function openWindow() {
  await prepared;
  Menu.setApplicationMenu(Menu.buildFromTemplate(keyMenu(!app.isPackaged)));
  const userData = app.getPath("userData");
  const areas = workAreas([screen.getPrimaryDisplay(), ...screen.getAllDisplays()]);
  const place =
    readPlace(app.commandLine.getSwitchValue(placeSwitch)) ??
    (smoke ? undefined : rememberedPlace(userData, areas));
  const window = new BrowserWindow(
    windowOptions(
      join(__dirname, "preload.cjs"),
      smoke,
      areas[0],
      {
        instance:
          instance.kind === "default" ? instance : { kind: instance.kind, label: instance.label },
        app: { version: app.getVersion() },
        carriedServer: carried && { version: carried.version },
        packaged: app.isPackaged,
        ...(updater && { update: true }),
        platform: platform.name,
        localServer,
        ...(choice && { windowsServer: choice.active }),
        ...(linux && { linux: true }),
        sandboxOff,
        sshMultiplexing: platform.sshMultiplexing,
      },
      linuxIcon,
      place?.bounds,
    ),
  );
  appWindow = window;
  if (!areas.length) sizeWithoutScreen(window, place?.bounds);
  let shown = false;
  const restore = () => {
    shown = true;
    if (place) restoreState(window, place.state);
  };
  if (startsHidden) window.once("show", restore);
  else if (smoke) restore();
  else
    window.once("ready-to-show", () => {
      window.show();
      restore();
    });
  if (!smoke)
    window.on("close", () => {
      if (shown) rememberPlace(userData, window, log);
    });
  background?.attach(window);
  window.on("page-title-updated", (event) => event.preventDefault());
  attachUpdates?.(window);
  const stopReporting = reportScreenLock(window, powerMonitor);
  window.once("closed", () => {
    appWindow = undefined;
    stopReporting();
  });
  checkWhenBack(registry, window, powerMonitor);
  const cancelClose = () => background?.cancelQuit();
  installWindowControls(ipcMain, window, cancelClose, () => void restart());
  installQuitKeyBridge(ipcMain, window, quitKey);
  async function restart() {
    if (smoke || !(await prepareRestart())) return;
    if (!app.isPackaged && app.commandLine.hasSwitch("web-dev-port")) {
      app.exit(restartDevExitCode);
      return;
    }
    if (appImage) {
      replaceWith(appImage).catch((error: unknown) => {
        log(`Whaleshark could not restart: ${String(error)}`);
        dialog.showErrorBox(
          "Whaleshark could not restart",
          "It goes on as it is. Close it and open it again.",
        );
      });
      return;
    }
    app.relaunch({ args: ownArguments(process.argv) });
    app.quit();
  }
  if (!smoke) recoverPage(window, () => void tellStopped(dialog, window).then(() => app.quit()));
  installNotifications(ipcMain, window, {
    supported: () => !smoke && Notification.isSupported(),
    create: (options) => new Notification(options),
    flash: (on) => {
      if (!smoke) window.flashFrame(on);
    },
    badge: (count) => !smoke && app.setBadgeCount(count),
    linux: platform.name === "linux",
    locked: () => powerMonitor.getSystemIdleState(1) === "locked",
    localServer,
    icon: linuxIcon,
    log,
  });
  pages = installPages(ipcMain, window, registry.server, registry.machines);
  app.on("will-quit", pages.clear);
  panes = browsers(
    window,
    forwards,
    app.isPackaged || smoke ? 0 : Number(app.commandLine.getSwitchValue("web-dev-port")),
  );
  browserChanged = installBrowserBridge(ipcMain, window, panes.request);
  installMedia(ipcMain, window, registry.server, linux);
  installServerBridge(ipcMain, window, registry.server, install && (() => setup.localInstall()));
  installReleaseNotesBridge(ipcMain, window, releaseNotes(app.getVersion(), app.isPackaged));
  if (choice) installWindowsServerBridge(ipcMain, window, choice);
  if (nativeWindows)
    installLogsBridge(ipcMain, window, () => shell.openPath(join(dataDir, logsFolderName)));
  if (platform.localServer)
    installLogsBridge(ipcMain, window, async () => {
      const folder = join(dataDir, logsFolderName);
      await mkdir(folder, { recursive: true });
      return shell.openPath(folder);
    });
  if (linux) {
    installLogsBridge(ipcMain, window, async () => {
      const folder = await linux.logs();
      return folder ? shell.openPath(folder) : "Whaleshark cannot reach Linux on this computer.";
    });
    installLinuxBridge(
      ipcMain,
      window,
      linux,
      () => registry.changeLocal(),
      async () => {
        const { canceled, filePaths } = await dialog.showOpenDialog(window, {
          properties: ["openDirectory"],
          defaultPath: home,
        });
        return canceled ? undefined : filePaths[0];
      },
    );
    if (linuxPhones) installLinuxPhonesBridge(ipcMain, window, linuxPhones);
  }
  if (background) {
    installBackgroundBridge(ipcMain, window, background);
    if (nativeLinux) {
      window.on("show", () => background.opened());
      const shutdown = () => background.shutDown();
      powerMonitor.on("shutdown", shutdown);
      window.once("closed", () => powerMonitor.off("shutdown", shutdown));
    }
    void background.start();
  }
  installMcpSignInBridge(ipcMain, window, registry.machines, registry.server, {
    open: (address) => shell.openExternal(address),
    confirm: async (issuer, tokenEndpoint, signal) => {
      const { response } = await dialog.showMessageBox(window, {
        type: "question",
        message: "Send the saved MCP client secret to this provider?",
        detail: `Issuer\n${plainText(issuer)}\n\nToken endpoint\n${plainText(tokenEndpoint)}`,
        buttons: ["Cancel", "Continue"],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      return response === 1;
    },
  });
  installSetupBridge(ipcMain, window, setup, serverUpdates);
  if (platform.name === "windows")
    installMicrophoneBridge(
      ipcMain,
      window,
      () => systemPreferences.getMediaAccessStatus("microphone") === "denied",
    );
  installMachinesBridge(ipcMain, window, registry.machines);
  const openLink = externalLinkOpener(
    (url) => shell.openExternal(url),
    (options) => dialog.showMessageBox(window, options),
    (url) => clipboard.writeText(url),
  );
  installPromptsBridge(ipcMain, window, prompts, openLink);
  allowOwnWindows(window.webContents, openLink, {
    show: !smoke,
    ...(linuxIcon && { icon: linuxIcon }),
  });

  if (smoke) {
    if (app.commandLine.hasSwitch("smoke-shown")) window.show();
    const project = app.commandLine.getSwitchValue("smoke-project");
    installSmokeChecks(window, {
      project,
      pageFile: app.commandLine.getSwitchValue("smoke-page"),
      machineName: () => registry.machines.list().find((row) => row.kind === "local")?.name,
      clientVersion: platform.localServer ? undefined : app.getVersion(),
      label: basename(dataDir),
      ownWindowProblem: () => ownWindowProblem(window.webContents),
      fail,
      pass: () => {
        notePassed(app.getPath("userData"));
        app.exit(0);
      },
    });
  }
  const port = app.commandLine.getSwitchValue("web-dev-port");
  if (!app.isPackaged && !smoke && /^\d{1,5}$/.test(port)) {
    const page = `http://127.0.0.1:${port}/`;
    guardNavigation(window.webContents, page);
    installPermissions(window.webContents, page);
    await window.loadURL(page);
  } else {
    const file = join(
      __dirname,
      app.isPackaged ? "../web/index.html" : "../../web/dist/index.html",
    );
    guardNavigation(window.webContents);
    installPermissions(window.webContents, pathToFileURL(file).href);
    await window.loadFile(file);
    const settled = (await updater?.loaded(refresh)) ?? true;
    if (appImage && settled) keepNewVersion(appImage);
  }
}
function refuseToOpen(pid: number) {
  log(`Process ${pid} has the web storage open`);
  if (appImage) forgetTry(appImage);
  dialog.showErrorBox("Whaleshark did not open", storageHeldMessage(pid));
  app.exit(1);
}
app
  .whenReady()
  .then(() => (storageHeldBy === undefined ? openWindow() : refuseToOpen(storageHeldBy)))
  .catch(fail);
app.on("window-all-closed", () => (smoke ? app.exit(1) : app.quit()));
