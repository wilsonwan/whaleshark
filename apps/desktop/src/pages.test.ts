import { setImmediate } from "node:timers/promises";
import { EventEmitter } from "node:events";
import { expect, test, vi, beforeEach } from "vite-plus/test";
import { visualColours } from "@whaleshark/protocol";
import type { BrowserWindow } from "electron";
import type { MachineServers, Machines } from "./ssh/machines";
import type { RequestOutcome } from "./server-connection";
import { pageChannels } from "./page-channels";
import {
  attach,
  forgetPages,
  fromPartition,
  guests,
  partition,
  served,
  views,
  type Guest,
} from "./page-test-support";
import { replyStyle } from "./page-view";
import { installPages, type PageKey } from "./pages";
import { shortcuts } from "./view-placement";

vi.mock("electron", async () => (await import("./page-test-support")).electron);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

beforeEach(forgetPages);

const title = "🦈".repeat(119) + "\u202e";
const remote = "abcdef123456";
const key: PageKey = { machine: "local", session: "s", page: "p", load: 1, rev: 1 };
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
  const handlers = new Map<string, (event: never, ...values: unknown[]) => unknown>();
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    send: vi.fn(),
    isDestroyed: () => false,
  });
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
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
  const { clear, draw } = installPages(
    { on: (k, fn) => ipc.on(k, fn), handle: (k, fn) => handlers.set(k, fn) },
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
  const ask = (
    action: "capture" | "element",
    value: unknown = key,
    place?: unknown,
    senderFrame: object = webContents.mainFrame,
  ) =>
    handlers.get(pageChannels[action])!(
      { sender: webContents, senderFrame } as never,
      value,
      place,
    );
  const status = () => webContents.send.mock.calls.at(-1)?.[1];
  const states = () => webContents.send.mock.calls.map(([, event]) => event);
  /** Opens a page up to where the shell is told its address, or that there is none. */
  const start = async (value = key) => {
    send("open", value);
    await vi.waitFor(() => expect(status()?.load).toBe(value.load), { interval: 1 });
    return status().state === "attach" ? attach(webContents, { src: status().url }) : undefined;
  };
  const finish = async (guest: Guest) => {
    guest.emit("did-navigate", {}, guest.url);
    guest.emit("did-finish-load");
    await vi.waitFor(() => expect(status().state).toBe("ready"), { interval: 1 });
  };
  /** Opens a page and shows it, unless it cannot be shown. */
  const open = async (value = key) => {
    const guest = await start(value);
    if (guest) await finish(guest);
    return guest!;
  };
  return {
    open,
    start,
    finish,
    states,
    send,
    ask,
    clear,
    draw,
    win,
    ipc,
    machines,
    server,
    request,
    status,
  };
}

