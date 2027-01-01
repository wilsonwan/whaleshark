import { createServer } from "node:http";
import { EventEmitter, once } from "node:events";
import { duplexPair, PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import type { BrowserActInput } from "@whaleshark/protocol";
import type { BrowserWindow } from "electron";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { browsers } from "./views";
import { address } from "./address";
import { Forwards, type Target } from "./forwards";
import { Socket, type Server } from "node:net";
import { platformFor } from "../platform";
import type { ServerConnection } from "../server-connection";
import type { BrowserShares, FilmedLine, Filmer } from "./shares";
import { sshTransport, type SshCarrierDeps } from "../ssh/carrier";
import type { SshLinks } from "../ssh/link";
import type { MachineRegistry } from "../ssh/machines";
import { entry, fakeSpawn } from "../ssh/test-support";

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
  isLoadingMainFrame = vi.fn(() => false);
  setWindowOpenHandler = vi.fn();
  setWebRTCIPHandlingPolicy = vi.fn();
  setZoomMode = vi.fn();
  setBackgroundThrottling = vi.fn();
  setZoomFactor = vi.fn();
  enableDeviceEmulation = vi.fn();
  disableDeviceEmulation = vi.fn();
  scheme?: string;
  startup?: { width: number; height: number; scheme?: string };
  width = 0;
  height = 0;
  debugger = {
    isAttached: () => true,
    sendCommand: vi.fn(async (_method: string, media: { features: { value: string }[] }) => {
      await Promise.resolve();
      this.scheme = media.features[0]?.value;
    }),
  };
  focus = vi.fn(() => this.emit("focus"));
  loadURL = vi.fn(async (url: string) => {
    this.startup = { width: this.width, height: this.height, scheme: this.scheme };
    this.url = url;
  });
  reload = vi.fn();
  findInPage = vi.fn((): number => this.findInPage.mock.calls.length);
  stopFindInPage = vi.fn();
  executeJavaScriptInIsolatedWorld = vi.fn(async (): Promise<unknown> => false);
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
  setBounds = vi.fn(({ width, height }: { width: number; height: number }) => {
    Object.assign(this.webContents, { width, height });
  });
  getBounds = () => ({ x: 0, y: 0, width: 960, height: 540 });
  options: unknown;
  constructor(options: unknown) {
    this.options = options;
    contents.push(this.webContents);
  }
}
function partition(pageOrigin = origin, alternate?: string) {
  return Object.assign(new EventEmitter(), {
    getPreloadScripts: () => [],
    setProxy: vi.fn(),
    forceReloadProxyConfig: vi.fn(),
    resolveProxy: vi.fn((url: string) =>
      [
        alternate,
        alternate?.replace("http", "ws"),
        pageOrigin,
        pageOrigin.replace("http", "ws"),
        "http://127.0.0.1:6060",
        "ws://127.0.0.1:6060",
      ].includes(url)
        ? "DIRECT"
        : "PROXY 127.0.0.1:5000",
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
  screen: { getDisplayMatching: () => ({ scaleFactor: 2 }) },
  get WebContentsView() {
    return Native;
  },
  session: { fromPartition: (name: string) => fromPartition(name) },
}));
vi.mock("./website-network", () => ({
  websiteNetwork: async () => vi.fn(),
  websitePort: () => false,
}));
vi.mock("./network", async (original) => ({
  ...(await original<typeof import("./network")>()),
  sink: async () => ({ port: 5000, close: vi.fn() }),
}));

const filmPage = vi.fn<typeof import("./film").filmPage>();
vi.mock("./film", () => ({
  filmPage: (...args: Parameters<typeof filmPage>) => filmPage(...args),
}));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.useRealTimers();
  vi.clearAllMocks();
  contents.length = 0;
});
function fakeWindow() {
  const win = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      send: vi.fn(),
      getZoomFactor: () => 2,
      isDestroyed: () => false,
      focus: vi.fn(),
    }),
    isDestroyed: () => false,
    isVisible: (): boolean => true,
    isMinimized: () => false,
    getContentSize: () => [100, 100],
    getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
    contentView: { addChildView: vi.fn((_view: Native) => {}), removeChildView: vi.fn() },
  });
  return win;
}
function sharing() {
  let read!: BrowserShares["read"];
  let act: BrowserShares["act"] | undefined;
  let film: Filmer | undefined;
  const withdraw = vi.fn();
  const closed = vi.fn();
  const browser: NonNullable<ServerConnection["browser"]> = (
    _session,
    _agent,
    handler,
    update,
    actor,
    filmer,
  ) => {
    act = actor;
    film = filmer;
    read = handler;
    queueMicrotask(() => update("shared"));
    return (state) => {
      withdraw();
      update("stopped");
      if (state === "retained") return closed;
    };
  };
  return {
    browser,
    withdraw,
    closed,
    act: (input: BrowserActInput, signal = new AbortController().signal) =>
      act?.({ input, generation: "1".repeat(32), session: target.session }, signal),
    film: (line: FilmedLine, signal = new AbortController().signal) => film?.(line, signal),
    read: (signal = new AbortController().signal) =>
      read({ from: 0, part: "text", generation: "1".repeat(32), session: target.session }, signal),
  };
}
function setup(browser?: ServerConnection["browser"], preview = true) {
  const win = fakeWindow();
  const route = new AbortController();
  let connected = true;
  const select = vi.fn((_target: Target, c: number, text: string) => {
    const url = address(text, true);
    if (url && c === 1)
      return { browser, preview, url, current: () => connected, signal: route.signal };
  });
  const forwards = {
    watch: vi.fn(),
    request: vi.fn(),
    select,
    website: vi.fn<Forwards["website"]>((_scope, c, url) =>
      c === 1
        ? {
            url,
            website: true,
            current: () => connected,
            signal: route.signal,
            browser: undefined,
            preview: true,
          }
        : undefined,
    ),
    selectAgent: vi.fn<Forwards["selectAgent"]>(async (scope, connection, text) =>
      select(scope, connection, text),
    ),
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
  wc.emit("did-fail-load", {}, -2, "private", origin + "/new", true);
  wc.emit("did-fail-load", {}, -2, "private", origin + "/old", true);
  await tick();
  expect(b.last()).toMatchObject({ address: origin + "/new", state: "loaded" });
  expect(wc.dead).toBe(false);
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

function defer<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("a previous document cannot finish the pending navigation or cancel its deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  wc.emit("did-start-navigation", {
    isMainFrame: true,
    isSameDocument: false,
    url: origin + "/next",
  });
  wc.emit("did-finish-load");
  expect(b.last().state).toBe("loading");
  await vi.advanceTimersByTimeAsync(30000);
  expect(b.last().state).toBe("timeout");
});

test("a link that only downloads leaves the page as it is", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  await b.command("place", { rect });
  const follow = (path: string) =>
    wc.emit("did-start-navigation", { isMainFrame: true, url: origin + path });

  follow("/report");
  wc.isLoadingMainFrame.mockReturnValueOnce(true);
  wc.emit("did-stop-loading");
  await tick();
  expect(b.last().state).toBe("loading");
  wc.emit("did-stop-loading");
  await tick();
  expect(b.last()).toMatchObject({ state: "loaded", address: origin + "/" });
  vi.advanceTimersByTime(30_000);
  await b.command("reload");
  expect(wc.reload).toHaveBeenCalledOnce();

  wc.finish();
  follow("/gone");
  wc.url = origin + "/gone";
  wc.emit("did-stop-loading");
  await tick();
  expect(b.last().state).toBe("loading");
  vi.advanceTimersByTime(30_000);
  expect(b.last().state).toBe("timeout");
});
test("a written address that only downloads leaves the page as it is", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  wc.loadURL.mockImplementationOnce(async () => {
    wc.emit("did-stop-loading");
    throw Error("private");
  });
  await b.request({ ...load, text: origin + "/report" });
  await tick();
  expect(b.last()).toMatchObject({ state: "loaded", address: origin + "/" });
});
test("a page that fails to load again does not stay", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  await b.command("reload");
  wc.emit("did-fail-load", {}, -102, "private", origin + "/", true);
  wc.emit("did-stop-loading");
  await tick();
  expect(b.last().state).toBe("failed");
});
test("the document still reports blocked navigation after a toolbar fragment change", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  let block!: () => void;
  wc.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      block = () => resolve(true);
    }),
  );
  wc.finish();
  const text = origin + "/#hash";
  await b.request({ ...load, text });
  wc.emit("did-navigate-in-page", {}, text, true);
  expect(b.last().state).toBe("loaded");
  block();
  await tick();
  expect(b.last()).toMatchObject({ state: "blocked", address: text });
});

test("the first thirty seconds include partition preparation", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const b = setup();
  const prepared = defer();
  const p = partition();
  p.setProxy.mockReturnValue(prepared.promise);
  fromPartition.mockReturnValueOnce(p);
  await b.request(load);
  await vi.advanceTimersByTimeAsync(29000);
  expect(contents).toHaveLength(0);
  prepared.resolve();
  await tick();
  expect(contents[0]!.loadURL).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(999);
  expect(b.last().state).toBe("loading");
  await vi.advanceTimersByTimeAsync(1);
  expect(b.last().state).toBe("timeout");
  expect(contents[0]!.dead).toBe(true);
});

test("reserved ports and oversized input leave the safe view in place", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.title = "x".repeat(121);
  wc.finish();
  expect(b.last().title).toBe("x".repeat(120));
  for (const port of [4000, 5000]) {
    expect(await b.request({ ...load, text: "http://127.0.0.1:" + port })).toBeUndefined();
    expect(wc.dead).toBe(false);
  }
  b.forwards.select.mockClear();
  await b.request({ ...load, text: "x".repeat(2049) });
  expect(b.forwards.select).not.toHaveBeenCalled();
  expect(b.last().state).toBe("loaded");
  wc.url = "http://127.0.0.1:4000/";
  await b.command("reload");
  expect(wc.reload).not.toHaveBeenCalled();
  expect(wc.dead).toBe(true);
});

