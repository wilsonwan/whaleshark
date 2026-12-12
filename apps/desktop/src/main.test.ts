import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";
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
  setDesktopName: vi.fn(),
  setPath: (_key: string, path: string) => {
    userData = path;
  },
  getVersion: () => "0.0.0",
  getPath: (key: string) => (key === "appData" ? join(root, "app") : userData),
  isReady: () => false,
  whenReady: () => new Promise<void>(() => {}),
  exit: () => {},
  quit: () => {},
});
vi.mock("electron", () => ({
  app,
  BrowserWindow: class {},
  ipcMain: {},
  nativeTheme: {},
  net: {},
  screen: {},
  session: {},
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
  vi.stubEnv("XDG_RUNTIME_DIR", join(root, "run"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.argv.push(`--data-dir=${join(root, "data")}`);
  before = exitListeners();
});
afterEach(async () => {
  app.emit("will-quit");
  endProcess();
  app.removeAllListeners();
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

/** What the process does as it exits, for the listeners the app added. */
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
