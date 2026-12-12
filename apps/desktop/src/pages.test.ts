import { setImmediate } from "node:timers/promises";
import { EventEmitter } from "node:events";
import { expect, test, vi, beforeEach } from "vite-plus/test";
import type { BrowserWindow } from "electron";
import type { MachineServers, Machines } from "./ssh/machines";
import type { RequestOutcome } from "./server-connection";
import { installPages } from "./pages";
import { pageChannels } from "./page-channels";
import { registerPageScheme, preparePages, pageView } from "./page-view";
import { clipped, shortcuts } from "./view-placement";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
const partition = Object.assign(new EventEmitter(), {
  getPreloadScripts: vi.fn(() => [] as unknown[]),
  protocol: { handle: vi.fn() },
  setProxy: vi.fn(async () => {}),
  forceReloadProxyConfig: vi.fn(async () => {}),
  resolveProxy: vi.fn(async (_url: string) => "PROXY 127.0.0.1:1"),
  setPermissionCheckHandler: vi.fn(),
  setPermissionRequestHandler: vi.fn(),
  setDisplayMediaRequestHandler: vi.fn(),
  setDevicePermissionHandler: vi.fn(),
});
const register = vi.fn();
const fromPartition = vi.fn(() => partition);
const views: View[] = [];
const navigate = vi.fn(async (_url: string) => {});
class View {
  options: unknown;
  setBackgroundColor = vi.fn();
  setBounds = vi.fn();
  setVisible = vi.fn();
  webContents = Object.assign(new EventEmitter(), {
    setWebRTCIPHandlingPolicy: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    loadURL: vi.fn((url: string) => navigate(url)),
    executeJavaScriptInIsolatedWorld: vi.fn(async () => {}),
    setZoomMode: vi.fn(),
    setZoomFactor: vi.fn(),
    setVisualZoomLevelLimits: vi.fn(async () => {}),
    close: vi.fn(),
    isDestroyed: () => false,
    focus: vi.fn(() => this.webContents.emit("focus")),
  });
  constructor(options: unknown) {
    this.options = options;
    views.push(this);
  }
}
vi.mock("electron", () => ({
  session: { fromPartition: (...args: []) => fromPartition(...args) },
  protocol: { registerSchemesAsPrivileged: (...args: unknown[]) => register(...args) },
  app: { isPackaged: true },
  get WebContentsView() {
    return View;
  },
}));

beforeEach(() => {
  views.length = 0;
  partition.removeAllListeners();
  vi.clearAllMocks();
});

const title = "🦈".repeat(119) + "\u202e";
const remote = "abcdef123456";
const key = { machine: "local", session: "s", page: "p", load: 1, rev: 1 };
function answer(id = "p", html = "hello", machine = "local"): RequestOutcome {
  return {
    machine,
    outcome: "result",
    connection: machine === remote ? 3 : 1,
    result: {
      html,
      page: {
        id,
        title,
        size: 5,
        removed: false,
        createdAt: 0,
        updatedAt: 1,
      },
    },
  };
}
function setup(empty = false) {
  const ipc = new EventEmitter();
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    send: vi.fn(),
    focus: vi.fn(),
    getZoomFactor: vi.fn(() => 1),
    isDestroyed: () => false,
  });
  const win = Object.assign(new EventEmitter(), {
    webContents,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    isDestroyed: () => false,
    getContentSize: () => [100, 80],
  });
  const request = vi.fn(
    async (_method: unknown, params: unknown, _options: unknown, machine: unknown) =>
      answer((params as typeof key).page, "hello", String(machine)),
  );
  const other = { state: "connected", machine: remote, connection: 3 };
  const server = {
    chosen: "local",
    state: { state: "connected", machine: "local", connection: 1 },
    request,
  };
  const machines = new EventEmitter();
  const clear = installPages(
    { on: (k, fn) => ipc.on(k, fn), handle: vi.fn() },
    win as unknown as BrowserWindow,
    {
      getState: (id: string) => (id === remote ? other : id === "local" ? server.state : undefined),
      request,
    } as unknown as MachineServers,
    {
      list: () =>
        empty
          ? []
          : [
              { id: "local", active: true },
              { id: remote, active: true },
            ],
      onChange: (listener) => {
        machines.on("change", listener);
        return () => machines.off("change", listener);
      },
    } as Pick<Machines, "onChange"> & { list(): { id: string; active: boolean }[] },
  );
  const send = (action: keyof typeof pageChannels, value: unknown = key, arg?: unknown) =>
    ipc.emit(
      pageChannels[action],
      { sender: webContents, senderFrame: webContents.mainFrame },
      value,
      arg,
    );
  const status = () => webContents.send.mock.calls.at(-1)?.[1];
  const open = async (value = key) => {
    send("open", value);
    await vi.waitFor(() => expect(status()?.load).toBe(value.load), { interval: 1 });
  };
  return { open, send, clear, win, ipc, machines, server, request, status };
}