test("only the latest 128 notices remain after teardown", async () => {
  const b = setup();
  for (let i = 0; i < 129; i++) {
    await b.request({ ...load, session: String(i) });
    await tick();
    contents.at(-1)!.emit("render-process-gone");
  }
  const status = (session: string) => b.request({ ...target, session, action: "status" });
  expect(await status("0")).toBeUndefined();
  expect(await status("1")).toMatchObject({ state: "failed" });
  expect(await status("128")).toMatchObject({ state: "failed" });
});

test("membership is rechecked after pinning before creating native contents", async () => {
  const b = setup();
  const ready = defer();
  const p = partition();
  p.forceReloadProxyConfig.mockReturnValue(ready.promise);
  fromPartition.mockReturnValueOnce(p);
  const current = vi.fn(() => true);
  b.forwards.select.mockReturnValueOnce({
    preview: false,
    browser: undefined,
    url: new URL(origin),
    current,
    signal: b.route.signal,
  });
  await b.request(load);
  await tick();
  expect(p.forceReloadProxyConfig).toHaveBeenCalledOnce();
  current.mockReturnValue(false);
  ready.resolve();
  await tick();
  expect(contents).toHaveLength(0);
});

test("showing another native view hides the focused one and restores UI focus", async () => {
  const b = setup();
  for (const session of ["first", "second"]) {
    await b.request({ ...load, session });
    await tick();
    contents.at(-1)!.finish();
    await b.command("place", { rect, session });
    await b.command("focus", { session });
  }
  expect(b.win.contentView.addChildView.mock.calls[0]![0].setVisible).toHaveBeenLastCalledWith(
    false,
  );
  expect(b.win.webContents.focus).toHaveBeenCalledOnce();
});

const latePage = { text: "later", next: null, truncated: false };
const opened = {
  session: target.session,
  generation: "1".repeat(32),
  page: "3".repeat(32),
  url: origin + "/preview",
};

