import { EventEmitter } from "node:events";
import { setImmediate as tick } from "node:timers/promises";
import type { BrowserWindow } from "electron";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { browsers } from "./views";
import { address } from "./address";
import type { Target } from "./forwards";

const origin = "http://127.0.0.1:5050";
const target = { machine: "local", session: "abc", route: 1 };
const load = { ...target, action: "load", connection: 1, text: origin };
const rect = { x: 1, y: 2, width: 40, height: 50 };
const contents: Guest[] = [];
class Guest extends EventEmitter {
  url = "";
  title = "🌱".repeat(121);
  dead = false;
  getURL = () => this.url;
  getTitle = () => this.title;
  isDestroyed = () => this.dead;
  setWindowOpenHandler = vi.fn();
  setWebRTCIPHandlingPolicy = vi.fn();
  setZoomMode = vi.fn();
  setZoomFactor = vi.fn();
  focus = vi.fn(() => this.emit("focus"));
  loadURL = vi.fn(async (url: string) => {
    this.url = url;
  });
  reload = vi.fn();
  executeJavaScriptInIsolatedWorld = vi.fn(async () => false);
  stop = vi.fn();
  close = vi.fn(() => {
    this.dead = true;
    this.emit("destroyed");
  });
  navigationHistory = {
    canGoToOffset: (n: number) => n === -1 || n === 1,
    getActiveIndex: () => 1,
    getEntryAtIndex: vi.fn((index: number) => ({
      url: index === 0 ? origin + "/before" : "http://127.0.0.1:9999",
    })),
    goToOffset: vi.fn(),
  };
  finish() {
    this.emit("did-navigate", {}, this.url);
    this.emit("dom-ready");
    this.emit("did-finish-load");
  }
}
class Native {
  webContents = new Guest();
  setBackgroundColor = vi.fn();
  setVisible = vi.fn();
  setBounds = vi.fn();
  options: unknown;
  constructor(options: unknown) {
    this.options = options;
    contents.push(this.webContents);
  }
}
function partition() {
  return Object.assign(new EventEmitter(), {
    getPreloadScripts: () => [],
    setProxy: vi.fn(),
    forceReloadProxyConfig: vi.fn(),
    resolveProxy: vi.fn((url: string) =>
      [origin, origin.replace("http", "ws")].includes(url) ? "DIRECT" : "PROXY 127.0.0.1:5000",
    ),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() },
    closeAllConnections: vi.fn(),
    clearAuthCache: vi.fn(),
    clearCache: vi.fn(),
    clearData: vi.fn(),
    clearStorageData: vi.fn(),
  });
}
const fromPartition = vi.fn((_name: string) => partition());
vi.mock("electron", () => ({
  app: { isPackaged: true },
  get WebContentsView() {
    return Native;
  },
  session: { fromPartition: (name: string) => fromPartition(name) },
}));
vi.mock("./network", async (original) => ({
  ...(await original<typeof import("./network")>()),
  sink: async () => ({ port: 5000, close: vi.fn() }),
}));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.useRealTimers();
  vi.clearAllMocks();
  contents.length = 0;
});
function setup() {
  const win = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      send: vi.fn(),
      getZoomFactor: () => 2,
      isDestroyed: () => false,
      focus: vi.fn(),
    }),
    isDestroyed: () => false,
    getContentSize: () => [100, 100],
    contentView: { addChildView: vi.fn((_view: Native) => {}), removeChildView: vi.fn() },
  });
  const route = new AbortController();
  let connected = true;
  const forwards = {
    watch: vi.fn(),
    request: vi.fn(),
    select: vi.fn((_target: Target, c: number, text: string) => {
      const url = address(text, true);
      if (url && c === 1) return { url, current: () => connected, signal: route.signal };
    }),
  };
  const b = browsers(win as unknown as BrowserWindow, forwards, 4000);
  cleanups.push(b.close);
  const last = () => win.webContents.send.mock.calls.at(-1)![1];
  const command = (action: string, patch: object = {}) =>
    b.request({ ...target, view: last().view, load: last().load, action, ...patch });
  return {
    ...b,
    forwards,
    win,
    last,
    command,
    route,
    disconnect() {
      connected = false;
      b.sync();
    },
  };
}
test("a visible view follows zoom and checks keys, placement and every history destination", async () => {
  const b = setup();
  await b.request({
    action: "bindings",
    bindings: [{ key: "k", ctrl: true, alt: false, shift: false }],
  });
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  const native = b.win.contentView.addChildView.mock.calls[0]![0];
  expect(native.options).toMatchObject({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      webSecurity: true,
      nodeIntegration: false,
      devTools: false,
      disableDialogs: true,
      focusOnNavigation: false,
    },
  });
  expect(wc.loadURL).toHaveBeenCalledWith(origin + "/");
  wc.finish();
  expect(b.last()).toMatchObject({
    title: "🌱".repeat(120),
    state: "loaded",
    back: true,
    forward: false,
  });
  await b.command("place", { rect });
  expect(native.setBounds).toHaveBeenCalledWith({ x: 2, y: 4, width: 80, height: 96 });
  await b.command("focus");
  const key = () =>
    wc.emit(
      "before-input-event",
      { preventDefault: vi.fn() },
      { type: "keyDown", key: "k", control: true, alt: false, shift: false },
    );
  key();
  expect(b.last().shortcut).toBe(0);
  await b.command("place", { rect: { ...rect, x: Infinity } });
  expect(b.win.webContents.focus).toHaveBeenCalledOnce();
  const count = b.win.webContents.send.mock.calls.length;
  key();
  expect(b.win.webContents.send.mock.calls).toHaveLength(count);
  await b.command("forward");
  await b.command("back");
  expect(wc.navigationHistory.goToOffset).toHaveBeenCalledExactlyOnceWith(-1);
  wc.url = origin + "/#part";
  wc.emit("did-navigate-in-page", {}, wc.url, true);
  expect(b.last().address).toBe(wc.url);
  const old = b.last();
  await b.command("reload");
  expect(wc.reload).toHaveBeenCalledOnce();
  wc.finish();
  await b.command("place", { rect, load: old.load });
  await b.command("dismiss", { view: old.view + 1 });
  expect(native.setVisible).toHaveBeenLastCalledWith(false);
  expect(wc.dead).toBe(false);
  await b.command("dismiss");
  expect(wc.close).toHaveBeenCalledWith({ waitForBeforeUnload: false });
  expect(b.forwards.request).not.toHaveBeenCalled();
});
test("late failures cannot retire a replacement, or outlive a route", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  const failure = defer();
  wc.loadURL.mockReturnValueOnce(failure.promise);
  await b.request({ ...load, text: origin + "/old" });
  await b.request({ ...load, text: origin + "/new" });
  wc.finish();
  failure.reject(Error("private"));
  wc.emit("did-fail-load", {}, -2, "private", origin + "/old", true);
  await tick();
  expect(b.last()).toMatchObject({ address: origin + "/new", state: "loaded" });
  b.route.abort();
  expect(wc.dead).toBe(true);
  expect(b.last().state).toBe("offline");
});
test("the least recently displayed view yields a cleared slot even across equal raw ids", async () => {
  const b = setup();
  for (const machine of ["local", "aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"]) {
    await b.request({ ...load, machine });
    await tick();
    contents.at(-1)!.finish();
  }
  const local = (await b.request({ ...target, action: "status" })) as {
    view: number;
    load: number;
  };
  await b.request({ ...target, view: local.view, load: local.load, action: "place", rect });
  const second = fromPartition.mock.results[1]!.value;
  const ready = defer();
  second.clearData.mockReturnValueOnce(ready.promise);
  await b.request({ ...load, session: "next" });
  await tick();
  expect(contents).toHaveLength(4);
  expect(contents[1]!.dead).toBe(true);
  expect(contents[0]!.dead).toBe(false);
  expect(await b.request({ ...target, machine: "aaaaaaaaaaaa", action: "status" })).toMatchObject({
    state: "evicted",
  });
  ready.resolve();
  await tick();
  expect(contents).toHaveLength(5);
  expect(fromPartition).toHaveBeenCalledTimes(4);
  expect(new Set(fromPartition.mock.calls.map(([name]) => name)).size).toBe(4);
  for (const [name] of fromPartition.mock.calls) expect(name).toMatch(/^[a-f0-9]{32}$/);
  expect(second.closeAllConnections).toHaveBeenCalledTimes(2);
  expect(second.clearStorageData).toHaveBeenCalledOnce();
  expect(second.clearCache).toHaveBeenCalledOnce();
  expect(second.clearAuthCache).toHaveBeenCalledOnce();
  b.disconnect();
  expect(contents.every((c) => c.dead)).toBe(true);
});
test("a failed clean retires the partition and pending starts cannot outlive the UI", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  fromPartition.mock.results[0]!.value.clearStorageData.mockRejectedValueOnce(Error("private"));
  await b.command("dismiss");
  await tick();
  await b.request(load);
  await tick();
  expect(fromPartition).toHaveBeenCalledTimes(2);
  await b.request({ ...load, session: "waiting" });
  b.win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  await tick();
  expect(contents).toHaveLength(2);
  expect(contents.every((c) => c.dead)).toBe(true);
});
test("a silent service expires at thirty seconds, and a renderer failure closes the view", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const b = setup();
  await b.request(load);
  await tick();
  await vi.advanceTimersByTimeAsync(29999);
  expect(b.last().state).toBe("loading");
  await vi.advanceTimersByTimeAsync(1);
  expect(b.last().state).toBe("timeout");
  await b.request(load);
  await tick();
  contents.at(-1)!.emit("render-process-gone");
  expect(b.last().state).toBe("failed");
});
test("no reserved port, malformed load or stale connection reaches a view", async () => {
  const b = setup();
  for (const patch of [
    { text: "http://127.0.0.1:4000" },
    { text: "http://127.0.0.1:5000" },
    { route: 0 },
    { connection: 2 },
    { session: "" },
    { machine: "all" },
    { extra: 1 },
    { text: "x".repeat(2049) },
  ]) {
    await b.request({ ...load, ...patch });
    await tick();
  }
  expect(contents).toEqual([]);
});

function defer() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
