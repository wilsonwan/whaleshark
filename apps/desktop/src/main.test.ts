import type {
  BrowserWindowConstructorOptions,
  MenuItemConstructorOptions,
  MessageBoxOptions,
  Session,
  WebContents,
} from "electron";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { startupSwitch } from "./server-channels";
import { instanceFor } from "./instance";
import { setStandIn, standInReady, writeStandInSsh } from "./ssh/stand-in";
import { MachineStore } from "./ssh/store";
import { entry, isAlive, temporaryFolder, until } from "./ssh/test-support";

let root: string;
let remove: () => Promise<void>;
let bin: string;
let userData: string;
const app = Object.assign(new EventEmitter(), {
  commandLine: { getSwitchValue: () => "", hasSwitch: () => false, appendSwitch: vi.fn() },
  requestSingleInstanceLock: () => true,
  setAppUserModelId: vi.fn(),
  setDesktopName: vi.fn(),
  setPath: (_key: string, path: string) => {
    userData = path;
  },
  getVersion: () => "0.0.0",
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
const openWindow = vi.fn<(options: BrowserWindowConstructorOptions) => void>();
const handle = vi.fn();
const showMessageBox =
  vi.fn<(parent: unknown, options: MessageBoxOptions) => Promise<{ response: number }>>();
const windowEvents = new EventEmitter();
const display = { workArea: { x: 0, y: 0, width: 1440, height: 900 } };
const maximize = vi.fn();
const loadFile = vi.fn<(file: string) => void>();
const setPermissionCheckHandler = vi.fn<Session["setPermissionCheckHandler"]>();
const reload = vi.fn();
const focus = vi.fn();
const getAllWindows = vi.fn();
const contents = Object.assign(new EventEmitter(), {
  reload,
  session: { setPermissionCheckHandler, setPermissionRequestHandler: vi.fn() },
  setWindowOpenHandler: vi.fn(),
  isDestroyed: () => false,
  send: vi.fn(),
});
vi.mock("electron", () => ({
  app,
  BrowserWindow: class {
    static getAllWindows = getAllWindows;
    constructor(options: BrowserWindowConstructorOptions) {
      openWindow(options);
    }
    on = windowEvents.on.bind(windowEvents);
    once = windowEvents.once.bind(windowEvents);
    isDestroyed = () => false;
    getNormalBounds = () => ({ x: 30, y: 40, width: 900, height: 700 });
    isMaximized = () => true;
    isFullScreen = () => false;
    isMinimized = () => false;
    isVisible = () => true;
    focus = focus;
    maximize = maximize;
    webContents = contents;
    loadFile = loadFile;
  },
  ipcMain: { on: vi.fn(), handle },
  Menu: { buildFromTemplate: (template: unknown) => template, setApplicationMenu },
  dialog: { showMessageBox },
  nativeTheme: {},
  net: {},
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  screen: { getPrimaryDisplay: () => display, getAllDisplays: () => [display] },
  session: {},
  protocol: { registerSchemesAsPrivileged: vi.fn() },
  shell: {},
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

test("the window opens again where it was closed", async () => {
  vi.spyOn(app, "whenReady").mockResolvedValue();
  await startPackaged();
  expect(openWindow).toHaveBeenLastCalledWith(
    expect.objectContaining({ width: 1440, height: 900 }),
  );
  expect(maximize).not.toHaveBeenCalled();
  mkdirSync(userData, { recursive: true });
  windowEvents.emit("close", {});
  app.emit("will-quit");
  vi.resetModules();
  await import("./main");
  await until(() => openWindow.mock.calls.length === 2, "the second window");
  expect(openWindow).toHaveBeenLastCalledWith(
    expect.objectContaining({ x: 30, y: 40, width: 900, height: 700 }),
  );
  expect(maximize).toHaveBeenCalledOnce();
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
    new Set(["resetZoom", "zoomIn", "zoomOut", "togglefullscreen", "quit"]),
  );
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
  ["win32", false],
  ["linux", true],
] as const)("%s starts a local server only where it can run", async (platform, enabled) => {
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
    if (!enabled) vi.stubEnv("SystemRoot", "");
    await startPackaged();
    const args = openWindow.mock.calls[0]![0].webPreferences!.additionalArguments!;
    const startup = args.find((arg) => arg.startsWith(startupSwitch))!;
    expect(JSON.parse(startup.slice(startupSwitch.length))).toMatchObject({
      localServer: true,
      platform: enabled ? "linux" : "windows",
    });
    expect(JSON.parse(startup.slice(startupSwitch.length)).linux).toBe(enabled ? undefined : true);
    for (const action of [path, socket, bundle, menu, installer])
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

test("MCP confirmation defaults to Cancel, Escape declines and quitting stops sign-in", async () => {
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
  expect(shutdown).toHaveBeenCalledTimes(1);
});