test("a background agent tab reads, acts and films without touching the person's page or storage", async () => {
  const shared = sharing();
  const offer = vi.fn(shared.browser);
  const b = setup(offer);
  await b.request(load);
  await tick();
  const personal = contents[0]!;
  personal.finish();
  personal.executeJavaScriptInIsolatedWorld.mockClear();
  await b.command("place", { rect });
  await b.command("focus");
  const previous = b.last();
  const signal = new AbortController().signal;
  const result = b.openAgent(target, 1, "fixture", opened, signal);
  await tick();
  const page = contents[1]!;
  page.title = "Preview";
  page.finish();
  await expect(result).resolves.toEqual({ url: opened.url, title: "Preview" });
  expect(offer).toHaveBeenCalledOnce();
  expect(offer.mock.calls[0]![6]).toBe(opened.generation);
  expect(b.last()).toMatchObject({ agentPage: opened.page, actions: true, sharing: "shared" });
  expect(b.last().view).not.toBe(previous.view);
  expect(await b.request({ ...target, action: "status" })).toMatchObject({
    view: previous.view,
    address: previous.address,
    load: previous.load,
  });
  expect(await b.request({ ...target, action: "agentPage" })).toMatchObject({
    address: opened.url,
    agentPage: opened.page,
  });
  expect(b.win.contentView.addChildView.mock.calls[0]![0].setVisible).toHaveBeenLastCalledWith(
    true,
  );
  expect(b.win.contentView.addChildView.mock.calls[1]![0].setVisible).not.toHaveBeenCalledWith(
    true,
  );
  expect(b.win.webContents.focus).not.toHaveBeenCalled();
  expect(page.focus).not.toHaveBeenCalled();
  expect(page.startup).toMatchObject({ width: 1280, height: 720 });
  expect(fromPartition).toHaveBeenCalledTimes(2);
  expect(fromPartition.mock.calls[0]![0]).not.toBe(fromPartition.mock.calls[1]![0]);
  page.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(latePage);
  const read = await shared.read();
  expect(read).toMatchObject({ text: "later", url: opened.url });
  page.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(true);
  const url = origin + "/next";
  const navigation = shared.act({ document: read.document!, action: "navigate", url });
  await tick();
  page.finish();
  await expect(navigation).resolves.toMatchObject({ url, changed: true });
  const { page: film, line } = mockFilm();
  await shared.film(line);
  expect(filmPage.mock.calls[0]![0]).toBe(page);
  expect(film.hold).toHaveBeenLastCalledWith(false);
  expect(personal.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  expect(personal.loadURL).toHaveBeenCalledOnce();
  await b.command("dismiss");
  await tick();
  expect(shared.withdraw).toHaveBeenCalledOnce();
  expect(film.close).toHaveBeenCalledOnce();
  expect(page.dead).toBe(true);
  expect(personal.dead).toBe(false);
  expect(fromPartition.mock.results[0]!.value.clearStorageData).not.toHaveBeenCalled();
  expect(fromPartition.mock.results[1]!.value.clearStorageData).toHaveBeenCalledOnce();
  expect(await b.request({ ...target, action: "agentPage" })).toBeUndefined();
  await expect(shared.read()).rejects.toMatchObject({ code: "browser_not_shared" });
});

test("a localhost agent page keeps its successful IPv6 origin and storage on a second open", async () => {
  const ipv6 = "http://[::1]:5050";
  fromPartition.mockReturnValueOnce(partition(origin, ipv6));
  const shared = sharing();
  const b = setup(shared.browser);
  const signal = new AbortController().signal;
  const url = "http://localhost:5050/start";
  const pending = b.openAgent(target, 1, "fixture", { ...opened, url }, signal);
  await tick();
  const first = contents[0]!;
  expect(first.url).toBe(origin + "/start");
  first.emit("did-fail-load", {}, -102, "", first.url, true);
  await tick();
  const page = contents[1]!;
  page.finish();
  await expect(pending).resolves.toMatchObject({ url: ipv6 + "/start" });
  const again = b.openAgent(target, 1, "fixture", { ...opened, url: url + "/next" }, signal);
  await tick();
  page.finish();
  await expect(again).resolves.toMatchObject({ url: ipv6 + "/start/next" });
  expect(contents).toHaveLength(2);
  expect(fromPartition.mock.results[0]!.value.clearData).toHaveBeenCalledOnce();
  expect(shared.withdraw).toHaveBeenCalledOnce();
});

test("switching a local preview from IPv6 to IPv4 preserves a pending stop by the person", async () => {
  const ipv6 = "http://[::1]:5050";
  fromPartition.mockReturnValueOnce(partition(origin, ipv6));
  const shared = sharing();
  const b = setup(shared.browser);
  const signal = new AbortController().signal;
  const open = (url: string) => b.openAgent(target, 1, "fixture", { ...opened, url }, signal);
  const first = open(ipv6 + "/start");
  await tick();
  const page = contents[0]!;
  page.finish();
  await first;
  const { line, flushed } = mockFilm();
  await shared.film(line);
  const next = open("http://localhost:5050/next");
  await tick();
  expect(page.url).toBe(ipv6 + "/next");
  await b.command("stopFilm");
  expect(line.stopped).toHaveBeenCalledOnce();
  page.emit("did-fail-load", {}, -102, "", page.url, true);
  await tick();
  contents[1]!.finish();
  await expect(next).resolves.toMatchObject({ url: origin + "/next" });
  flushed();
  await tick();
  expect(line.ended).toHaveBeenCalledExactlyOnceWith("person");
  expect(b.last().sharing).toBe("shared");
});

test("only an active agent tab with the same generation can be used again", async () => {
  const shared = sharing();
  const b = setup(shared.browser);
  const signal = new AbortController().signal;
  const first = b.openAgent(target, 1, "fixture", opened, signal);
  await tick();
  const page = contents[0]!;
  page.finish();
  await first;
  const url = origin + "/new";
  const second = b.openAgent(target, 1, "fixture", { ...opened, url }, signal);
  await tick();
  page.finish();
  await expect(second).resolves.toMatchObject({ url });
  expect(contents).toHaveLength(1);
  await b.command("unshare");
  expect(page.dead).toBe(false);
  await expect(shared.read()).rejects.toMatchObject({ code: "browser_not_shared" });
  await b.command("share", { agent: "fixture", actions: true });
  expect(b.last().sharing).toBe("stopped");
  await expect(b.openAgent(target, 1, "fixture", opened, signal)).rejects.toMatchObject({
    code: "browser_not_shared",
  });
  expect(page.loadURL).toHaveBeenCalledTimes(2);
  const kept = b.last();
  const next = { ...opened, generation: "2".repeat(32), page: "4".repeat(32) };
  const again = b.openAgent(target, 1, "fixture", next, signal);
  await tick();
  expect(page.dead).toBe(false);
  expect(fromPartition).toHaveBeenCalledTimes(2);
  expect(fromPartition.mock.results[0]!.value.clearData).not.toHaveBeenCalled();
  contents[1]!.finish();
  await again;
  expect(await b.request({ ...target, action: "agentPage" })).toMatchObject([
    { agentPage: opened.page, sharing: "stopped", address: url },
    { agentPage: next.page, sharing: "shared", address: opened.url },
  ]);
  await b.command("dismiss", { view: kept.view, load: kept.load });
  await tick();
  expect(shared.closed).toHaveBeenCalledExactlyOnceWith(true);
  expect(page.dead).toBe(true);
  expect(fromPartition.mock.results[0]!.value.clearData).toHaveBeenCalledOnce();
  expect(fromPartition.mock.results[1]!.value.clearData).not.toHaveBeenCalled();
  expect(await b.request({ ...target, action: "agentPage" })).toMatchObject({
    agentPage: next.page,
    sharing: "shared",
  });
  await b.request({ ...target, route: target.route + 1, action: "closeTab" });
  expect(contents[1]!.dead).toBe(false);
  await b.request({ ...target, action: "closeTab" });
  expect(contents[1]!.dead).toBe(true);
  expect(shared.withdraw).toHaveBeenCalledTimes(2);
  await expect(shared.read()).rejects.toMatchObject({ code: "browser_not_shared" });
});

test("closing Browser closes both pages and withdraws just the agent's access", async () => {
  const shared = sharing();
  const b = setup(shared.browser);
  await b.request(load);
  await tick();
  contents[0]!.finish();
  const pending = b.openAgent(target, 1, "fixture", opened, new AbortController().signal);
  await tick();
  contents[1]!.finish();
  await pending;
  await b.request({ ...target, action: "closeTab" });
  await tick();
  expect(contents.every((wc) => wc.dead)).toBe(true);
  expect(shared.withdraw).toHaveBeenCalledOnce();
  for (const result of fromPartition.mock.results)
    expect(result.value.clearStorageData).toHaveBeenCalledOnce();
  expect(await b.request({ ...target, action: "peek" })).toBeUndefined();
  expect(await b.request({ ...target, action: "agentPage" })).toBeUndefined();
});

test.each(["cancel", "disconnect", "close", "stop"])(
  "an agent load cannot outlive %s",
  async (reason) => {
    const shared = sharing();
    const b = setup(shared.browser);
    const controller = new AbortController();
    const result = b.openAgent(target, 1, "fixture", opened, controller.signal);
    const refused = expect(result).rejects.toMatchObject({
      code: expect.stringMatching(/^browser_/),
    });
    await tick();
    const page = contents[0]!;
    if (reason === "cancel") controller.abort();
    if (reason === "disconnect") b.disconnect();
    if (reason === "close") await b.command("dismiss");
    if (reason === "stop") await b.command("unshare");
    await refused;
    page.finish();
    expect(page.dead).toBe(true);
    expect(shared.withdraw).toHaveBeenCalledOnce();
    expect(await b.request({ ...target, action: "agentPage" })).toBeUndefined();
  },
);

test("an agent cannot evict a person's tab or request another address by bypassing the server", async () => {
  const b = setup(sharing().browser);
  const signal = new AbortController().signal;
  await expect(
    b.openAgent(target, 1, "fixture", { ...opened, url: "https://example.test/" }, signal),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect(b.forwards.selectAgent).not.toHaveBeenCalled();
  for (const session of [target.session, "b", "c", "d"]) await b.request({ ...load, session });
  await tick();
  await expect(b.openAgent(target, 1, "fixture", opened, signal)).rejects.toMatchObject({
    code: "limit_reached",
  });
  expect(contents).toHaveLength(4);
  expect(contents.every((page) => !page.dead)).toBe(true);
});

test("a forwarded agent page uses the server port for results and same-origin navigation", async () => {
  const shared = sharing();
  const b = setup(shared.browser);
  const signal = new AbortController().signal;
  const serverOrigin = "http://127.0.0.1:9090";
  const release = vi.fn();
  b.forwards.selectAgent.mockResolvedValueOnce({
    ...b.forwards.select(target, 1, opened.url)!,
    serverOrigin,
    release,
  });
  const url = serverOrigin + "/preview";
  const result = b.openAgent(target, 1, "fixture", { ...opened, url }, signal);
  await tick();
  const page = contents[0]!;
  page.finish();
  await expect(result).resolves.toMatchObject({ url });
  page.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(latePage);
  const read = await shared.read();
  expect(read.url).toBe(url);
  page.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(true);
  const navigation = shared.act({
    document: read.document!,
    action: "navigate",
    url: serverOrigin + "/test",
  });
  await tick();
  expect(page.loadURL).toHaveBeenLastCalledWith(origin + "/test");
  page.finish();
  await expect(navigation).resolves.toMatchObject({ url: serverOrigin + "/test" });
  await b.command("dismiss");
  expect(release).toHaveBeenCalledOnce();
});

function sessionBrowser(local = false, ssh = false) {
  const scope = local ? target : { ...target, machine: "aaaaaaaaaaaa" };
  const directory = {
    watching: true,
    session: () => "present",
    interrupted: () => undefined,
    allowPortForwardStreams: true,
  };
  const shared = sharing();
  const openPortForward =
    vi.fn<NonNullable<ServerConnection["forwardClient"]>["openPortForward"]>();
  const connection = {
    machine: scope.machine,
    liveConnection: 1,
    directory,
    forwardClient: { features: ["portForwardFamily"], openPortForward },
    browser: shared.browser,
  };
  const direct = { ...connection, machine: target.machine };
  const commands: SshLinks["commands"] = new WeakMap();
  const { spawn, spawned } = fakeSpawn();
  if (ssh) {
    const deps: SshCarrierDeps = {
      env: {},
      log: vi.fn(),
      entry: () => ({ ...entry, id: scope.machine }),
      control: () => ({ ok: true, path: "test.ctl" }),
      hint: async () => undefined,
      openssh: async () => ({ ok: true }),
      live: () => true,
      trackForward: async (child) => {
        await once(child, "close");
      },
      spawn: ((...args: Parameters<typeof spawn>) => {
        const child = spawn(...args);
        Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough() });
        return child;
      }) as typeof spawn,
    };
    commands.set(connection as unknown as ServerConnection, (run) =>
      run({ ...deps, transport: sshTransport(deps) }, true),
    );
  }
  const signal = new AbortController().signal;
  let changed!: () => void;
  const registry = {
    target: (machine: string) => ({
      active: true,
      route: 1,
      signal,
      connection: machine === target.machine ? direct : connection,
    }),
    machines: {
      onChange: (fn: () => void) => {
        changed = fn;
        return () => {};
      },
    },
  };
  const makeServer = (port: number) =>
    Object.assign(new EventEmitter(), {
      listening: true,
      listen: vi.fn(),
      address: () => ({ address: "127.0.0.1", port }),
      close: vi.fn(),
    });
  let server: ReturnType<typeof makeServer> | undefined;
  const listeners: ReturnType<typeof makeServer>[] = [];
  function bind() {
    if (server) return server;
    const listener = makeServer(listeners.length ? 5050 : 6060);
    listeners.push(listener);
    queueMicrotask(() => listener.emit("listening"));
    return listener;
  }
  const win = fakeWindow();
  const forwards = new Forwards({
    registry: registry as unknown as MachineRegistry,
    commands,
    platform: platformFor(local || ssh ? "linux" : "win32"),
    server: () => bind() as unknown as Server,
    log: vi.fn(),
    usesLocalPort: (port) => manager.usesLocalPort(port),
    changed: () => manager.sync(),
    open: (...args) => manager.open(...args),
  });
  const manager = browsers(win as unknown as BrowserWindow, forwards, 4000);
  cleanups.push(() => {
    manager.close();
    forwards.close();
  });
  const preview = (url = "http://localhost:5050/preview") =>
    manager.openAgent(scope, 1, "fixture", { ...opened, url }, signal);
  const list = () => forwards.request({ ...scope, action: "list" });
  async function open(remote: number, local: number) {
    server = makeServer(local);
    const id = await manager.request({ ...scope, action: "create", remote, connection: 1 });
    server.emit("listening");
    const snapshot = await list();
    if (!snapshot || typeof snapshot === "number") throw Error("Expected an open forward");
    const generation = snapshot.rows.find((row) => row.id === id)!.generation;
    await manager.request({ ...scope, action: "open", id, generation });
    await tick();
    return server;
  }
  async function stream(result: "ok" | "empty" | "connect_failed") {
    if (ssh) {
      const [client, socket] = duplexPair();
      listeners
        .at(-1)!
        .emit("connection", Object.assign(socket, { destroySoon: () => socket.destroy() }));
      await tick();
      const { child, args } = spawned.at(-1)!;
      const sent = once(child.stdin, "data");
      client.write("GET /preview HTTP/1.0\r\n\r\n");
      await sent;
      const output = child.stdout as unknown as PassThrough;
      if (result === "ok") {
        client.resume();
        output.write("HTTP/1.0 200 OK\r\n\r\nPreview");
      }
      output.end();
      await tick();
      if (result !== "ok") expect(socket.writableEnded).toBe(false);
      child.end(result === "connect_failed" ? 255 : 0);
      client.destroy();
      await tick();
      const address = args[args.indexOf("-W") + 1];
      return address === "[::1]:5050" ? 6 : address === "127.0.0.1:5050" ? 4 : undefined;
    }
    openPortForward.mockImplementationOnce((_session, _port, endpoint) => {
      queueMicrotask(() => endpoint.destroy());
      return { result: Promise.resolve(result === "empty" ? "ok" : result), reset: vi.fn() };
    });
    listeners.at(-1)!.emit("connection", new Socket());
    await tick();
    return openPortForward.mock.calls.at(-1)![3];
  }
  async function retryFrom(family: 4 | 6) {
    const failed = contents.at(-1)!;
    const count = contents.length;
    expect(await stream("connect_failed")).toBe(family);
    failed.emit("did-fail-load", {}, -324, "ERR_EMPTY_RESPONSE", failed.url, true);
    await vi.waitFor(() => expect(contents).toHaveLength(count + 1));
    const other = family === 4 ? 6 : 4;
    expect(await list()).toMatchObject({ rows: [{ remote: 5050, family: other }] });
    expect(await stream("ok")).toBe(other);
    contents.at(-1)!.finish();
  }
  return {
    scope,
    manager,
    win,
    directory,
    shared,
    changed,
    open,
    listeners,
    list,
    stream,
    retryFrom,
    preview,
  };
}

test("a remote agent preview leaves an unshared local page on the same port intact", async () => {
  const { manager, preview, listeners } = sessionBrowser(false, true);
  await manager.request(load);
  await tick();
  const personal = contents[0]!;
  personal.finish();
  const pending = preview(opened.url);
  await tick();
  contents[1]!.finish();
  await expect(pending).resolves.toMatchObject({ url: opened.url });
  expect(personal.dead).toBe(false);
  expect(fromPartition.mock.results[0]!.value.clearStorageData).not.toHaveBeenCalled();
  expect(listeners[0]!.listen).toHaveBeenCalledWith(expect.objectContaining({ port: 0 }));
});

test("a remote agent preview reopened by its returned address keeps its view and storage", async () => {
  const { preview, listeners } = sessionBrowser();
  const first = preview();
  await tick();
  const page = contents[0]!;
  page.finish();
  const next = (await first).url + "/next";
  const second = preview(next);
  await tick();
  contents.at(-1)!.finish();
  await expect(second).resolves.toMatchObject({ url: next });
  expect(listeners).toHaveLength(1);
  expect(contents).toEqual([page]);
  expect(page.url).toBe("http://127.0.0.1:6060/preview/next");
  expect(fromPartition.mock.results[0]!.value.clearStorageData).not.toHaveBeenCalled();
});

