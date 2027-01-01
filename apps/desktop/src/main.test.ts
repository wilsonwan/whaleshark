import type {
  BrowserWindowConstructorOptions,
  MenuItemConstructorOptions,
  MessageBoxOptions,
  Session,
  WebContents,
} from "electron";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { quitKeyChannels, windowChannels } from "./window-channels";
import {
  backgroundChannels,
  startupSwitch,
  windowsServerChannels,
  linuxChannels,
  machinesChannels,
  setupChannels,
  openLogsChannel,
} from "./server-channels";
import { identity, linuxImage } from "./update/installation";
import { keptPath, lastingName } from "./update/images";
import { UpdateStore } from "./update/store";
import { instanceFor } from "./instance";
import { setStandIn, standInReady, writeStandInSsh } from "./ssh/stand-in";
import { MachineStore } from "./ssh/store";
import { entry, helper, isAlive, temporaryFolder, until } from "./ssh/test-support";

let root: string;
let remove: () => Promise<void>;
let bin: string;
let userData: string;
const app = Object.assign(new EventEmitter(), {
  commandLine: {
    getSwitchValue: () => "",
    hasSwitch: (_name: string): boolean => false,
    appendSwitch: vi.fn(),
  },
  requestSingleInstanceLock: () => true,
  setAppUserModelId: vi.fn(),
  setDesktopName: vi.fn(),
  setPath: (_key: string, path: string) => {
    userData = path;
  },
  getAppPath: () => root,
  getVersion: (): string => "0.0.0",
  getPath: (key: string) => (key === "appData" ? join(root, "app") : userData),
  isPackaged: false,
  isReady: () => false,
  whenReady: () => new Promise<void>(() => {}),
  exit: () => {},
  quit: () => {},
});
const endPages = vi.fn();
vi.mock("./pages", () => ({ installPages: () => ({ clear: endPages }) }));
const menu = vi.fn<typeof import("./desktop-entry").desktopEntry>();
const installer = vi.fn<typeof import("./carried-server").installer>();
vi.mock("./desktop-entry", () => ({ desktopEntry: menu }));
vi.mock("./carried-server", async (original) => ({
  ...(await original<typeof import("./carried-server")>()),
  installer,
}));
const setApplicationMenu = vi.fn<(menu: { submenu: MenuItemConstructorOptions[] }[]) => void>();
const openPath = vi.fn(async () => "");
const show = vi.fn();
const hide = vi.fn();
const isVisible = vi.fn(() => true);
const trayCheck = vi.fn(async (_icon: boolean) => false);
const resizeTray = vi.fn(() => ({ isEmpty: () => false }));
const createFromPath = vi.fn(() => ({ resize: resizeTray }));
const destroyTray = vi.fn();
vi.mock("./linux-tray", () => ({ linuxTrayProbe: () => trayCheck }));
const openWindow = vi.fn<(options: BrowserWindowConstructorOptions) => void>();
const handle = vi.fn();
const on = vi.fn();
const showMessageBox =
  vi.fn<(parent: unknown, options: MessageBoxOptions) => Promise<{ response: number }>>();