test("only the in-memory session serves each unpredictable URL once, with the exact policy", async () => {
  registerPageScheme();
  expect(register).toHaveBeenCalledWith([
    { scheme: "whaleshark-page", privileges: { standard: true } },
  ]);
  const { serve } = await preparePages();
  expect(fromPartition).toHaveBeenCalledExactlyOnceWith("agent-pages");
  expect(partition.protocol.handle.mock.calls[0]![0]).toBe("whaleshark-page");
  const get = (url: string) => partition.protocol.handle.mock.calls[0]![1]({ url }) as Response;
  const first = serve("<b>ok</b>");
  const other = serve("bad");
  expect(first.url).toMatch(/^whaleshark-page:\/\/[a-f0-9]{32}\/$/);
  expect(other.url).not.toBe(first.url);
  other.discard();
  const response = get(first.url);
  expect(await response.text()).toBe("<b>ok</b>");
  expect(Object.fromEntries(response.headers)).toEqual({
    "connection-allowlist": "()",
    "content-security-policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-dns-prefetch-control": "off",
    "cache-control": "no-store",
  });
  for (const url of [first.url, other.url, "whaleshark-page://unknown/"])
    expect(get(url)).toMatchObject({ status: 404, body: null });
});

test("views have no preload or privileges and always cancel navigation and new windows", async () => {
  const pages = await preparePages();
  pageView(pages.partition);
  const view = views[0]!;
  expect(view.options).toEqual({
    webPreferences: {
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      plugins: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      disableDialogs: true,
      autoplayPolicy: "user-gesture-required",
      disableWakeLocks: true,
      focusOnNavigation: false,
      devTools: false,
    },
  });
  expect(view.setBackgroundColor).toHaveBeenCalledWith("#ffffff");
  const wc = view.webContents;
  expect(wc.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith("disable_non_proxied_udp");
  expect(wc.setWindowOpenHandler.mock.calls[0]![0]({})).toEqual({ action: "deny" });
  for (const name of ["will-frame-navigate", "will-navigate", "will-redirect"]) {
    const preventDefault = vi.fn();
    wc.emit(name, { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  }
  const preventDefault = vi.fn();
  partition.emit("will-download", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  for (const device of ["bluetooth", "usb", "hid", "serial"]) {
    const event = { preventDefault: vi.fn() };
    const callback = vi.fn();
    (device === "bluetooth" ? wc : partition).emit(
      device === "serial" ? "select-serial-port" : "select-" + device + "-device",
      event,
      [],
      ...(device === "serial" ? [wc] : []),
      callback,
    );
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(callback.mock.calls).toEqual(
      device === "serial" || device === "bluetooth" ? [[""]] : [[]],
    );
  }
});

test("every permission and device is refused, including unknown ones", async () => {
  await preparePages();
  const permissions =
    "ar automatic-fullscreen background-fetch background-sync captured-surface-control clipboard-read clipboard-sanitized-write deprecated-sync-clipboard-read display-capture fileSystem fullscreen geolocation geolocation-approximate hand-tracking hid idle-detection keyboardLock local-fonts local-network local-network-access loopback-network media mediaKeySystem midi midiSysex nfc notifications openExternal payment-handler periodic-background-sync persistent-storage pointerLock screen-wake-lock sensors serial smart-card speaker-selection storage-access system-wake-lock top-level-storage-access usb vr web-app-installation web-printing window-management unknown future".split(
      " ",
    );
  for (const permission of permissions) {
    const answer = vi.fn();
    expect(partition.setPermissionCheckHandler.mock.calls[0]![0](null, permission)).toBe(false);
    partition.setPermissionRequestHandler.mock.calls[0]![0]({}, permission, answer);
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  }
  for (const deviceType of ["serial", "hid", "usb", "future"])
    expect(partition.setDevicePermissionHandler.mock.calls[0]![0]({ deviceType })).toBe(false);
  const screen = vi.fn();
  partition.setDisplayMediaRequestHandler.mock.calls[0]![0]({}, screen);
  expect(screen).toHaveBeenCalledExactlyOnceWith(null);
});

test("proxy and its reload finish before every required route is checked or a view can load", async () => {
  const { open } = setup();
  const proxy = deferred<void>(),
    reload = deferred<void>();
  partition.setProxy.mockReturnValueOnce(proxy.promise);
  partition.forceReloadProxyConfig.mockReturnValueOnce(reload.promise);
  const loaded = open();
  await vi.waitFor(() =>
    expect(partition.setProxy).toHaveBeenCalledWith({
      mode: "fixed_servers",
      proxyRules: "http://127.0.0.1:1",
      proxyBypassRules: "<-loopback>",
    }),
  );
  expect(partition.forceReloadProxyConfig).not.toHaveBeenCalled();
  proxy.resolve();
  await vi.waitFor(() => expect(partition.forceReloadProxyConfig).toHaveBeenCalledOnce());
  expect(partition.resolveProxy).not.toHaveBeenCalled();
  expect(views).toHaveLength(0);
  reload.resolve();
  await loaded;
  expect(partition.resolveProxy.mock.calls).toEqual([
    ["https://example.test/"],
    ["ws://example.test/"],
    ["http://127.0.0.1/"],
  ]);
  expect(views[0]!.webContents.loadURL).toHaveBeenCalledOnce();
});
test.each(["https:", "ws:", "http:"])("a fallback for %s prevents any view", async (scheme) => {
  const { open, status } = setup();
  partition.resolveProxy.mockImplementation(async (url) =>
    url.startsWith(scheme) ? "PROXY 127.0.0.1:1; DIRECT" : "PROXY 127.0.0.1:1",
  );
  try {
    await open();
    expect(status().state).toBe("unsafe");
    expect(views).toHaveLength(0);
  } finally {
    partition.resolveProxy.mockResolvedValue("PROXY 127.0.0.1:1");
  }
});

test("machine, connection, page, revision, and load identify a read", async () => {
  const { send, open, request, server, machines, status, ipc } = setup();
  for (const change of [
    { machine: "other" },
    { session: "" },
    { session: "🦈".repeat(201) },
    { page: "/" },
    { page: "p".repeat(65) },
    { rev: 0 },
    { rev: 1.5 },
    { rev: 2 ** 53 },
    { load: 0 },
    { url: "file:" },
    { html: "x" },
    { method: "ping" },
    { path: "x" },
  ])
    send("open", { ...key, ...change });
  ipc.emit(pageChannels.open, { sender: {}, senderFrame: {} }, key);
  expect(request).not.toHaveBeenCalled();
  const late = deferred<RequestOutcome>();
  request.mockReturnValueOnce(late.promise);
  send("open");
  expect(request).toHaveBeenCalledWith(
    "pages.read",
    { session: "s", page: "p" },
    undefined,
    "local",
    1,
  );
  server.chosen = remote;
  machines.emit("change", [{ id: server.chosen, active: true }]);
  await open({ ...key, machine: server.chosen, load: 2 });
  late.resolve(answer());
  await late.promise;
  expect(views).toHaveLength(1);
  expect(status()).toEqual({ load: 2, state: "ready", title });
  send("place", key, { x: 0, y: 0, width: 50, height: 50 });
  expect(views[0]!.setBounds).not.toHaveBeenCalled();
  request.mockResolvedValueOnce({
    ...answer(),
    machine: server.chosen,
    outcome: "result",
    connection: 2,
    result: {},
  });
  await open({ ...key, machine: server.chosen, load: 3 });
  expect(status().state).toBe("offline");
  expect(views).toHaveLength(1);
});

test("no page can open without an active machine", () => {
  const { send, request } = setup(true);
  for (const machine of ["local", remote, null, "no-machine"]) send("open", { ...key, machine });
  expect(request).not.toHaveBeenCalled();
});

test("a connected machine outside the current filter can open a page", () => {
  const { send, request } = setup();
  send("open", { ...key, machine: remote });
  expect(request).toHaveBeenCalledWith(
    "pages.read",
    { session: "s", page: "p" },
    undefined,
    remote,
    3,
  );
});

test("validates multibyte HTML at the byte limit, matching ids and errors before loading", async () => {
  const { open, request, status } = setup();
  const html = "🦈".repeat(1024 * 1024);
  request.mockResolvedValueOnce(answer("p", html));
  await open({ ...key, session: "🦈".repeat(200) });
  expect(status()).toEqual({ load: 1, state: "ready", title });
  let load = 1;
  for (const reply of [answer("different"), answer("p", html + "a")]) {
    request.mockResolvedValueOnce(reply);
    await open({ ...key, load: ++load });
    expect(status().code).toBe("invalid");
  }
  for (const code of ["not_found", "page_removed", "unknown_method", "🦈".repeat(2001)]) {
    request.mockResolvedValueOnce({
      machine: "local",
      outcome: "error",
      code,
      message: "x".repeat(3000),
    });
    await open({ ...key, load: ++load });
    expect(status()).toMatchObject({
      code: Array.from(code).slice(0, 2000).join(""),
      message: "x".repeat(2000),
    });
  }
  expect(views).toHaveLength(1);
});

const rect = { x: 1, y: 2, width: 90, height: 70 };
test("the fifth page ends the least recently shown and the window closes the others", async () => {
  const { open, send, clear, win } = setup();
  for (let i = 1; i <= 4; i++) await open({ ...key, load: i, page: String(i) });
  send("place", { ...key, page: "1" }, rect);
  await open({ ...key, page: "5", load: 5 });
  expect(views[1]!.webContents.close).toHaveBeenCalledWith({ waitForBeforeUnload: false });
  expect(views[0]!.webContents.close).not.toHaveBeenCalled();
  expect(win.webContents.send).toHaveBeenCalledWith(pageChannels.changed, {
    load: 2,
    state: "evicted",
  });
  clear();
  for (const view of views) {
    expect(win.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(view.webContents.close).toHaveBeenCalledExactlyOnceWith({ waitForBeforeUnload: false });
  }
});

test.each([
  "reload",
  "window",
  "shell crash",
  "shell destroyed",
  "session",
  "disconnect",
  "switched",
  "gone",
  "close",
  "unresponsive",
  "render-process-gone",
  "navigation",
])("ends the view on %s", async (reason) => {
  const { win, send, open, machines, status, server } = setup();
  await open();
  const view = views[0]!;
  const wc = view.webContents;
  expect(wc.setVisualZoomLevelLimits).toHaveBeenCalledWith(1, 1);
  expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(
    1001,
    [{ code: expect.stringContaining("auxclick") }],
    false,
  );
  wc.emit("did-fail-load", {}, -1, "", "another", false);
  expect(wc.close).not.toHaveBeenCalled();
  if (reason === "reload")
    win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  else if (reason === "shell crash") win.webContents.emit("render-process-gone");
  else if (reason === "shell destroyed") win.webContents.emit("destroyed");
  else if (reason === "window") win.emit("closed");
  else if (reason === "session") send("open", { ...key, session: "s2", load: 2 });
  else if (reason === "switched") {
    server.chosen = remote;
    machines.emit("change", [
      { id: "local", active: true },
      { id: remote, active: true },
    ]);
    expect(wc.close).not.toHaveBeenCalled();
    send("close");
  } else if (reason === "disconnect") machines.emit("change", [{ id: "local", active: false }]);
  else if (reason === "gone") machines.emit("change", []);
  else if (reason === "close") send("close");
  else if (reason === "navigation") {
    wc.emit("did-fail-load", {}, -1, "", "another", true);
    expect(status()).toEqual({ load: 1, state: "blocked" });
  } else {
    wc.emit(reason);
    expect(status().state).toBe(reason === "unresponsive" ? "unresponsive" : "stopped");
  }
  expect(win.contentView.removeChildView).toHaveBeenCalledWith(view);
  expect(wc.close).toHaveBeenCalledExactlyOnceWith({ waitForBeforeUnload: false });
});

test("clip the view, follow zoom, and release focus before hiding or closing", async () => {
  const { open, send, win } = setup();
  await open();
  const view = views[0]!;
  const wc = view.webContents;
  expect(wc.focus).not.toHaveBeenCalled();
  send("place", key, rect);
  expect(view.setBounds).toHaveBeenCalledWith(rect);
  expect(wc.setZoomMode).toHaveBeenCalledWith("manual");
  win.webContents.getZoomFactor.mockReturnValue(2);
  win.emit("resize");
  expect(view.setBounds).toHaveBeenLastCalledWith({ x: 2, y: 4, width: 98, height: 76 });
  expect(wc.setZoomFactor).toHaveBeenLastCalledWith(2);
  win.webContents.getZoomFactor.mockReturnValue(1);
  win.webContents.emit("zoom-changed");
  expect(view.setBounds).toHaveBeenLastCalledWith(rect);
  expect(wc.setZoomFactor).toHaveBeenLastCalledWith(1);
  expect(clipped({ x: -1, y: 1, width: 10, height: 8 }, 1.5, [100, 80])).toEqual({
    x: 0,
    y: 2,
    width: 13,
    height: 11,
  });
  for (const change of [{ width: NaN }, { x: Infinity }, { x: 200 }, { height: 0 }, { width: -1 }])
    expect(clipped({ ...rect, ...change }, 1, [100, 80])).toBeNull();
  send("focus");
  send("place", key, null);
  expect(win.webContents.focus).toHaveBeenCalledOnce();
  send("place", key, rect);
  expect(wc.focus).toHaveBeenCalledOnce();
  send("focus");
  send("close");
  expect(win.webContents.focus).toHaveBeenCalledTimes(2);
});

test("only a focused visible page reports registered keys and Escape, once", async () => {
  const { open, send, status, win, ipc } = setup();
  await open();
  const wc = views[0]!.webContents;
  const combo = { key: "k", ctrl: true, alt: false, shift: false, code: "KeyK" };
  const padded = { ...combo, key: "" };
  padded.key = "🦈" + "k".repeat(16384 - 4 - Buffer.byteLength(JSON.stringify([padded])));
  expect(shortcuts([padded])).toEqual([padded]);
  expect(shortcuts([{ ...padded, key: padded.key + "x" }])).toEqual([]);
  send("shortcuts", [combo]);
  const press = (key: string, isAutoRepeat = false, type = "keyDown") => {
    const preventDefault = vi.fn();
    wc.emit(
      "before-input-event",
      { preventDefault },
      { key, control: true, alt: false, shift: false, type, isAutoRepeat },
    );
    return preventDefault.mock.calls.length;
  };
  for (const action of ["focus", "close", "place", "shortcuts"] as const)
    ipc.emit(
      pageChannels[action],
      { sender: wc, senderFrame: {} },
      action === "shortcuts" ? [] : key,
      rect,
    );
  expect(wc.close).not.toHaveBeenCalled();
  expect(press("k")).toBe(0);
  send("place", key, rect);
  expect(press("k")).toBe(0);
  send("focus");
  expect(press("a")).toBe(0);
  win.webContents.send.mockClear();
  expect(press("k", true)).toBe(1);
  expect(press("k", false, "keyUp")).toBe(1);
  expect(win.webContents.send).not.toHaveBeenCalled();
  expect(press("k")).toBe(1);
  expect(status()).toEqual({ load: 1, state: "shortcut", shortcut: 0 });
  expect(press("Escape")).toBe(1);
  expect(status().shortcut).toBe("escape");
  expect(win.webContents.send).toHaveBeenCalledTimes(2);
  expect(win.webContents.focus).toHaveBeenCalledOnce();
  send("place", key, null);
  expect(press("k")).toBe(0);
});

test("a session preload prevents all loads", async () => {
  const { open, status } = setup();
  partition.getPreloadScripts.mockReturnValueOnce([{}]);
  await open();
  expect(status().state).toBe("unsafe");
  expect(views).toHaveLength(0);
});

test("a replacement supersedes delayed HTML and a temporary outage preserves a loaded view", async () => {
  const { open, send, request, status, server, machines } = setup();
  const first = deferred<RequestOutcome>();
  request.mockReturnValueOnce(first.promise);
  send("open");
  await open({ ...key, rev: 2, load: 2 });
  first.resolve(answer("p", "older"));
  await first.promise;
  expect(views).toHaveLength(1);
  const wc = views[0]!.webContents;
  const address = wc.loadURL.mock.calls[0]![0];
  const read = (url: string) => partition.protocol.handle.mock.calls[0]![1]({ url }) as Response;
  expect(await read(address).text()).toBe("hello");
  server.state.state = "connecting";
  machines.emit("change", [{ id: "local", active: true }]);
  expect(wc.close).not.toHaveBeenCalled();
  await open({ ...key, load: 3 });
  expect(wc.close).toHaveBeenCalledOnce();
  expect(status()).toEqual({ state: "offline", load: 3 });
});

test("a closed page cannot consume unserved HTML or act on old placement", async () => {
  const { open, send } = setup();
  await open();
  const url = views[0]!.webContents.loadURL.mock.calls[0]![0];
  send("close");
  await open({ ...key, load: 2 });
  expect(partition.protocol.handle.mock.calls[0]![1]({ url }).status).toBe(404);
  send("place", key, rect);
  expect(views[1]!.setBounds).not.toHaveBeenCalled();
});

test("rejects malformed shortcut data before serializing any nested values", () => {
  const item = { key: "a", ctrl: true, alt: false, shift: false };
  for (const bad of [
    null,
    [null],
    [{ ...item, code: 2n }],
    [{ ...item, ctrl: 1 }],
    [{ ...item, extra: 2n }],
    [{ ...item, key: "n".repeat(16385) }],
    Array(16385).fill(item),
  ]) {
    expect(shortcuts(bad)).toEqual([]);
  }
});

test("only newer loads can replace a view or switch its session", async () => {
  const { open, send, request } = setup();
  await open({ ...key, session: "new", load: 3 });
  for (const load of [3, 2]) {
    send("open", { ...key, session: "new", load });
    expect(request).toHaveBeenCalledOnce();
    send("open", { ...key, page: "different", load });
    expect(views[0]!.webContents.close).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  }
});

test("a new shell can start its own load numbers", async () => {
  const { win, open, request } = setup();
  await open({ ...key, load: 4 });
  win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  await open();
  expect(request).toHaveBeenCalledTimes(2);
});

test("a connection change retires the pending response before navigation finishes", async () => {
  const { server, machines, send, status } = setup();
  const loading = deferred<void>();
  navigate.mockReturnValueOnce(loading.promise);
  send("open");
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  const url = navigate.mock.calls[0]![0];
  server.state = { ...server.state, connection: 2 };
  machines.emit("change", [{ id: "local", active: true }]);
  const response = partition.protocol.handle.mock.calls[0]![1]({ url });
  loading.resolve();
  expect(response).toMatchObject({ status: 404, body: null });
  expect(views[0]!.webContents.close).toHaveBeenCalledOnce();
  expect(status()).toEqual({ load: 1, state: "offline" });
});

test.each(["closed", "reconnected", "different machine"])(
  "check the read before preparing a view when %s",
  async (reason) => {
    const { request, send, server, status } = setup();
    const read = deferred<RequestOutcome>();
    request.mockReturnValueOnce(read.promise);
    send("open");
    if (reason === "closed") send("close");
    if (reason === "reconnected") server.state = { ...server.state, connection: 2 };
    read.resolve(answer("p", "hello", reason === "different machine" ? "abcdef123456" : "local"));
    await setImmediate();
    expect(fromPartition).not.toHaveBeenCalled();
    expect(status()).toEqual(reason === "closed" ? undefined : { load: 1, state: "offline" });
  },
);

test.each(["closed", "reconnected", "connecting", "switched"])(
  "check the load after session setup when %s",
  async (reason) => {
    const { send, server, status } = setup();
    const proxy = deferred<void>();
    partition.setProxy.mockReturnValueOnce(proxy.promise);
    send("open");
    await vi.waitFor(() => expect(partition.setProxy).toHaveBeenCalledOnce());
    if (reason === "closed") send("close");
    if (reason === "reconnected") server.state = { ...server.state, connection: 2 };
    if (reason === "connecting") server.state.state = "connecting";
    if (reason === "switched") server.chosen = remote;
    proxy.resolve();
    await setImmediate();
    expect(partition.protocol.handle).toHaveBeenCalledOnce();
    if (reason === "switched") {
      expect(views).toHaveLength(1);
      return;
    }
    expect(views).toHaveLength(0);
    expect(status()).toEqual(reason === "closed" ? undefined : { load: 1, state: "offline" });
  },
);

test.each(["closed", "reconnected"])("check the load after navigation when %s", async (reason) => {
  const { send, server, status } = setup();
  const loading = deferred<void>();
  navigate.mockReturnValueOnce(loading.promise);
  send("open");
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  if (reason === "closed") send("close");
  else server.state = { ...server.state, connection: 2 };
  loading.resolve();
  await setImmediate();
  const wc = views[0]!.webContents;
  expect(wc.setVisualZoomLevelLimits).toHaveBeenCalledTimes(reason === "closed" ? 0 : 1);
  expect(wc.close).toHaveBeenCalledOnce();
  expect(status()).toEqual(reason === "closed" ? undefined : { load: 1, state: "offline" });
});

test("closing during link setup leaves the view detached", async () => {
  const { send, status } = setup();
  const loading = deferred<void>();
  const links = deferred<void>();
  navigate.mockReturnValueOnce(loading.promise);
  send("open");
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  const view = views[0]!;
  const install = view.webContents.executeJavaScriptInIsolatedWorld;
  install.mockReturnValueOnce(links.promise);
  send("place", key, rect);
  loading.resolve();
  await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
  send("close");
  links.resolve();
  await setImmediate();
  expect(view.webContents.close).toHaveBeenCalledOnce();
  expect(view.setBounds).not.toHaveBeenCalled();
  expect(status()).toBeUndefined();
});