test.each([false, true])(
  "a remote agent preview retries IPv6 and keeps the successful family (multiplexed SSH %s)",
  async (ssh) => {
    const { preview, list, listeners, retryFrom } = sessionBrowser(false, ssh);
    const first = preview();
    await tick();
    expect(await list()).toMatchObject({ rows: [{ remote: 5050, family: 4 }] });
    await Promise.all([
      expect(first).resolves.toMatchObject({ url: "http://[::1]:5050/preview" }),
      retryFrom(4),
    ]);
    expect(await list()).toMatchObject({ rows: [{ remote: 5050, family: 6 }] });
    for (const address of [(await first).url, "http://localhost:5050/preview"]) {
      const again = preview(address);
      await tick();
      contents.at(-1)!.finish();
      await expect(again).resolves.toMatchObject({ url: "http://[::1]:5050/preview" });
    }
    expect(listeners).toHaveLength(2);
    expect(contents).toHaveLength(2);
    expect(fromPartition.mock.results[0]!.value.clearStorageData).toHaveBeenCalledOnce();
  },
);

test.each(["server", "SSH", "personal SSH forward"])(
  "a remote agent preview stays on IPv4 when the service connects but returns no data over %s",
  async (via) => {
    const { preview, listeners, stream, list, manager, scope } = sessionBrowser(
      false,
      via !== "server",
    );
    const personal = via === "personal SSH forward";
    if (personal)
      await manager.request({ ...scope, action: "create", remote: 5050, connection: 1 });
    const first = preview();
    await tick();
    expect(await stream("connect_failed")).toBe(4);
    expect(await stream("empty")).toBe(4);
    const snapshot = await list();
    expect(snapshot).toMatchObject({ rows: [{ remote: 5050, reason: null }] });
    if (personal) expect(snapshot).not.toHaveProperty("rows.0.family");
    else expect(snapshot).toHaveProperty("rows.0.family", 4);
    const failed = contents[0]!;
    failed.emit("did-fail-load", {}, -324, "ERR_EMPTY_RESPONSE", failed.url, true);
    await Promise.all([
      expect(first).rejects.toMatchObject({ code: "browser_unavailable" }),
      tick().then(() => expect(listeners).toHaveLength(1)),
    ]);
    expect(await list()).toMatchObject({ rows: personal ? [{ state: "open" }] : [] });
  },
);

test.each([false, true])(
  "a remote agent preview follows localhost across a restart and ends the old film (multiplexed SSH %s)",
  async (ssh) => {
    const { preview, stream, retryFrom, shared, manager, scope } = sessionBrowser(false, ssh);
    const status = () => manager.request({ ...scope, action: "agentPage" });
    const first = preview();
    await tick();
    expect(await stream("ok")).toBe(4);
    contents[0]!.finish();
    await expect(first).resolves.toMatchObject({ url: opened.url });
    for (const family of [4, 6] as const) {
      const { page, line } = mockFilm();
      await shared.film(line);
      expect(await status()).toMatchObject({ filming: true });
      const current = contents.at(-1);
      const next = preview("http://localhost:5050/next");
      await tick();
      expect(contents.at(-1)).toBe(current);
      expect(line.ended).not.toHaveBeenCalled();
      const host = family === 4 ? "[::1]" : "127.0.0.1";
      await Promise.all([
        expect(next).resolves.toMatchObject({ url: `http://${host}:5050/next` }),
        retryFrom(family),
      ]);
      expect(line.ended).toHaveBeenCalledExactlyOnceWith("failed");
      expect(page.close).toHaveBeenCalledOnce();
      expect(await status()).toMatchObject({ sharing: "shared", filming: undefined });
    }
  },
);

test.each([
  [opened.url, "connect_failed"],
  ["http://localhost:5050/preview", undefined],
] as const)(
  "a remote agent preview does not switch families for %s with forwarding result %s",
  async (url, result) => {
    const { preview, stream, listeners } = sessionBrowser();
    const pending = preview(url);
    await tick();
    if (result) expect(await stream(result)).toBe(4);
    const failed = contents[0]!;
    failed.emit("did-fail-load", {}, -324, "ERR_EMPTY_RESPONSE", failed.url, true);
    await expect(pending).rejects.toMatchObject({ code: "browser_unavailable" });
    expect(listeners).toHaveLength(1);
  },
);

test("a localhost page gets the only connection accepted by an IPv4 server", async () => {
  const server = createServer((_req, res) => res.end("First connection"));
  server.maxConnections = 1;
  server.once("connection", (socket) => socket.once("close", () => server.close()));
  cleanups.push(() => {
    server.close();
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const bound = server.address();
  if (!bound || typeof bound === "string") throw Error("Missing listener");
  const url = `http://127.0.0.1:${bound.port}`;
  fromPartition.mockReturnValueOnce(partition(url));
  const { manager } = sessionBrowser(true);
  expect(await manager.request({ ...load, text: `localhost:${bound.port}` })).toBe(true);
  await tick();
  const response = await fetch(contents[0]!.url);
  expect(await response.text()).toBe("First connection");
});

test.each(["localhost", "port"])("loads an IPv6-only local page from %s", async (input) => {
  const server = createServer((req, res) => res.end("Page " + req.url));
  cleanups.push(() => {
    server.close();
  });
  await once(server.listen(0, "::1"), "listening");
  const bound = server.address();
  if (!bound || typeof bound === "string") throw Error("Missing listener");
  const port = bound.port;
  fromPartition.mockReturnValueOnce(partition(`http://127.0.0.1:${port}`, `http://[::1]:${port}`));
  const { manager } = sessionBrowser(true);
  const text = input === "port" ? String(port) : `http://localhost:${port}/page?q=1#here`;
  expect(await manager.request({ ...load, text })).toBe(true);
  await tick();
  const first = contents[0]!;
  await expect(fetch(first.url)).rejects.toMatchObject({ cause: { code: "ECONNREFUSED" } });
  first.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", first.url, true);
  await vi.waitFor(() => expect(contents[1]?.url).toBeTruthy());
  const url = contents[1]!.url;
  const response = await fetch(url);
  expect(await response.text()).toBe(input === "port" ? "Page /" : "Page /page?q=1");
  expect(new URL(url).hash).toBe(input === "port" ? "" : "#here");
});

test("a refused localhost navigation retries once and keeps the original input", async () => {
  const { manager } = sessionBrowser(true);
  fromPartition.mockReturnValueOnce(partition(origin, "http://[::1]:5050"));
  await manager.request(load);
  await tick();
  const first = contents[0]!;
  first.finish();
  const refusal = Object.assign(Error(), { code: "ERR_CONNECTION_REFUSED" });
  first.loadURL.mockRejectedValueOnce(refusal);
  const text = "localhost:5050/next";
  await manager.request({ ...load, text });
  await tick();
  const second = contents[1]!;
  expect(second.url).toBe("http://[::1]:5050/next");
  second.emit("did-fail-load", {}, -102, "", second.url, true);
  await tick();
  expect(await manager.request({ ...target, action: "peek" })).toMatchObject({
    state: "failed",
    attempted: text,
  });
});

test.each([
  [origin, -102],
  ["localhost:5050", -2],
] as const)("retries refused localhost but not %s on error %i", async (text, code) => {
  fromPartition.mockReturnValueOnce(partition(origin, "http://[::1]:5050"));
  const { manager } = sessionBrowser(true);
  await manager.request({ ...load, text });
  await tick();
  const wc = contents[0]!;
  wc.emit("did-fail-load", {}, code, "", wc.url, true);
  await tick();
  expect(await manager.request({ ...target, action: "peek" })).toMatchObject({ state: "failed" });
  expect(contents).toHaveLength(1);

  await manager.request({ ...load, text: "localhost:5050" });
  await tick();
  const first = contents[1]!;
  expect(first.url).toBe(origin + "/");
  first.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", first.url, true);
  await tick();
  expect(contents[2]?.url).toBe("http://[::1]:5050/");
});

test("a blocked redirect on a new forward keeps the requested port for Reload", async () => {
  const { open, win } = sessionBrowser();
  await open(3000, 5050);
  contents[0]!.finish();
  await open(5173, 6060);
  contents[1]!.emit("will-redirect", {
    isMainFrame: true,
    url: "http://127.0.0.1:9999/",
    preventDefault: vi.fn(),
  });
  expect(win.webContents.send.mock.calls.at(-1)![1]).toMatchObject({
    state: "blocked",
    address: "",
    attempted: "5173",
  });
});

test("a failed second forward keeps its own port for retry before any page commits", async () => {
  const { scope, manager, open, win } = sessionBrowser();
  await open(3000, 5050);
  contents[0]!.finish();
  await open(5173, 6060);
  const loading = win.webContents.send.mock.calls.at(-1)![1];
  const wc = contents[1]!;
  expect(wc.url).toBe("http://127.0.0.1:6060/");
  wc.emit("did-fail-load", {}, -102, "private", wc.url, true);
  await tick();
  const failed = win.webContents.send.mock.calls.at(-1)![1];
  expect(loading).toMatchObject({ state: "loading", address: "", attempted: "5173" });
  expect(failed).toMatchObject({ state: "failed", address: "", attempted: "5173" });
  await manager.request({ ...scope, action: "load", text: failed.attempted, connection: 1 });
  await tick();
  expect(contents[2]!.url).toBe(wc.url);
});

test("Windows loads the session forward and tears it down when the machine withdraws permission", async () => {
  const { scope, manager, win, directory, shared, changed, open } = sessionBrowser();
  const server = await open(80, 5050);
  const wc = contents[0]!;
  expect(wc.loadURL).toHaveBeenCalledWith(origin + "/");
  wc.finish();
  expect(await manager.request({ ...scope, action: "status" })).toMatchObject({ state: "loaded" });
  const { view, load } = win.webContents.send.mock.calls.at(-1)![1];
  await manager.request({ ...scope, view, load, action: "place", rect });
  await manager.request({ ...scope, view, load, action: "share", agent: "fixture" });
  wc.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
    text: "Windows",
    next: null,
    truncated: false,
  });
  expect(await shared.read()).toMatchObject({ text: "Windows", url: origin + "/" });
  const work = defer<typeof latePage>();
  wc.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(work.promise);
  const pending = shared.read();
  directory.allowPortForwardStreams = false;
  changed();
  await expect(pending).rejects.toMatchObject({ code: "browser_not_shared" });
  expect(shared.withdraw).toHaveBeenCalledOnce();
  work.resolve(latePage);
  expect(server.close).toHaveBeenCalledOnce();
  expect(wc.dead).toBe(true);
  expect(await manager.request({ ...scope, action: "status" })).toMatchObject({ state: "offline" });
  await manager.request({ ...scope, action: "load", text: "5050", connection: 1 });
  expect(contents).toHaveLength(1);
});