const windowEvents = new EventEmitter();
const display = { scaleFactor: 1.5, workArea: { x: 0, y: 0, width: 1440, height: 900 } };
const maximize = vi.fn();
const trayMenu = vi.fn<(items: { label: string; click(): void }[]) => void>();
const isMaximized = vi.fn(() => true);
const loadFile = vi.fn<(file: string) => void>();
const setPermissionCheckHandler = vi.fn<Session["setPermissionCheckHandler"]>();
const reload = vi.fn();
const focus = vi.fn();
const getAllWindows = vi.fn();
const contents = Object.assign(new EventEmitter(), {
  reload,
  mainFrame: {},
  executeJavaScript: vi.fn(),
  session: {
    flushStorageData: vi.fn(),
    protocol: { handle: vi.fn() },
    setPermissionCheckHandler,
    setPermissionRequestHandler: vi.fn(),
  },
  setWindowOpenHandler: vi.fn(),
  isDestroyed: () => false,
  send: vi.fn(),
});
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  networkInterfaces: () => ({}),
}));
vi.mock("electron", () => ({
  app,
  Tray: class extends EventEmitter {
    setToolTip = vi.fn();
    setContextMenu = trayMenu;
    destroy = destroyTray;
  },
  nativeImage: { createFromPath },
  Notification: class extends EventEmitter {
    show = vi.fn();
  },
  BrowserWindow: class {
    static getAllWindows = getAllWindows;
    constructor(options: BrowserWindowConstructorOptions) {
      openWindow(options);
    }
    on = windowEvents.on.bind(windowEvents);
    once = windowEvents.once.bind(windowEvents);
    isDestroyed = () => false;
    getNormalBounds = () => ({ x: 30, y: 40, width: 900, height: 700 });
    isMaximized = isMaximized;
    isFullScreen = () => false;
    isMinimized = () => false;
    isVisible = isVisible;
    hide = hide;
    focus = focus;
    show = show;
    maximize = maximize;
    webContents = contents;
    loadFile = loadFile;
  },
  ipcMain: { on, handle },
  Menu: { buildFromTemplate: (template: unknown) => template, setApplicationMenu },
  dialog: { showMessageBox },
  nativeTheme: {},
  net: {},
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  screen: { getPrimaryDisplay: () => display, getAllDisplays: () => [display] },
  session: {},
  protocol: { registerSchemesAsPrivileged: vi.fn() },
  shell: { openPath },
}));

const exitListeners = () => new Set(process.listeners("exit"));
let before: ReturnType<typeof exitListeners>;

beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
  Object.defineProperty(process, "resourcesPath", {
    configurable: true,
    value: join(root, "resources"),
  });
  bin = writeStandInSsh(join(root, "bin"));
  mkdirSync(join(root, "run"), { mode: 0o700 });
  const instance = instanceFor(join(root, "data"), root);
  if (instance.kind !== "other") throw new Error("Expected a temporary instance");
  new MachineStore(join(root, "app", "whaleshark-instances", instance.id)).write({
    machines: [entry],
  });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  vi.stubEnv("HOME", root);
  vi.stubEnv("XDG_DATA_HOME", join(root, "share"));
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
  vi.stubEnv("XDG_RUNTIME_DIR", join(root, "run"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.argv.push(`--data-dir=${join(root, "data")}`);
  before = exitListeners();
});
afterEach(async () => {
  app.emit("will-quit");
  endProcess();
  app.removeAllListeners();
  app.isPackaged = false;
  trayCheck.mockResolvedValue(false);
  isVisible.mockReturnValue(true);
  windowEvents.removeAllListeners();
  contents.removeAllListeners();
  vi.clearAllMocks();
  for (const listener of exitListeners()) {
    if (!before.has(listener)) process.off("exit", listener);
  }
  process.argv.pop();
  Reflect.deleteProperty(process, "resourcesPath");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
  await remove();
});

function endProcess() {
  for (const listener of exitListeners()) if (!before.has(listener)) listener(0);
}

async function startApp(): Promise<number> {
  await import("./main");
  await until(() => standInReady(bin).length === 1, "the ssh of the saved connection");
  return standInReady(bin)[0]!;
}

test("two data directories can each listen for SSH prompts", async () => {
  async function listen(data: string) {
    process.argv[process.argv.length - 1] = `--data-dir=${join(root, data)}`;
    const prompts = await import("./ssh/askpass-server");
    const { AskpassServer } = prompts;
    let prepared: Promise<boolean> | undefined;
    vi.spyOn(prompts, "AskpassServer").mockImplementation(
      class extends AskpassServer {
        override listen(folder: string, executable: string) {
          prepared = super.listen(folder, executable, helper);
          return prepared;
        }
      },
    );
    await import("./main");
    return prepared;
  }
  expect(await listen("first")).toBe(true);
  vi.resetModules();
  expect(await listen("second")).toBe(true);
});