test("proxy and its reload finish before every required route is checked or a page can attach", async () => {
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
  expect(guests).toHaveLength(0);
  reload.resolve();
  await loaded;
  expect(partition.resolveProxy.mock.calls).toEqual([
    ["https://example.test/"],
    ["ws://example.test/"],
    ["http://127.0.0.1/"],
  ]);
  expect(guests).toHaveLength(1);
});
test.each(["https:", "ws:", "http:"])("a fallback for %s prevents any page", async (scheme) => {
  const { open, status } = setup();
  partition.resolveProxy.mockImplementation(async (url) =>
    url.startsWith(scheme) ? "PROXY 127.0.0.1:1; DIRECT" : "PROXY 127.0.0.1:1",
  );
  try {
    await open();
    expect(status().state).toBe("unsafe");
    expect(guests).toHaveLength(0);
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
    { version: 0 },
    { version: 1.5 },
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
  expect(request).toHaveBeenNthCalledWith(
    2,
    "pages.read",
    { session: "s", page: "p" },
    undefined,
    remote,
    3,
  );
  late.resolve(answer());
  await late.promise;
  expect(guests).toHaveLength(1);
  expect(status()).toEqual({ load: 2, state: "ready", title, height: 0 });
  request.mockResolvedValueOnce({
    ...answer(),
    machine: server.chosen,
    outcome: "result",
    connection: 2,
    result: {},
  });
  await open({ ...key, machine: server.chosen, load: 3 });
  expect(status().state).toBe("offline");
  expect(guests).toHaveLength(1);
});

test("no page can open without an active machine", () => {
  const { send, request } = setup(true);
  for (const machine of ["local", remote, null, "no-machine"]) send("open", { ...key, machine });
  expect(request).not.toHaveBeenCalled();
});

test("an earlier version is read by its number", async () => {
  const { open, request } = setup();
  await open({ ...key, version: 3 });
  expect(request).toHaveBeenLastCalledWith(
    "pages.read",
    { session: "s", page: "p", version: 3 },
    undefined,
    "local",
    1,
  );
});

test("validates multibyte HTML at the byte limit, matching ids and errors before loading", async () => {
  const { open, request, status } = setup();
  const html = "🦈".repeat(1024 * 1024);
  request.mockResolvedValueOnce(answer("p", html));
  await open({ ...key, session: "🦈".repeat(200) });
  expect(status()).toEqual({ load: 1, state: "ready", title, height: 0 });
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
  expect(guests).toHaveLength(1);
});

const style = {
  scheme: "dark",
  colours: Object.fromEntries(visualColours.map((name) => [name, "#010203"])),
  font: "Inter",
  mono: "monospace",
  radius: 6,
  textSize: 14,
  lineHeight: 1.5,
  faces: [],
};

test("a page starts in the app's style and scheme, and its address is served once", async () => {
  const { send, start, finish, status } = setup();
  send("style", style);
  const guest = (await start())!;
  const reader = served(guest.url).body!.getReader();
  const text = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await text()).toContain("--bg:#010203");
  const html = text();
  expect(guest.debugger.sendCommand).not.toHaveBeenCalled();
  await finish(guest);
  expect(await html).toBe("hello");
  expect(guest.debugger.sendCommand).toHaveBeenCalledWith("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  expect(status()).toEqual({ load: 1, state: "ready", title, height: 0 });
  expect(served(guest.url).status).toBe(404);
});

test("a new style reaches every running page, and a malformed one reaches none", async () => {
  const { send, open } = setup();
  const pages = [await open(), await open({ ...key, page: "q", load: 2 })];
  for (const guest of pages) guest.executeJavaScriptInIsolatedWorld.mockClear();
  send("style", { ...style, font: "x;}</style><script>" });
  for (const guest of pages) expect(guest.ran()).toEqual([]);
  send("style", style);
  for (const guest of pages) {
    expect(guest.ran()).toEqual([expect.stringContaining("--bg:#010203")]);
    expect(guest.debugger.sendCommand).toHaveBeenCalledOnce();
  }
  expect(guests).toHaveLength(2);
});

test("the shell gets a picture of a page that shows, on the app's own background", async () => {
  const { send, ask, start, finish } = setup();
  send("style", style);
  const guest = (await start())!;
  expect(await ask("capture")).toBeNull();
  await finish(guest);
  guest.executeJavaScriptInIsolatedWorld.mockResolvedValue([1, 2, 3, 255]);
  expect(await ask("capture")).toBe(`data:image/jpeg;base64,${btoa("jpeg 90 of 3,2,1,255")}`);
  expect(await ask("capture", { ...key, load: 2 })).toBeNull();
  expect(await ask("capture", { ...key, session: "other" })).toBeNull();
  expect(await ask("capture", key, undefined, {})).toBeNull();
  guest.capturePage.mockRejectedValue(new Error("gone"));
  expect(await ask("capture")).toBeNull();
});

test("a pressed place is named by the element there", async () => {
  const { ask, open } = setup();
  const guest = await open();
  const run = guest.executeJavaScriptInIsolatedWorld;
  run.mockResolvedValue({ kind: "button", name: " Connect\n\u202e“now” " });
  expect(await ask("element", key, { x: 0.5, y: 0.25 })).toBe("the button “Connect now”");
  expect(guest.ran().at(-1)).toMatch(/\(0\.5,0\.25\)$/);
  run.mockResolvedValue({ kind: "text", name: "🦈".repeat(80) });
  expect(await ask("element", key, { x: 0, y: 1 })).toBe(`the text “${"🦈".repeat(59)}…”`);
  for (const found of [null, { kind: "button", name: " " }, { kind: "a “b”", name: "c" }, "x"]) {
    run.mockResolvedValue(found);
    expect(await ask("element", key, { x: 0, y: 1 })).toBeNull();
  }
  run.mockClear();
  for (const place of [undefined, { x: 2, y: 0 }, { x: "0);alert(1", y: 0 }])
    expect(await ask("element", key, place)).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

test("the height comes from the page's own size, in CSS pixels, once it is ready", async () => {
  const { start, finish, status, states } = setup();
  const guest = (await start())!;
  guest.getZoomFactor.mockReturnValue(1.5);
  guest.emit("preferred-size-changed", {}, { width: 700, height: 300 });
  expect(states().map(({ state }) => state)).toEqual(["attach"]);
  await finish(guest);
  expect(status().height).toBe(200);
  guest.emit("preferred-size-changed", {}, { width: 700, height: 301 });
  expect(status()).toEqual({ load: 1, state: "height", height: 201 });
  guest.emit("preferred-size-changed", {}, { width: 700, height: 1e12 });
  expect(status().height).toBe(1_000_000);
  guest.emit("preferred-size-changed", {}, { width: 700, height: Number.NaN });
  expect(status().height).toBe(1_000_000);
});

test("a page scrolls by itself only outside the reply, and starts from its top in it", async () => {
  const { send, open } = setup();
  const guest = await open();
  expect(guest.insertCSS).toHaveBeenCalledExactlyOnceWith(replyStyle, { cssOrigin: "user" });
  guest.executeJavaScriptInIsolatedWorld.mockClear();
  send("whole", key, true);
  await vi.waitFor(() => expect(guest.ran()).toHaveLength(1), { interval: 1 });
  expect(guest.removeInsertedCSS).toHaveBeenCalledExactlyOnceWith("reply");
  send("whole", key, true);
  send("whole", { ...key, load: 9 }, false);
  await setImmediate();
  expect(guest.insertCSS).toHaveBeenCalledOnce();
  send("whole", key, false);
  await vi.waitFor(() => expect(guest.insertCSS).toHaveBeenCalledTimes(2), { interval: 1 });
  expect(guest.ran()).toEqual([
    expect.stringContaining("top:globalThis.scrolled"),
    expect.stringContaining("top:0"),
  ]);
});

test("a page opened outside the reply never gets the reply's style", async () => {
  const { send, start, finish } = setup();
  const guest = (await start())!;
  send("whole", key, true);
  await finish(guest);
  expect(guest.insertCSS).not.toHaveBeenCalled();
});

test("the seventh page ends the oldest one in the reply, and the window closes the others", async () => {
  const { open, send, clear, states } = setup();
  for (let i = 1; i <= 6; i++) await open({ ...key, load: i, page: String(i) });
  send("whole", { ...key, page: "1", load: 1 }, true);
  await open({ ...key, page: "7", load: 7 });
  expect(states()).toContainEqual({ load: 2, state: "evicted" });
  expect(guests.map((guest) => guest.closed)).toEqual([
    false,
    true,
    false,
    false,
    false,
    false,
    false,
  ]);
  clear();
  for (const guest of guests)
    expect(guest.close).toHaveBeenCalledExactlyOnceWith({ waitForBeforeUnload: false });
});

test.each([
  "reload",
  "window",
  "shell crash",
  "shell destroyed",
  "session",
  "disconnect",
  "gone",
  "close",
  "unresponsive",
  "render-process-gone",
  "failure",
  "leaving",
  "leaving by a failed load",
  "leaving anyway",
])("ends the page on %s", async (reason) => {
  const { win, send, open, machines, status } = setup();
  const guest = await open();
  expect(guest.setVisualZoomLevelLimits).toHaveBeenCalledWith(1, 1);
  expect(guest.ran()).toContainEqual(expect.stringContaining("auxclick"));
  guest.emit("did-fail-load", {}, -1, "", "another", false);
  guest.emit("will-frame-navigate", { preventDefault: vi.fn(), isMainFrame: false });
  expect(guest.close).not.toHaveBeenCalled();
  const shell: Record<string, () => unknown> = {
    reload: () =>
      win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false }),
    "shell crash": () => win.webContents.emit("render-process-gone"),
    "shell destroyed": () => win.webContents.emit("destroyed"),
    window: () => win.emit("closed"),
    session: () => send("open", { ...key, session: "s2", load: 2 }),
    disconnect: () => machines.emit("change", [{ id: "local", active: false }]),
    gone: () => machines.emit("change", []),
    close: () => send("close"),
  };
  const page: Record<string, [() => unknown, string]> = {
    unresponsive: [() => guest.emit("unresponsive"), "unresponsive"],
    "render-process-gone": [() => guest.emit("render-process-gone"), "stopped"],
    failure: [() => guest.emit("did-fail-load", {}, -1, "", guest.url, true), "stopped"],
    leaving: [
      () => guest.emit("will-frame-navigate", { preventDefault: vi.fn(), isMainFrame: true }),
      "blocked",
    ],
    "leaving by a failed load": [
      () => guest.emit("did-fail-load", {}, -1, "", "another", true),
      "blocked",
    ],
    "leaving anyway": [() => guest.emit("did-navigate", {}, "another"), "blocked"],
  };
  if (shell[reason]) shell[reason]();
  else {
    page[reason]![0]();
    expect(status()).toEqual({ load: 1, state: page[reason]![1] });
  }
  expect(guest.close).toHaveBeenCalledExactlyOnceWith({ waitForBeforeUnload: false });
  expect(guest.forcefullyCrashRenderer).toHaveBeenCalledTimes(reason === "unresponsive" ? 1 : 0);
});

test("a page keeps only registered keys and Escape from itself, and tells them once", async () => {
  const { open, send, status, win, ipc } = setup();
  const guest = await open();
  const combo = { key: "k", ctrl: true, alt: false, shift: false, code: "KeyK" };
  const padded = { ...combo, key: "" };
  padded.key = "🦈" + "k".repeat(16384 - 4 - Buffer.byteLength(JSON.stringify([padded])));
  expect(shortcuts([padded])).toEqual([padded]);
  expect(shortcuts([{ ...padded, key: padded.key + "x" }])).toEqual([]);
  send("shortcuts", [combo]);
  const press = (pressed: string, isAutoRepeat = false, type = "keyDown") => {
    const preventDefault = vi.fn();
    guest.emit(
      "before-input-event",
      { preventDefault },
      { key: pressed, control: true, alt: false, shift: false, type, isAutoRepeat },
    );
    return preventDefault.mock.calls.length;
  };
  for (const action of ["close", "whole", "style", "shortcuts"] as const)
    ipc.emit(
      pageChannels[action],
      { sender: guest, senderFrame: {} },
      action === "shortcuts" ? [] : key,
      true,
    );
  expect(guest.close).not.toHaveBeenCalled();
  expect(guest.removeInsertedCSS).not.toHaveBeenCalled();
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
});

test("a session preload prevents all loads", async () => {
  const { open, status } = setup();
  partition.getPreloadScripts.mockReturnValueOnce([{}]);
  await open();
  expect(status().state).toBe("unsafe");
  expect(guests).toHaveLength(0);
});

test("an address attaches only once, and never after its page is closed", async () => {
  const { send, start, win, status } = setup();
  const first = (await start())!;
  expect(attach(win.webContents, { src: first.url })).toBeUndefined();
  send("open", { ...key, load: 2 });
  await vi.waitFor(() => expect(status()).toMatchObject({ load: 2, state: "attach" }));
  const { url } = status();
  send("close", { ...key, load: 2 });
  expect(attach(win.webContents, { src: url })).toBeUndefined();
  expect(served(url).status).toBe(404);
});

test("a replacement supersedes delayed HTML and a temporary outage preserves a shown page", async () => {
  const { open, send, request, status, server, machines } = setup();
  const first = deferred<RequestOutcome>();
  request.mockReturnValueOnce(first.promise);
  send("open");
  const guest = await open({ ...key, rev: 2, load: 2 });
  first.resolve(answer("p", "older"));
  await first.promise;
  expect(guests).toHaveLength(1);
  expect(await served(guest.url).text()).toMatch(/hello$/);
  server.state.state = "connecting";
  machines.emit("change", [{ id: "local", active: true }]);
  expect(guest.close).not.toHaveBeenCalled();
  await open({ ...key, load: 3 });
  expect(guest.close).toHaveBeenCalledOnce();
  expect(status()).toEqual({ state: "offline", load: 3 });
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

test("only newer loads can replace a page or switch its session", async () => {
  const { open, send, request } = setup();
  const guest = await open({ ...key, session: "new", load: 3 });
  send("close", { ...key, session: "new", load: 2 });
  send("close", { ...key, session: "old", load: 3 });
  for (const load of [3, 2]) {
    send("open", { ...key, session: "new", load });
    send("open", { ...key, page: "different", load });
  }
  expect(guest.close).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
});

test("a visual is drawn out of sight in the look asked for, once the shell told its own", async () => {
  const { send, draw, clear } = setup();
  const signal = new AbortController().signal;
  const wanted = { width: 360, pictureHeight: 0 };
  await expect(draw("ok", wanted, signal)).rejects.toThrow(/no style/);
  const { faces: _, ...light } = { ...style, scheme: "light" as const };
  const face = { family: "Inter", data: "data:font/woff2;base64,AAAA", range: "U+0-FF" };
  send("style", { ...style, faces: [face] }, light);
  for (const scheme of [undefined, "light"] as const) {
    const drawing = draw("ok", { ...wanted, scheme }, signal);
    await vi.waitFor(() => expect(views.at(-1)?.url).toBeTruthy(), { interval: 1 });
    const contents = views.at(-1)!;
    contents.emit("did-navigate", {}, contents.url);
    const text = await served(contents.url).text();
    expect(text).toContain(`color-scheme:${scheme ?? "dark"}`);
    expect(text).toContain(face.data);
    clear();
    await expect(drawing).rejects.toThrow();
    expect(contents.close).toHaveBeenCalledOnce();
    views.length = 0;
  }
});

test("a new shell can start its own load numbers", async () => {
  const { win, open, request } = setup();
  await open({ ...key, load: 4 });
  win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  await open();
  expect(request).toHaveBeenCalledTimes(2);
});

test("a connection change retires a page that is still loading", async () => {
  const { server, machines, start, status } = setup();
  const guest = (await start())!;
  server.state = { ...server.state, connection: 2 };
  machines.emit("change", [{ id: "local", active: true }]);
  expect(served(guest.url)).toMatchObject({ status: 404, body: null });
  expect(guest.close).toHaveBeenCalledOnce();
  expect(status()).toEqual({ load: 1, state: "offline" });
});

test.each(["closed", "reconnected", "different machine"])(
  "check the read before preparing a page when %s",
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

test.each(["closed", "reconnected", "connecting"])(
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
    proxy.resolve();
    await setImmediate();
    expect(partition.protocol.handle).toHaveBeenCalledOnce();
    expect(guests).toHaveLength(0);
    expect(status()).toEqual(reason === "closed" ? undefined : { load: 1, state: "offline" });
  },
);

test.each(["closed", "reconnected"])("check the load after navigation when %s", async (reason) => {
  const { start, send, server, status } = setup();
  const guest = (await start())!;
  if (reason === "closed") send("close");
  else server.state = { ...server.state, connection: 2 };
  guest.emit("did-finish-load");
  await vi.waitFor(() => expect(guest.close).toHaveBeenCalledOnce(), { interval: 1 });
  await setImmediate();
  expect(guest.setVisualZoomLevelLimits).toHaveBeenCalledTimes(reason === "closed" ? 0 : 1);
  expect(status().state).toBe(reason === "closed" ? "attach" : "offline");
});

test("closing while links are being stopped never shows the page", async () => {
  const { start, send, status } = setup();
  const guest = (await start())!;
  const links = deferred<void>();
  guest.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(links.promise);
  guest.emit("did-finish-load");
  await vi.waitFor(() => expect(guest.ran()).toHaveLength(1), { interval: 1 });
  send("close");
  links.resolve();
  await setImmediate();
  expect(guest.close).toHaveBeenCalledOnce();
  expect(status().state).toBe("attach");
});

test("a selection is read in isolation and only bounded words and positions come back", async () => {
  const { open, status } = setup();
  const guest = await open();
  const run = guest.executeJavaScriptInIsolatedWorld;
  const words = { text: "One\nTwo", x: 0.5, top: 0.3, bottom: 0.6 };
  run.mockResolvedValue({ ...words, title: "Other", load: 10 });
  guest.emit("before-mouse-event", {}, { type: "mouseUp" });
  await setImmediate();
  expect(guest.ran().at(-1)).toContain("getSelection");
  expect(status()).toEqual({ state: "selection", load: 1, words });
  for (const value of [
    { text: "x".repeat(16385) },
    { text: " " },
    { x: -1 },
    { bottom: 0.2 },
    { top: NaN },
    { text: {} },
  ]) {
    run.mockResolvedValue({ ...words, ...value });
    guest.emit("before-mouse-event", {}, { type: "mouseUp" });
    await setImmediate();
    expect(status()).toEqual({ state: "selection", load: 1, words: null });
  }
});