async function shown(actions = false) {
  const shared = sharing();
  const b = setup(shared.browser);
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  await b.command("place", { rect });
  await b.command("share", { agent: "fixture", ...(actions ? { actions: true } : {}) });
  expect(b.last().sharing).toBe("shared");
  return { b, wc, ...shared };
}

test("share requires an eligible loaded and placed view and a checked command", async () => {
  const shared = sharing();
  const offer = vi.fn(shared.browser);
  const b = setup(offer);
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  await b.command("share", { agent: "fixture" });
  wc.finish();
  await b.command("share", { agent: "fixture" });
  const previous = b.last().load;
  await b.command("reload");
  wc.finish();
  expect(b.last().load).toBeGreaterThan(previous);
  await b.command("place", { rect });
  for (const patch of [
    { agent: "fixture", load: previous },
    { agent: 1 },
    { agent: "" },
    { agent: "fixture", generation: "x" },
    { agent: "fixture", load: 0 },
    { agent: "fixture", view: 2 },
    { agent: "fixture", machine: "bbbbbbbbbbbb" },
  ])
    await b.command("share", patch);
  expect(offer).not.toHaveBeenCalled();
  await b.command("share", { agent: "fixture" });
  await b.command("place", { rect: { ...rect, width: 30 } });
  expect(offer).toHaveBeenCalledOnce();
  await b.command("place", { rect: null });
  await expect(shared.read()).rejects.toMatchObject({ code: "browser_unavailable" });
  await b.command("place", { rect });
  wc.url = origin + "/?private#part";
  wc.emit("did-navigate-in-page", {}, wc.url, true);
  wc.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
    text: "ok",
    next: null,
    truncated: false,
  });
  expect(await shared.read()).toMatchObject({ text: "ok", url: origin + "/" });
  expect(shared.withdraw).not.toHaveBeenCalled();
});

test.each([
  "hide",
  "cover",
  "navigate",
  "reload",
  "abort",
  "off",
  "dismiss",
  "disconnect",
  "crash",
  "route",
  "quit",
  "renderer",
  "replace",
  "evict",
])("a read cannot survive %s, even when its result arrives later", async (reason) => {
  const { b, wc, read, withdraw } = await shown();
  const work = defer<typeof latePage>();
  wc.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(work.promise);
  const controller = new AbortController();
  const pending = read(controller.signal);
  const revoked = !["hide", "cover", "navigate", "reload", "abort"].includes(reason);
  const check = expect(pending).rejects.toMatchObject({
    code: revoked ? "browser_not_shared" : "browser_unavailable",
  });
  switch (reason) {
    case "hide":
      b.win.emit("hide");
      break;
    case "cover":
      await b.command("place", { rect: null });
      await b.command("place", { rect });
      break;
    case "navigate":
      wc.emit("did-navigate-in-page", {}, wc.url, true);
      break;
    case "reload":
      await b.command("reload");
      break;
    case "abort":
      controller.abort();
      break;
    case "off":
      await b.command("unshare");
      break;
    case "dismiss":
      await b.command("dismiss");
      break;
    case "disconnect":
      b.disconnect();
      break;
    case "crash":
      wc.emit("render-process-gone");
      break;
    case "route":
      b.route.abort();
      break;
    case "quit":
      b.close();
      break;
    case "renderer":
      b.win.webContents.emit("render-process-gone");
      break;
    case "replace":
      await b.request({ ...load, text: "http://127.0.0.1:5051/" });
      break;
    case "evict":
      for (let i = 0; i < 4; i++) await b.request({ ...load, session: String(i) });
      break;
  }
  expect(withdraw).toHaveBeenCalledTimes(revoked ? 1 : 0);
  work.resolve(latePage);
  await check;
});
test("a malformed page cannot advance the read offset", async () => {
  const { wc, read } = await shown();
  wc.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
    text: "ok",
    next: 3,
    truncated: true,
  });
  await expect(read()).rejects.toMatchObject({ code: "browser_unavailable" });
});

test("one read occupies the pane until Chromium returns or the view is retired", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { b, wc, read, withdraw } = await shown();
  const work = defer<typeof latePage>();
  wc.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(work.promise);
  const pending = read();
  const check = expect(pending).rejects.toMatchObject({ code: "timed_out" });
  await expect(read()).rejects.toMatchObject({ code: "limit_reached" });
  await vi.advanceTimersByTimeAsync(15000);
  await check;
  expect(b.last().state).toBe("timeout");
  expect(withdraw).toHaveBeenCalledOnce();
  expect(wc.dead).toBe(true);
  work.resolve(latePage);
});

test("a result rechecks current window visibility even without a hide event", async () => {
  const { b, wc, read } = await shown();
  const work = defer<typeof latePage>();
  wc.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(work.promise);
  const pending = read();
  vi.spyOn(b.win, "isVisible").mockReturnValue(false);
  work.resolve(latePage);
  await expect(pending).rejects.toMatchObject({ code: "browser_unavailable" });
});

async function control() {
  const guest = await shown(true);
  expect(guest.b.last().actions).toBe(true);
  const current = async () => {
    guest.wc.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(latePage);
    const { document } = await guest.read();
    expect(document).toMatch(/^[a-f0-9]{32}$/);
    return document!;
  };
  const document = await current();
  guest.wc.executeJavaScriptInIsolatedWorld.mockClear();
  return {
    ...guest,
    document,
    current,
    scroll: { document, action: "scroll", direction: "down" } as const,
  };
}

test("control requires a fresh offer and a read from this document", async () => {
  const { b, wc, act, current, document, scroll } = await control();
  await b.command("unshare");
  await b.command("share", { agent: "fixture" });
  expect(b.last().actions).toBeUndefined();
  expect(act(scroll)).toBeUndefined();
  await b.command("share", { agent: "fixture", actions: true });
  expect(act(scroll)).toBeUndefined();
  await b.command("unshare");
  await b.command("share", { agent: "fixture", actions: true });
  await expect(act(scroll)).rejects.toMatchObject({ code: "not_found" });
  const next = await current();
  expect(next).not.toBe(document);
  wc.emit("did-navigate-in-page", {}, wc.url, true);
  await expect(act({ ...scroll, document: next })).rejects.toMatchObject({ code: "not_found" });
  expect(await current()).not.toBe(next);
});

test("only a cleared overlay permits a waiting action, with a single occupied slot", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { b, wc, act, read, scroll } = await control();
  await b.command("place", { rect: null });
  const stale = expect(act({ ...scroll, document: "a".repeat(32) })).rejects.toMatchObject({
    code: "not_found",
  });
  await vi.advanceTimersByTimeAsync(500);
  await stale;
  const waiting = act(scroll);
  const refused = expect(waiting).rejects.toMatchObject({ code: "browser_unavailable" });
  await vi.advanceTimersByTimeAsync(500);
  await refused;
  expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  const action = act(scroll);
  await expect(act(scroll)).rejects.toMatchObject({ code: "limit_reached" });
  wc.executeJavaScriptInIsolatedWorld
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce("done")
    .mockResolvedValueOnce(true);
  await b.command("place", { rect });
  await expect(read()).rejects.toMatchObject({ code: "limit_reached" });
  await expect(action).resolves.toMatchObject({ changed: false, url: origin + "/" });
  expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(3);
});

test.each(["back", "reload", "navigate"] as const)(
  "a checked %s waits for the successor to load and be placed",
  async (action) => {
    const { b, wc, act, document, scroll } = await control();
    wc.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    await expect(act({ action: "forward", document })).rejects.toMatchObject({
      code: "not_allowed",
    });
    await expect(
      act({ action: "navigate", document, url: "http://127.0.0.1:9999/" }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    expect(wc.loadURL).toHaveBeenCalledOnce();
    const url = origin + "/next?private#more";
    const pending = act(action === "navigate" ? { document, action, url } : { document, action });
    await tick();
    if (action === "back") {
      expect(wc.navigationHistory.goToOffset).toHaveBeenCalledExactlyOnceWith(-1);
      wc.url = origin + "/before";
      wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false, url: wc.url });
    }
    if (action === "reload") expect(wc.reload).toHaveBeenCalledOnce();
    if (action === "navigate") expect(wc.loadURL).toHaveBeenLastCalledWith(url);
    wc.finish();
    await b.command("place", { rect });
    await expect(pending).resolves.toEqual({
      url: origin + { reload: "/", navigate: "/next", back: "/before" }[action],
      title: "🌱".repeat(120),
      changed: action !== "reload",
    });
    await expect(act(scroll)).rejects.toMatchObject({ code: "not_found" });
  },
);

test.each(["off", "abort", "hidden", "timer", "manual", "blocked", "route"] as const)(
  "an action interrupted by %s never retries or reports late success",
  async (reason) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { b, wc, act, scroll } = await control();
    const work = defer<boolean>();
    wc.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(work.promise);
    const controller = new AbortController();
    const pending = act(scroll, controller.signal);
    const check = expect(pending).rejects.toMatchObject({
      code:
        reason === "off" || reason === "route"
          ? "browser_not_shared"
          : reason === "timer"
            ? "timed_out"
            : reason === "blocked"
              ? "not_allowed"
              : "browser_unavailable",
    });
    switch (reason) {
      case "off":
        await b.command("unshare");
        break;
      case "abort":
        controller.abort();
        break;
      case "hidden":
        await b.command("place", { rect: null });
        break;
      case "timer":
        await vi.advanceTimersByTimeAsync(5000);
        break;
      case "manual":
        await b.command("reload");
        break;
      case "blocked":
        wc.emit("will-redirect", {
          isMainFrame: true,
          url: "http://127.0.0.1:9999",
          preventDefault: vi.fn(),
        });
        break;
      case "route":
        b.route.abort();
        break;
    }
    work.resolve(true);
    await check;
    await tick();
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(reason === "off" ? 2 : 1);
  },
);