test("quitting the app ends its ssh", async () => {
  setStandIn(bin, { hang: true });
  const pid = await startApp();
  app.emit("will-quit");
  await until(() => !isAlive(pid), "the ssh to end");
});

test("the end of the process kills an ssh that ignores SIGTERM", async () => {
  setStandIn(bin, { hang: true, ignoreTerm: true });
  const pid = await startApp();
  endProcess();
  await until(() => !isAlive(pid), "the ssh to be killed");
});

async function startPackaged() {
  app.isPackaged = true;
  process.argv[process.argv.length - 1] = `--data-dir=${join(root, ".whaleshark")}`;
  const folder = join(process.resourcesPath, "server");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "bundle.json"),
    JSON.stringify({ version: "1.0.0", entry: "lib/main.js" }),
  );
  await import("./main");
}

function pendingImage() {
  const path = join(root, "pin.AppImage");
  const kept = keptPath(path);
  writeFileSync(kept, "#!/bin/sh\necho previous\n", { mode: 0o700 });
  writeFileSync(path, "new", { mode: 0o700 });
  const store = new UpdateStore(join(root, "app", "whaleshark"));
  mkdirSync(store.folder, { recursive: true });
  const id = (file: string) => identity(lstatSync(file, { bigint: true }));
  store.save({
    attempt: {
      pending: true,
      version: "1.2.3",
      digest: "a".repeat(64),
      name: ".whaleshark-12345678-1234-1234-1234-123456789abc.part",
      original: id(kept),
      file: id(path),
      directory: id(root),
    },
  });
  vi.stubEnv("APPIMAGE", path);
  return { path, kept, temp: join(root, store.read().attempt!.name) };
}

test("opening the new name after interrupted placement removes only its temporary link", async () => {
  const { path, kept, temp } = pendingImage();
  const image = join(root, lastingName);
  const original = join(root, "Whaleshark-1.2.2-x86_64.AppImage");
  renameSync(kept, original);
  renameSync(path, temp);
  linkSync(temp, image);
  vi.stubEnv("APPIMAGE", image);
  vi.spyOn(app, "getVersion").mockReturnValue("1.2.3");
  await startPackaged();
  expect(lstatSync(temp, { throwIfNoEntry: false })).toBeUndefined();
  expect(() => linuxImage(image, process.getuid!())).not.toThrow();
  expect(readFileSync(original, "utf8")).toContain("previous");
});

test.each(["placement", "rollback"])(
  "an interruption during %s leaves the original updatable",
  async (step) => {
    const { path, kept, temp } = pendingImage();
    if (step === "placement") {
      renameSync(path, temp);
      linkSync(kept, path);
    } else {
      linkSync(kept, kept + ".identity");
      renameSync(kept, path);
    }
    await startPackaged();
    expect(() => linuxImage(path, process.getuid!())).not.toThrow();
  },
);

test("a failed handoff from an older updater rolls back on the next launch", async () => {
  const { path, kept } = pendingImage();
  vi.spyOn(app, "getVersion").mockReturnValue("1.2.3");
  const launcher = join(root, "AppRun");
  copyFileSync(join(import.meta.dirname, "../AppRun"), launcher);
  writeFileSync(join(root, "whaleshark"), "#!/bin/sh\necho new\n", { mode: 0o700 });
  const run = (...args: string[]) =>
    execFileSync("sh", [launcher, ...args], { encoding: "utf8" }).trim();
  expect(run("--takes-over=token")).toBe("new");
  await startPackaged();
  expect(readFileSync(kept + ".tried", "utf8")).toBe(process.pid + "\n");
  writeFileSync(kept + ".tried", "2147483647");
  expect(run()).toBe("previous");
  expect(() => linuxImage(path, process.getuid!())).not.toThrow();
});

test("the packaged default instance refreshes its menu entry on startup", async () => {
  await startPackaged();
  expect(app.setDesktopName).toHaveBeenLastCalledWith("whaleshark.desktop");
  expect(menu).toHaveBeenCalledExactlyOnceWith(
    "refresh",
    root,
    process.env,
    join(process.resourcesPath, "icon.png"),
  );
});

test("successful installation retries the local connection and returns the menu result", async () => {
  const { ServerConnection } = await import("./server-connection");
  const retry = vi.spyOn(ServerConnection.prototype, "retry");
  await startPackaged();
  expect(retry).not.toHaveBeenCalled();
  menu.mockReturnValueOnce("Menu entry skipped");
  const onSuccess = installer.mock.calls[0]![3];
  expect(onSuccess()).toBe("Menu entry skipped");
  expect(retry).toHaveBeenCalledOnce();
});

test("the packaged window carries the icon, for a desktop without a menu entry", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  expect(openWindow).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ icon: join(process.resourcesPath, "icon.png") }),
  );
});

test("cancelling Restart leaves the running AppImage open", async () => {
  vi.stubEnv("APPIMAGE", join(root, lastingName));
  vi.spyOn(app, "whenReady").mockResolvedValue();
  const { Successor } = await import("./restart");
  const start = vi.spyOn(Successor.prototype, "start").mockResolvedValue();
  const quit = vi.spyOn(app, "quit");
  const exit = vi.spyOn(app, "exit");
  await startPackaged();
  const restart = on.mock.calls.find(([channel]) => channel === windowChannels.restart)![1];
  contents.executeJavaScript.mockResolvedValueOnce(false);
  vi.useFakeTimers();
  try {
    restart({ sender: contents, senderFrame: contents.mainFrame });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(start).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(contents.executeJavaScript).toHaveBeenCalledExactlyOnceWith(
      "whaleshark.window.prepareRestart(true)",
    );
    contents.executeJavaScript.mockResolvedValueOnce(true);
    restart({ sender: contents, senderFrame: contents.mainFrame });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(start).toHaveBeenCalledOnce();
    expect(quit).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("the window opens again where it was closed", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  expect(openWindow).toHaveBeenLastCalledWith(
    expect.objectContaining({ width: 1440, height: 900 }),
  );
  expect(maximize).not.toHaveBeenCalled();
  windowEvents.emit("ready-to-show");
  mkdirSync(userData, { recursive: true });
  windowEvents.emit("close", {});
  app.emit("will-quit");
  vi.resetModules();
  await import("./main");
  await until(() => openWindow.mock.calls.length === 2, "the second window");
  expect(openWindow).toHaveBeenLastCalledWith(
    expect.objectContaining({ x: 30, y: 40, width: 900, height: 700 }),
  );
  expect(maximize).not.toHaveBeenCalled();
  windowEvents.emit("ready-to-show");
  expect(maximize).toHaveBeenCalledOnce();
});

test("packaged Linux starts visibly with the saved tray, opens the same window and quits normally", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  vi.spyOn(app.commandLine, "hasSwitch").mockImplementation((name) => name === "in-background");
  trayCheck.mockResolvedValue(true);
  const folder = join(root, "app", "whaleshark");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "background.json"), JSON.stringify({ on: true, told: false }));
  await startPackaged();
  await until(
    () => contents.send.mock.calls.some(([channel]) => channel === backgroundChannels.changed),
    "the Linux tray",
  );
  windowEvents.emit("ready-to-show");
  expect(show).toHaveBeenCalledOnce();
  expect(createFromPath).toHaveBeenCalledWith(join(process.resourcesPath, "icon.png"));
  expect(resizeTray).toHaveBeenCalledWith({ width: 24, height: 24, quality: "best" });
  expect(trayMenu).toHaveBeenCalledOnce();
  const items = trayMenu.mock.calls[0]![0];
  expect(items.map((item) => item.label)).toEqual(["Open", undefined, "Quit"]);
  expect(items[1]).toEqual({ type: "separator" });
  const preventDefault = vi.fn();
  windowEvents.emit("close", { preventDefault });
  await until(() => hide.mock.calls.length === 1, "the window to hide");
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(contents.send).toHaveBeenCalledWith(backgroundChannels.closed);
  isVisible.mockReturnValue(false);
  items[0]!.click();
  expect(show).toHaveBeenCalledTimes(2);
  expect(focus).toHaveBeenCalledOnce();
  app.emit("second-instance", {}, []);
  expect(focus).toHaveBeenCalledTimes(2);
  expect(openWindow).toHaveBeenCalledOnce();
  app.emit("before-quit");
  windowEvents.emit("close", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  app.emit("will-quit");
  expect(destroyTray).toHaveBeenCalledOnce();
});