test.each(["in-page", "load"] as const)(
  "an independent %s navigation cannot complete a scroll during its quiet period",
  async (kind) => {
    const { b, wc, act, scroll } = await control();
    const quiet = defer<boolean>();
    wc.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce("done")
      .mockReturnValueOnce(quiet.promise);
    const action = act(scroll);
    await tick();
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(3);
    const check = expect(action).rejects.toMatchObject({ code: "not_found" });
    wc.url = origin + "/unrelated";
    if (kind === "in-page") wc.emit("did-navigate-in-page", {}, wc.url, true);
    else {
      wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false, url: wc.url });
      wc.finish();
      await b.command("place", { rect });
    }
    quiet.resolve(true);
    await check;
  },
);

test("a different isolated document refuses dispatch even at the same address", async () => {
  const { wc, act, scroll } = await control();
  wc.executeJavaScriptInIsolatedWorld
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce("done")
    .mockResolvedValueOnce(true);
  await expect(act(scroll)).rejects.toMatchObject({ code: "not_found" });
  expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce();
});

test.each(["before", "after", "different", "unattributed"])(
  "guest navigation %s the isolated reply must match the action",
  async (order) => {
    const { wc, act, document } = await control();
    const outcome = defer<unknown>();
    wc.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce(true)
      .mockReturnValueOnce(outcome.promise);
    const action = act({ document, action: "click", ref: "f".repeat(32) });
    const address = origin + "/own";
    const check =
      order === "different" || order === "unattributed"
        ? expect(action).rejects.toMatchObject({ code: "not_found" })
        : expect(action).resolves.toMatchObject({ url: address, changed: true });
    await tick();
    function load() {
      wc.url = order === "different" ? origin + "/elsewhere" : address;
      wc.emit("did-navigate-in-page", {}, wc.url, true);
    }
    if (order !== "after") load();
    outcome.resolve(order === "unattributed" ? "done" : { destination: address });
    if (order === "after") {
      await tick();
      load();
    }
    await check;
  },
);

const ask = (wc: Guest, url: string, postBody?: object) =>
  wc.setWindowOpenHandler.mock.calls.at(-1)![0]({ url, postBody });
const press = (wc: Guest, input: object = { type: "mouseUp", button: "left" }) =>
  wc.emit("input-event", {}, input);
const denied = { action: "deny" };

test.each([
  { type: "mouseUp", button: "left" },
  { type: "mouseUp", button: "middle" },
  { type: "gestureTap" },
  { type: "rawKeyDown", key: "Enter" },
  { type: "keyDown", key: " " },
])("a pressed link that wants a window opens in the same panel: %o", async (input) => {
  const { b, wc } = await shown();
  const { view } = b.last();
  press(wc, input);
  expect(ask(wc, origin + "/three")).toEqual(denied);
  await tick();
  expect(wc.loadURL).toHaveBeenLastCalledWith(origin + "/three");
  wc.finish();
  expect(b.last()).toMatchObject({ view, state: "loaded", address: origin + "/three", back: true });
  expect(contents).toHaveLength(1);
});

test.each(["http://127.0.0.1:9999/", "https://example.test/", "about:blank", "file:///etc/hosts"])(
  "a pressed link that wants a window at %s is refused like any other link",
  async (url) => {
    const { b, wc } = await shown();
    press(wc);
    expect(ask(wc, url)).toEqual(denied);
    await tick();
    expect(b.last()).toMatchObject({ state: "blocked", address: origin + "/" });
    expect(wc.loadURL).toHaveBeenCalledOnce();
  },
);

test.each([
  ["without a press", () => {}],
  ["after the wrong button", (wc: Guest) => press(wc, { type: "mouseUp", button: "right" })],
  ["after a key that presses nothing", (wc: Guest) => press(wc, { type: "keyDown", key: "a" })],
  ["after the pointer moved", (wc: Guest) => press(wc, { type: "mouseMove" })],
  [
    "a second time for one press",
    (wc: Guest) => {
      press(wc);
      ask(wc, origin + "/form", {});
    },
  ],
  [
    "long after a press",
    (wc: Guest) => {
      const now = performance.now();
      press(wc);
      vi.spyOn(performance, "now").mockReturnValue(now + 1500);
    },
  ],
])("a window that the page asks for %s is kept out silently", async (_name, before) => {
  const { b, wc } = await shown();
  const sent = b.win.webContents.send.mock.calls.length;
  before(wc);
  for (const url of [origin + "/three", "http://127.0.0.1:9999/"])
    expect(ask(wc, url)).toEqual(denied);
  vi.restoreAllMocks();
  await tick();
  expect(wc.loadURL).toHaveBeenCalledOnce();
  expect(b.win.webContents.send).toHaveBeenCalledTimes(sent);
});

test("an agent's click opens no window's address, not even just after a person's press", async () => {
  const { b, wc, act, document } = await control();
  press(wc);
  wc.executeJavaScriptInIsolatedWorld
    .mockResolvedValueOnce(true)
    .mockImplementationOnce(async () => {
      for (const url of [origin + "/three", "http://127.0.0.1:9999/"])
        expect(ask(wc, url)).toEqual(denied);
      return "done";
    })
    .mockResolvedValueOnce(true);
  await expect(act({ document, action: "click", ref: "1" })).resolves.toMatchObject({
    changed: false,
    url: origin + "/",
  });
  expect(wc.loadURL).toHaveBeenCalledOnce();
  expect(b.last().state).toBe("loaded");
});

test("a person's press on such a link while an agent acts ends the action like any other link", async () => {
  const { wc, act, scroll } = await control();
  const quiet = defer<boolean>();
  wc.executeJavaScriptInIsolatedWorld
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce("done")
    .mockReturnValueOnce(quiet.promise);
  const action = expect(act(scroll)).rejects.toMatchObject({ code: "not_found" });
  await tick();
  press(wc);
  ask(wc, origin + "/three");
  await action;
  expect(wc.loadURL).toHaveBeenLastCalledWith(origin + "/three");
  quiet.resolve(true);
});

function mockFilm(began: Promise<void> = Promise.resolve()) {
  const done = defer();
  const page = {
    began,
    hold: vi.fn<(isHeld: boolean) => void>(),
    finish: vi.fn(() => done.promise),
    close: vi.fn<() => void>(),
  };
  filmPage.mockReturnValue(page);
  const line = { send: async () => {}, stopped: vi.fn(), ended: vi.fn<FilmedLine["ended"]>() };
  const isHeld = () => page.hold.mock.lastCall?.[0];
  return { page, line, isHeld, flushed: () => done.resolve() };
}

async function filmed(began?: Promise<void>) {
  const guest = await shown(true);
  const film = mockFilm(began);
  const begin = (signal?: AbortSignal) => guest.film(film.line, signal)!;
  return { ...guest, ...film, begin };
}

test("the page that is shared for use is filmed in the pixels of its screen, and marked until the agent ends it", async () => {
  const { b, wc, page, line, begin, flushed } = await filmed();
  const end = await begin();
  expect(filmPage).toHaveBeenCalledExactlyOnceWith(
    wc,
    { width: 1920, height: 1080 },
    line,
    expect.any(Function),
    false,
  );
  expect(b.last().filming).toBe(true);
  await expect(begin()).rejects.toMatchObject({ code: "limit_reached" });
  end();
  expect(page.finish).toHaveBeenCalledOnce();
  expect(b.last().filming).toBeUndefined();
  expect(line.ended).not.toHaveBeenCalled();
  flushed();
  await tick();
  expect(line.ended).toHaveBeenCalledExactlyOnceWith("asked");
  await begin();
  expect(filmPage).toHaveBeenCalledTimes(2);
});

test("a page that is shared for reading only is never filmed", async () => {
  const { film } = await shown();
  expect(film({ send: async () => {}, stopped: vi.fn(), ended: vi.fn() })).toBeUndefined();
  expect(filmPage).not.toHaveBeenCalled();
});

test("one press of the person stops the film, whatever the page shows by then", async () => {
  const { b, wc, page, line, begin, flushed } = await filmed();
  await begin();
  wc.emit("did-navigate-in-page", {}, wc.url, true);
  const { view } = b.last();
  await b.request({ ...target, view: view + 1, load: 1, action: "stopFilm" });
  await b.request({ ...target, view, load: 1, action: "stopFilm", extra: 1 });
  expect(page.finish).not.toHaveBeenCalled();
  await b.request({ ...target, view, load: 1, action: "stopFilm" });
  expect(b.last().filming).toBeUndefined();
  flushed();
  await tick();
  expect(line.ended).toHaveBeenCalledExactlyOnceWith("person");
  expect(b.last().sharing).toBe("shared");
});

test("the person's stop takes precedence while the agent's last pictures are sent", async () => {
  const { b, page, line, begin, flushed } = await filmed();
  const end = await begin();
  end();
  await b.command("stopFilm");
  expect(line.stopped).toHaveBeenCalledOnce();
  expect(page.finish).toHaveBeenCalledOnce();
  expect(line.ended).not.toHaveBeenCalled();
  flushed();
  await tick();
  expect(line.ended).toHaveBeenCalledExactlyOnceWith("person");
});

test("stop reaches the share before unsharing can discard the last pictures", async () => {
  const { b, line, begin, flushed } = await filmed();
  await begin();
  await b.command("stopFilm");
  expect(line.stopped).toHaveBeenCalledOnce();
  await b.command("unshare");
  await b.command("share", { agent: "fixture", actions: true });
  flushed();
  await tick();
  expect(b.last().sharing).toBe("shared");
  expect(line.ended).not.toHaveBeenCalled();
});