test("quitting from the tray before first show keeps the maximised window", async () => {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { ...original, value: "win32" });
    vi.stubEnv("SystemRoot", "");
    vi.spyOn(app, "whenReady").mockResolvedValue();
    const switches = vi
      .spyOn(app.commandLine, "hasSwitch")
      .mockImplementation((name) => name === "in-background");
    const folder = join(root, "app", "whaleshark");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "window-place"), "30,40,900,700,maximised");
    writeFileSync(join(folder, "background.json"), JSON.stringify({ on: true }));
    isMaximized.mockReturnValue(false);
    await startPackaged();
    expect(openWindow).toHaveBeenCalledWith(expect.objectContaining({ show: false }));
    expect(maximize).not.toHaveBeenCalled();
    const quit = vi.spyOn(app, "quit");
    showMessageBox.mockResolvedValueOnce({ response: 1 });
    trayMenu.mock.calls[0]![0].find((item) => item.label === "Quit")!.click();
    await until(() => quit.mock.calls.length === 1, "the confirmed quit");
    app.emit("before-quit");
    windowEvents.emit("close", {});
    app.emit("will-quit");
    windowEvents.removeAllListeners();
    contents.removeAllListeners();
    app.removeAllListeners();
    vi.resetModules();
    switches.mockReturnValue(false);
    await startPackaged();
    expect(openWindow).toHaveBeenLastCalledWith(expect.objectContaining({ show: false }));
    expect(show).not.toHaveBeenCalled();
    expect(maximize).not.toHaveBeenCalled();
    windowEvents.emit("ready-to-show");
    expect(show).toHaveBeenCalledOnce();
    expect(maximize).toHaveBeenCalledOnce();
  } finally {
    isMaximized.mockReturnValue(true);
    Object.defineProperty(process, "platform", original);
  }
});

test("starting the app again shows its own window, also when another comes first", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  const other = { isMinimized: () => false, isVisible: () => true, show: vi.fn(), focus: vi.fn() };
  getAllWindows.mockReturnValue([other]);
  app.emit("second-instance", {}, []);
  expect(focus).toHaveBeenCalledOnce();
  expect(other.focus).not.toHaveBeenCalled();
  windowEvents.emit("closed");
  app.emit("second-instance", {}, []);
  expect(focus).toHaveBeenCalledOnce();
});

test("no key of the packaged app closes or reloads its window", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  const [menu] = setApplicationMenu.mock.calls[0]![0];
  expect(new Set(menu!.submenu.map(({ role }) => role))).toEqual(
    new Set(["resetZoom", "zoomIn", "zoomOut", "togglefullscreen"]),
  );
});

const ctrlQ = {
  type: "keyDown",
  key: "q",
  code: "KeyQ",
  isAutoRepeat: false,
  control: true,
  shift: false,
  alt: false,
  meta: false,
};

test("one Ctrl+Q in any page of the app is kept from it, quits nothing and shows how to quit", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  const quit = vi.spyOn(app, "quit");
  await startPackaged();
  const other = new EventEmitter();
  for (const page of [contents, other]) app.emit("web-contents-created", {}, page);
  const press = (page: EventEmitter) => {
    const preventDefault = vi.fn();
    page.emit("before-input-event", { preventDefault }, ctrlQ);
    expect(preventDefault).toHaveBeenCalledOnce();
  };
  press(contents);
  expect(contents.send).toHaveBeenLastCalledWith(quitKeyChannels.hint, "hold");
  app.emit("browser-window-blur");
  expect(contents.send).toHaveBeenLastCalledWith(quitKeyChannels.hint, null);
  press(other);
  expect(quit).not.toHaveBeenCalled();
  press(other);
  expect(quit).toHaveBeenCalledOnce();
});

test("the page chooses how Ctrl+Q quits", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  app.emit("web-contents-created", {}, contents);
  const choose = on.mock.calls.find(([channel]) => channel === quitKeyChannels.set)![1];
  choose({ sender: contents, senderFrame: contents.mainFrame }, "twice");
  contents.emit("before-input-event", { preventDefault: vi.fn() }, ctrlQ);
  expect(contents.send).toHaveBeenLastCalledWith(quitKeyChannels.hint, "twice");
});

test("the page is loaded again when its process stops", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  contents.emit("render-process-gone", {}, { reason: "crashed" });
  await until(() => reload.mock.calls.length === 1, "the page to load again");
});

test("the page cannot replace the instance title", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  expect(loadFile).toHaveBeenCalledOnce();
  const preventDefault = vi.fn();
  windowEvents.emit("page-title-updated", { preventDefault }, "Another title");
  expect(preventDefault).toHaveBeenCalledOnce();
});

test("the packaged window allows audio for the file it loads", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  const page = pathToFileURL(loadFile.mock.calls[0]![0]).href;
  expect(page).toMatch(/\/web\/index\.html$/);
  const check = setPermissionCheckHandler.mock.calls[0]![0]!;
  expect(
    check(contents as unknown as WebContents, "media", "file://", {
      requestingUrl: page,
      isMainFrame: true,
      mediaType: "audio",
    }),
  ).toBe(true);
});

test("quitting the app ends the window's pages", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  expect(endPages).not.toHaveBeenCalled();
  app.emit("will-quit");
  expect(endPages).toHaveBeenCalledOnce();
});