test("a press on stop while the film begins counts too", async () => {
  const start = defer();
  const { b, page, line, begin, flushed } = await filmed(start.promise);
  const refused = expect(begin()).rejects.toMatchObject({ code: "not_allowed" });
  await b.command("stopFilm");
  start.resolve();
  await refused;
  expect(page.close).toHaveBeenCalledOnce();
  flushed();
  await tick();
  expect(line.ended).toHaveBeenCalledExactlyOnceWith("person");
});

test("a film that cannot begin or was called off leaves no mark", async () => {
  const { b, page, line, begin } = await filmed();
  await expect(begin(AbortSignal.abort())).rejects.toMatchObject({ code: "browser_unavailable" });
  filmPage.mockReturnValue({ ...page, began: Promise.reject(new Error("private")) });
  await expect(begin()).rejects.toMatchObject({ code: "browser_unavailable" });
  expect(page.close).toHaveBeenCalledTimes(2);
  expect(b.last().filming).toBeUndefined();
  expect(line.ended).not.toHaveBeenCalled();
});

test("a film that fails says so", async () => {
  const { line, begin, flushed } = await filmed();
  await begin();
  filmPage.mock.lastCall![3]();
  flushed();
  await tick();
  expect(line.ended).toHaveBeenCalledExactlyOnceWith("failed");
});

test("what the agent could not read is not filmed", async () => {
  const { b, wc, begin, isHeld } = await filmed();
  await begin();
  await b.command("place", { rect: null });
  expect(isHeld()).toBe(true);
  await b.command("place", { rect });
  expect(isHeld()).toBe(false);
  b.win.emit("minimize");
  expect(isHeld()).toBe(true);
  b.win.emit("restore");
  expect(isHeld()).toBe(false);
  await b.command("reload");
  expect(isHeld()).toBe(true);
  wc.finish();
  await b.command("place", { rect });
  expect(isHeld()).toBe(false);
});

test.each(["off", "dismiss", "disconnect", "route", "crash", "quit"])(
  "a film ends at once with the share (%s)",
  async (reason) => {
    const { b, wc, page, line, begin } = await filmed();
    await begin();
    if (reason === "off") await b.command("unshare");
    if (reason === "dismiss") await b.command("dismiss");
    if (reason === "disconnect") b.disconnect();
    if (reason === "route") b.route.abort();
    if (reason === "crash") wc.emit("render-process-gone");
    if (reason === "quit") b.close();
    expect(page.close).toHaveBeenCalledOnce();
    expect(line.ended).not.toHaveBeenCalled();
    if (reason === "off") expect(b.last().filming).toBeUndefined();
  },
);

test("find releases the focused page for Control or Command F only", async () => {
  const b = setup();
  await b.request({
    action: "bindings",
    bindings: [
      {
        key: "f",
        code: "KeyF",
        ctrl: true,
        shift: false,
        alt: false,
        release: true,
        commandF: true,
      },
    ],
  });
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  await b.command("place", { rect });
  const press = (control: boolean, meta: boolean, shift = false) => {
    const preventDefault = vi.fn();
    wc.emit(
      "before-input-event",
      { preventDefault },
      { type: "keyDown", key: "f", code: "KeyF", control, meta, shift, alt: false },
    );
    return preventDefault;
  };
  expect(press(true, false)).not.toHaveBeenCalled();
  for (const meta of [true, false]) {
    await b.command("focus");
    expect(press(!meta, meta, true)).not.toHaveBeenCalled();
    expect(press(!meta, meta)).toHaveBeenCalledOnce();
    expect(b.last().shortcut).toBe(0);
  }
  expect(b.win.webContents.focus).toHaveBeenCalledTimes(2);
});

test("find reports only the latest page result and stops on clearing or navigation", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  expect(b.last().find).toBe(true);
  const start = { text: "walk", direction: "start" };
  for (const patch of [
    { view: 0 },
    { load: 0 },
    { direction: "other" },
    { text: 1 },
    { text: "x".repeat(4097) },
  ])
    await b.command("find", { ...start, ...patch });
  expect(wc.findInPage).not.toHaveBeenCalled();
  const first = b.command("find", start);
  expect(wc.findInPage).toHaveBeenLastCalledWith("walk", { findNext: true, forward: true });
  const next = b.command("find", { ...start, direction: "next" });
  expect(wc.findInPage).toHaveBeenLastCalledWith("walk", { findNext: false, forward: true });
  await expect(first).resolves.toBeUndefined();
  const result = { requestId: 2, finalUpdate: true, activeMatchOrdinal: 2, matches: 3 };
  wc.emit("found-in-page", {}, { ...result, requestId: 1, matches: 8 });
  wc.emit("found-in-page", {}, { ...result, finalUpdate: false, matches: 7 });
  wc.emit("found-in-page", {}, result);
  await expect(next).resolves.toEqual({ current: 2, total: 3 });
  const previous = b.command("find", { ...start, direction: "previous" });
  expect(wc.findInPage).toHaveBeenLastCalledWith("walk", { findNext: false, forward: false });
  await b.command("find", { ...start, text: "" });
  await expect(previous).resolves.toBeUndefined();
  expect(wc.stopFindInPage).toHaveBeenCalledWith("clearSelection");
  const pending = b.command("find", start);
  await b.command("reload");
  await expect(pending).resolves.toBeUndefined();
  expect(wc.stopFindInPage).toHaveBeenCalledTimes(2);
});

test("a fixed page shrinks inside the pane, keeps its size on reload and starts fresh when reopened", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  const native = b.win.contentView.addChildView.mock.calls[0]![0];
  const size = { width: 390, height: 844 };
  const preview = { size, scheme: "dark" };
  const change = { preview, app: "light" };
  await b.command("place", { rect });
  for (const patch of [
    { view: 0 },
    { load: 0 },
    { app: "other" },
    { preview: { ...preview, size: { width: 4097, height: 100 } } },
  ])
    await b.command("preview", { ...change, ...patch });
  expect(wc.enableDeviceEmulation).not.toHaveBeenCalled();
  await b.command("preview", change);
  expect(wc.debugger.sendCommand).toHaveBeenCalledWith("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  expect(wc.enableDeviceEmulation).toHaveBeenLastCalledWith(
    expect.objectContaining({ viewSize: size, scale: 96 / 844 }),
  );
  expect(native.setBounds).toHaveBeenLastCalledWith({ x: 19, y: 4, width: 46, height: 96 });
  expect(b.last().scale).toBe(48 / 844);
  await b.command("reload");
  wc.finish();
  b.win.getContentSize = () => [2000, 2000];
  await b.command("place", { rect: { ...rect, width: 800, height: 900 } });
  expect(b.last()).toMatchObject({ preview, scale: 1 });
  expect(wc.enableDeviceEmulation).toHaveBeenLastCalledWith(
    expect.objectContaining({ viewSize: size, scale: 2 }),
  );
  await b.command("preview", { preview: { size: null, scheme: "app" }, app: "light" });
  expect(wc.disableDeviceEmulation).toHaveBeenCalledOnce();
  expect(wc.setZoomFactor).toHaveBeenLastCalledWith(2);
  expect(b.last().scheme).toBe("light");
  await b.command("preview", change);
  await b.command("dismiss");
  await b.request(load);
  await tick();
  contents.at(-1)!.finish();
  expect(b.last().preview).toEqual({ size: null, scheme: "app" });
});

test("without browser preview, size and colour commands are ignored but closing the tab ends the page", async () => {
  const b = setup(undefined, false);
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  expect(b.last().preview).toBeUndefined();
  await b.command("preview", {
    preview: { size: { width: 390, height: 844 }, scheme: "dark" },
    app: "light",
  });
  expect(wc.debugger.sendCommand).not.toHaveBeenCalled();
  expect(wc.enableDeviceEmulation).not.toHaveBeenCalled();
  await b.request({ ...target, action: "closeTab" });
  expect(wc.isDestroyed()).toBe(true);
  expect(await b.request({ ...target, action: "status" })).toBeUndefined();
});

test("a film and its pictures use the chosen page size even in a small pane", async () => {
  const { b, wc, line, begin } = await filmed();
  const size = { width: 1180, height: 820 };
  await b.command("preview", { preview: { size, scheme: "light" }, app: "dark" });
  await begin();
  expect(filmPage).toHaveBeenCalledWith(wc, size, line, expect.any(Function), true);
});

test.each([false, true])(
  "a failed reload keeps the tab's preview until dismissal (dismiss=%s)",
  async (dismiss) => {
    const b = setup();
    await b.request(load);
    await tick();
    const wc = contents[0]!;
    wc.finish();
    const preview = { size: { width: 390, height: 844 }, scheme: "dark" };
    await b.command("preview", { preview, app: "light" });
    await b.command("reload");
    wc.emit("did-fail-load", {}, -102, "", wc.url, true);
    await tick();
    expect(b.last().state).toBe("failed");
    if (dismiss) await b.command("dismiss");
    else await b.command("dismiss", { load: 0 });
    await b.request(load);
    await tick();
    const retry = contents.at(-1)!;
    retry.finish();
    expect(b.last().preview).toEqual(dismiss ? { size: null, scheme: "app" } : preview);
    if (!dismiss) {
      await b.command("place", { rect });
      expect(retry.enableDeviceEmulation).toHaveBeenCalledWith(
        expect.objectContaining({ viewSize: preview.size }),
      );
    }
  },
);

test("rotating a phone ends its film, changing only the colour keeps it running", async () => {
  const { b, begin, page, line, flushed } = await filmed();
  const size = { width: 390, height: 844 };
  const change = (size: { width: number; height: number }, scheme: string) =>
    b.command("preview", { preview: { size, scheme }, app: "light" });
  await change(size, "light");
  await begin();
  await change(size, "dark");
  expect(page.finish).not.toHaveBeenCalled();
  await change({ width: 844, height: 390 }, "dark");
  expect(page.finish).toHaveBeenCalledOnce();
  expect(b.last().filming).toBeUndefined();
  flushed();
  await tick();
  expect(line.ended).toHaveBeenCalledExactlyOnceWith("person");
});