test.each([
  ["win32", "windows"],
  ["win32", "wsl"],
  ["linux", undefined],
  ["darwin", undefined],
] as const)("%s with mode %s has exactly one local server", async (platform, mode) => {
  const enabled = platform !== "win32";
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    vi.spyOn(app, "whenReady").mockResolvedValue();
    Object.defineProperty(process, "platform", { ...original, value: platform });
    const socket = vi.spyOn(await import("./socket-carrier"), "socketCarrier");
    const path = vi.spyOn(await import("./data-dir"), "socketPathFor");
    const bundle = vi.spyOn(await import("./carried-server"), "carriedServer");
    const start = vi.spyOn(
      (await import("./server-connection")).ServerConnection.prototype,
      "start",
    );
    const here = vi.spyOn(await import("./wsl/local"), "LinuxHere");
    const phones = vi.spyOn(await import("./wsl/phones"), "LinuxPhones");
    const starter = vi.spyOn(await import("./windows-server-start"), "windowsStart");
    if (!enabled) {
      vi.stubEnv("SystemRoot", "");
      const folder = join(root, "app", "whaleshark");
      mkdirSync(folder, { recursive: true });
      if (mode === "wsl") writeFileSync(join(folder, "windows-server.json"), '{"mode":"wsl"}');
    }
    await startPackaged();
    const args = openWindow.mock.calls[0]![0].webPreferences!.additionalArguments!;
    const startup = args.find((arg) => arg.startsWith(startupSwitch))!;
    expect(JSON.parse(startup.slice(startupSwitch.length))).toMatchObject({
      localServer: true,
      platform: enabled ? "linux" : "windows",
    });
    const data = JSON.parse(startup.slice(startupSwitch.length));
    expect(data.linux).toBe(mode === "wsl" ? true : undefined);
    expect(data.windowsServer).toBe(mode);
    expect(here).toHaveBeenCalledTimes(Number(mode === "wsl"));
    expect(phones).toHaveBeenCalledTimes(Number(mode === "wsl"));
    expect(starter).toHaveBeenCalledTimes(Number(mode === "windows" && process.arch === "x64"));
    const invoke = (channel: string) => handle.mock.calls.find(([key]) => key === channel)?.[1];
    const own = { sender: contents, senderFrame: contents.mainFrame };
    expect(invoke(machinesChannels.list)(own)).toMatchObject([{ id: "local", kind: "local" }]);
    expect(!!invoke(linuxChannels.state)).toBe(mode === "wsl");
    if (mode === "windows") {
      const choose = invoke(windowsServerChannels.choose);
      const selected = invoke(windowsServerChannels.selected);
      expect(choose({ ...own, senderFrame: {} }, "wsl")).toBeUndefined();
      expect(choose({ ...own, sender: {} }, "wsl")).toBeUndefined();
      expect(choose(own, "linux")).toBeUndefined();
      expect(choose(own, "wsl", true)).toBeUndefined();
      expect(selected(own)).toBe("windows");
      expect(choose(own, "wsl")).toEqual({ ok: true });
      expect(selected(own)).toBe("wsl");
      expect(here).not.toHaveBeenCalled();
      await invoke(openLogsChannel)(own);
      expect(openPath).toHaveBeenCalledWith(join(root, ".whaleshark", "logs"));
      for (const action of ["install", "update", "rollback", "enableLinger"])
        expect(await invoke(setupChannels.action)(own, action, "local")).toMatchObject({
          ok: false,
        });
    }
    for (const channel of [backgroundChannels.state, backgroundChannels.set])
      expect(handle.mock.calls.filter(([name]) => name === channel)).toHaveLength(
        Number(platform !== "darwin"),
      );
    expect(trayCheck.mock.calls.length > 0).toBe(platform === "linux");
    expect(trayMenu).not.toHaveBeenCalled();
    for (const action of [path, socket])
      expect(action).toHaveBeenCalledTimes(Number(mode !== "wsl"));
    for (const action of [bundle, menu, installer])
      expect(action).toHaveBeenCalledTimes(Number(enabled));
    expect(start).toHaveBeenCalledOnce();
    if (!enabled) {
      expect(app.setAppUserModelId).toHaveBeenCalledBefore(openWindow);
      expect(app.setDesktopName).not.toHaveBeenCalled();
      expect(JSON.parse(startup.slice(startupSwitch.length))).not.toHaveProperty("carriedServer");
    }
    expect(JSON.parse(startup.slice(startupSwitch.length)).sshMultiplexing).toBe(
      platform !== "win32",
    );
  } finally {
    Object.defineProperty(process, "platform", original);
  }
});

test("MCP defaults to Cancel, Escape declines and a quit request leaves sign-in available", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  const shutdown = vi.fn();
  const install = vi
    .spyOn(await import("./server-bridge"), "installMcpSignInBridge")
    .mockReturnValue(shutdown);
  await startPackaged();
  const [, parent, , , browser] = install.mock.calls[0]!;
  const { signal } = new AbortController();
  const issuer = "https://issuer.example";
  const endpoint = "https://token.example/issue";
  const confirm = () => browser.confirm(issuer, endpoint, signal);
  showMessageBox
    .mockResolvedValueOnce({ response: 0 })
    .mockImplementationOnce(async (_, options) => ({ response: options.cancelId! }))
    .mockImplementationOnce(async (_, options) => ({ response: options.defaultId! }))
    .mockResolvedValueOnce({ response: 1 });
  expect(await confirm()).toBe(false);
  expect(showMessageBox).toHaveBeenCalledWith(
    parent,
    expect.objectContaining({
      detail: `Issuer\n${issuer}\n\nToken endpoint\n${endpoint}`,
      buttons: ["Cancel", "Continue"],
      cancelId: 0,
      defaultId: 0,
      signal,
    }),
  );
  expect(await confirm()).toBe(false);
  expect(await confirm()).toBe(false);
  expect(await confirm()).toBe(true);
  expect(shutdown).not.toHaveBeenCalled();
  app.emit("before-quit");
  expect(shutdown).not.toHaveBeenCalled();
  app.emit("will-quit");
  expect(shutdown).not.toHaveBeenCalled();
});