test("a different server in the tab starts at the chosen size and colour before placement", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  contents[0]!.finish();
  const size = { width: 390, height: 844 };
  await b.command("preview", { preview: { size, scheme: "dark" }, app: "light" });
  await b.request({ ...load, text: "http://127.0.0.1:6060/" });
  await tick();
  const next = contents[1]!;
  expect(next.url).toBe("http://127.0.0.1:6060/");
  expect(next.startup).toEqual({ ...size, scheme: "dark" });
  next.finish();
  await b.command("place", { rect });
  expect(next.enableDeviceEmulation).toHaveBeenCalledWith(
    expect.objectContaining({ viewSize: size, scale: 96 / 844 }),
  );
});

test.each([true, false])(
  "a forwarded tab keeps its preview across routes unless closed while offline (close=%s)",
  async (close) => {
    const b = setup();
    const machine = "aaaaaaaaaaaa";
    const remote = { ...load, machine };
    await b.request(remote);
    await tick();
    contents[0]!.finish();
    const preview = { size: { width: 820, height: 1180 }, scheme: "light" };
    await b.command("preview", { machine, preview, app: "dark" });
    b.route.abort();
    expect(b.last().state).toBe("offline");
    const stale = {
      ...target,
      machine,
      action: "dismiss",
      view: b.last().view,
      load: b.last().load,
    };
    if (close) await b.request({ ...target, machine, route: 2, action: "closeTab" });
    b.forwards.select.mockReturnValueOnce({
      browser: undefined,
      preview: true,
      url: new URL(origin),
      current: () => true,
      signal: new AbortController().signal,
    });
    await b.request({ ...remote, route: 3 });
    await tick();
    contents.at(-1)!.finish();
    expect(b.last().preview).toEqual(close ? { size: null, scheme: "app" } : preview);
    if (close) return;
    await b.request(stale);
    await b.request({ ...target, machine, action: "closeTab" });
    expect(contents.at(-1)!.dead).toBe(false);
    await b.request({ ...remote, route: 3, text: "http://127.0.0.1:6060/" });
    await tick();
    expect(b.last().preview).toEqual(preview);
    await b.request({ ...target, machine, route: 3, action: "closeTab" });
    expect(contents.at(-1)!.dead).toBe(true);
    await b.request({ ...remote, route: 3 });
    await tick();
    expect(b.last().preview).toEqual({ size: null, scheme: "app" });
  },
);

test("only the visible loaded page can be captured, and a point cannot follow a navigation", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  expect(b.last().pointing).toBe(true);
  wc.executeJavaScriptInIsolatedWorld.mockClear();
  await b.command("picture");
  expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  await b.command("place", { rect });
  await b.command("picture", { view: 999 });
  await b.command("point", { x: 1.1, y: 0 });
  expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  await b.command("picture");
  expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1);
  await b.command("place", { rect: null });
  wc.executeJavaScriptInIsolatedWorld.mockResolvedValue({ role: "button" });
  expect(await b.command("point", { x: 0, y: 1 })).toEqual({ role: "button" });
  const pending = b.command("point", { x: 0.2, y: 0.3 });
  wc.url = origin + "/other";
  wc.emit("did-navigate-in-page", {}, wc.url, true);
  expect(await pending).toBeUndefined();
});

test("a terminal request cannot navigate a shared view and does not restore stopped access", async () => {
  const { b } = await shown(true);
  const page = { ...load, action: "loadPersonal", text: origin + "/sign-in" };
  const before = b.last();
  expect(await b.request(page)).toBeUndefined();
  expect(b.last()).toEqual(before);
  await b.command("unshare");
  expect(await b.request(page)).toBe(true);
  expect(b.last().sharing).not.toBe("shared");
});

test("a terminal reports the page limit without displacing another session", async () => {
  const b = setup();
  for (const session of ["a", "b", "c", "d"]) await b.request({ ...load, session });
  await tick();
  expect(await b.request({ ...load, action: "loadPersonal" })).toBe("limit_reached");
  expect(contents).toHaveLength(4);
  expect(contents.every((page) => !page.dead)).toBe(true);
  expect(await b.request({ ...load, session: "b", action: "loadPersonal" })).toBe(true);
});

const visit = {
  ...target,
  action: "website",
  connection: 1,
  url: "https://docs.example.test/start",
};
test("a committed website stays visible while a resource delays the load event", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const b = setup();
  await b.request(visit);
  await tick();
  const site = contents[0]!;
  site.emit("dom-ready");
  expect(b.last().state).toBe("loading");
  site.title = "Guide";
  site.emit("did-navigate", {}, site.url);
  site.emit("dom-ready");
  expect(b.last()).toMatchObject({
    state: "loaded",
    website: true,
    address: visit.url,
    title: "Guide",
  });
  await b.command("place", { rect });
  await vi.advanceTimersByTimeAsync(30000);
  const native = b.win.contentView.addChildView.mock.calls[0]![0];
  expect(native.setVisible).toHaveBeenLastCalledWith(true);
  expect(site.dead).toBe(false);
  expect(b.last().state).toBe("loaded");
});

test("a website ends a share before loading, follows public redirects and keeps storage apart", async () => {
  const { b, wc, withdraw } = await shown(true);
  const previous = b.last();
  expect(await b.request(visit)).toBe(true);
  expect(withdraw).toHaveBeenCalledOnce();
  expect(wc.dead).toBe(true);
  await tick();
  const site = contents[1]!;
  expect(site.loadURL).toHaveBeenCalledWith(visit.url);
  expect(fromPartition).toHaveBeenCalledTimes(2);
  const names = fromPartition.mock.calls.map(([name]) => name);
  expect(new Set(names).size).toBe(2);
  expect(names.every((name) => !name.startsWith("persist:"))).toBe(true);
  expect(b.last()).toMatchObject({ website: true, state: "loading", attempted: visit.url });
  const redirect = {
    url: "https://guide.example.test/end",
    isMainFrame: true,
    preventDefault: vi.fn(),
  };
  site.emit("will-redirect", redirect);
  expect(redirect.preventDefault).not.toHaveBeenCalled();
  site.url = redirect.url;
  site.title = "Guide";
  const certificate = vi.fn();
  site.emit(
    "certificate-error",
    { preventDefault: vi.fn() },
    "https://static.example.test/image",
    "",
    {},
    certificate,
  );
  expect(certificate).toHaveBeenCalledWith(false);
  site.finish();
  expect(b.last()).toMatchObject({
    website: true,
    state: "loaded",
    address: redirect.url,
    title: "Guide",
    back: false,
    forward: false,
  });
  await b.command("place", { rect });
  await b.command("share", { agent: "fixture" });
  expect(b.last().sharing).toBeUndefined();
  await b.request({ ...target, view: previous.view, load: previous.load, action: "dismiss" });
  expect(site.dead).toBe(false);
  expect(await b.request({ ...visit, url: "https://other.example.test/" })).toBe(true);
  site.finish();
  expect(b.last().address).toBe("https://other.example.test/");
  expect(contents).toHaveLength(2);
  const preventDefault = vi.fn();
  site.emit("will-navigate", { url: origin, isMainFrame: true, preventDefault });
  expect(preventDefault).toHaveBeenCalled();
  await b.request(load);
  await tick();
  expect(site.dead).toBe(true);
  expect(b.last().website).toBeUndefined();
  expect(fromPartition.mock.results[1]!.value.clearData).toHaveBeenCalled();
});

test("website requests need a live connection, a public URL and exactly the website fields", async () => {
  const b = setup();
  for (const patch of [
    { connection: 2 },
    { connection: 0 },
    { text: "80" },
    { url: origin },
    { url: "https://user@docs.example.test/" },
    { url: "file:///guide" },
    { url: visit.url + "x".repeat(2048) },
  ])
    expect(await b.request({ ...visit, ...patch })).toBeUndefined();
  expect(await b.request({ ...load, text: visit.url })).toBeUndefined();
  expect(contents).toHaveLength(0);
  await b.request(visit);
  await tick();
  b.disconnect();
  contents[0]!.finish();
  expect(b.last().state).toBe("offline");
  expect(await b.request(visit)).toBeUndefined();
  expect(contents).toHaveLength(1);
});

test.each([
  [-102, "failed"],
  [-118, "timeout"],
  [-202, "certificate"],
] as const)("failed website %i retains the attempted URL", async (code, state) => {
  const b = setup();
  await b.request(visit);
  await tick();
  contents[0]!.emit("did-fail-load", {}, code, "private", visit.url, true);
  await tick();
  expect(b.last()).toMatchObject({ state, attempted: visit.url, website: true, address: "" });
  expect(b.last().refused).toBe(code === -102 ? true : undefined);
  expect(JSON.stringify(b.last())).not.toContain("private");
});

test("only the placed page can start marking and only its current load and token can edit it", async () => {
  const b = setup();
  await b.request(load);
  await tick();
  const wc = contents[0]!;
  wc.finish();
  const run = wc.executeJavaScriptInIsolatedWorld;
  run.mockClear();
  const token = "a".repeat(36);
  const start = { token, command: { kind: "start" } };
  await b.command("mark", start);
  expect(run).not.toHaveBeenCalled();
  await b.command("place", { rect });
  await b.command("mark", start);
  expect(run).toHaveBeenCalledOnce();
  await b.command("place", { rect: null });
  run.mockClear();
  const command = { kind: "style", property: "font-size", value: "40px" };
  for (const extra of [
    { token, command: { ...command, script: "doSomething()" } },
    { token, command: { ...command, value: "url(x)" } },
    { token, command: { ...command, property: "background" } },
    { token: "b".repeat(36), command },
    { token, command, view: 999 },
    { token, command, load: 999 },
    { token, command, route: 999 },
    { token, command, machine: "000000000001" },
    { token, command, session: "other" },
  ])
    await b.command("mark", extra);
  expect(run).not.toHaveBeenCalled();
  run.mockResolvedValueOnce({ hit: null });
  const pending = b.command("mark", { token, command: { kind: "hover", x: 0.1, y: 0.4 } });
  wc.url = origin + "/new";
  wc.emit("did-navigate-in-page", {}, wc.url, true);
  expect(await pending).toBeUndefined();
  expect(wc.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  run.mockClear();
  await b.command("mark", { token, command });
  expect(run).not.toHaveBeenCalled();
});
