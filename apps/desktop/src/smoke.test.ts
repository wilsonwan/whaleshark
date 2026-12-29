import type { BrowserWindow } from "electron";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { notePassed, smokeResult } from "./smoke-timing";

const getPath = vi.fn<() => string>();
const ipc = new EventEmitter();
const handlers = new Map<string, (event: unknown, ...values: unknown[]) => unknown>();
const nativeTheme = { themeSource: "system" };
const getAllWindows = vi.fn(() => [{}]);
vi.mock("electron", () => ({
  app: { getPath },
  BrowserWindow: { getAllWindows },
  ipcMain: Object.assign(ipc, { handle: handlers.set.bind(handlers) }),
  nativeTheme,
  session: { defaultSession: { webRequest: { onBeforeRequest: vi.fn() } } },
}));
const { coloursIn, countVisits, isLocalRequest, installSmokeChecks } = await import("./smoke");

test("only the app's own files count as local requests", () => {
  expect(isLocalRequest("file:///app/web/dist/assets/geist-latin-wght-normal.woff2")).toBe(true);
  expect(isLocalRequest("devtools://devtools/bundled/inspector.html")).toBe(true);
  expect(isLocalRequest("https://fonts.gstatic.com/s/geist.woff2")).toBe(false);
  expect(isLocalRequest("http://127.0.0.1:5173/")).toBe(false);
  expect(isLocalRequest("data:font/woff2;base64,AAAA")).toBe(false);
});

test("a picture's colours are listed once each, the most common first", () => {
  expect(coloursIn(Buffer.alloc(0))).toEqual([]);
  expect(coloursIn(Buffer.from([1, 2, 3, 255, 1, 2, 3, 255]))).toEqual(["rgb(3, 2, 1)"]);
  expect(coloursIn(Buffer.from([1, 2, 4, 255, 1, 2, 3, 255, 1, 2, 3, 255]))).toEqual([
    "rgb(3, 2, 1)",
    "rgb(4, 2, 1)",
  ]);
});

test("the server for a closed page counts connections and requests from nothing", async () => {
  const visits = await countVisits();
  expect(visits).toMatchObject({ connections: 0, requests: [] });
  await fetch(`${visits.address}/image.png`, { headers: { connection: "close" } });
  expect(visits).toMatchObject({ connections: 1, requests: ["/image.png"] });
});

function smokeProfile(cleanup: (fn: () => void) => void) {
  const profile = mkdtempSync(join(tmpdir(), "smoke-"));
  getPath.mockReturnValue(profile);
  vi.useFakeTimers();
  cleanup(() => {
    ipc.removeAllListeners();
    handlers.clear();
    vi.useRealTimers();
    rmSync(profile, { recursive: true, force: true });
  });
  return profile;
}

test("only the main frame of the live smoke window can use the smoke channels", async ({
  onTestFinished,
}) => {
  const profile = smokeProfile(onTestFinished);
  const started = Date.now();
  const executeJavaScript = vi.fn<() => Promise<unknown>>().mockResolvedValue(false);
  const sendInputEvent = vi.fn();
  let attached = false;
  const sendCommand = vi.fn(async (_method: string, _params: { type: string }) => {});
  const tools = { isAttached: () => attached, attach: () => (attached = true), sendCommand };
  const capturePage = vi.fn(async () => ({ toBitmap: () => Buffer.alloc(8) }));
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    focus: vi.fn(),
    sendInputEvent,
    capturePage,
    executeJavaScript,
    debugger: tools,
  });
  const own = { sender, senderFrame: sender.mainFrame };
  let destroyed = false;
  const window = { webContents: sender, isDestroyed: () => destroyed } as unknown as BrowserWindow;
  const pass = vi.fn();
  const ownWindowProblem = vi
    .fn<() => Promise<string | undefined>>()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce("It reaches the app")
    .mockRejectedValueOnce(new Error("gone"));
  const fail = vi.fn();
  installSmokeChecks(window, {
    project: "project",
    pageFile: join(profile, "page.html"),
    machineName: () => "studio",
    label: "test",
    ownWindowProblem,
    pass,
    fail,
  });
  sender.emit("dom-ready");
  expect(sender.focus).toHaveBeenCalledOnce();
  const send = (event: unknown) => {
    ipc.emit("smoke-step", event, "Add folder");
    ipc.emit("smoke-wait", event, "the folder");
    ipc.emit("csp-violation", event, "script-src", "file");
    ipc.emit("smoke-failed", event, "error");
    ipc.emit("smoke-passed", event, "test");
    handlers.get("smoke-color-scheme")!(event, "dark");
    void handlers.get("smoke-hover")!(event, 1.6, 2);
    void handlers.get("smoke-colours")!(event);
    void handlers.get("smoke-page")!(event, "<p>");
    void handlers.get("smoke-press")!(event, 3.4, 4);
    const name = handlers.get("smoke-machine-name")!(event);
    expect(name).toBe(handlers.get("smoke-project")!(event) && "studio");
    return handlers.get("smoke-project")!(event);
  };
  expect(send({ ...own, sender: {} })).toBeUndefined();
  expect(send({ ...own, senderFrame: {} })).toBeUndefined();
  destroyed = true;
  expect(send(own)).toBeUndefined();
  expect(executeJavaScript).not.toHaveBeenCalled();
  expect(sendInputEvent).not.toHaveBeenCalled();
  expect(capturePage).not.toHaveBeenCalled();
  expect(attached).toBe(false);
  expect(existsSync(join(profile, "page.html"))).toBe(false);
  expect(pass).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
  expect(nativeTheme.themeSource).toBe("system");
  expect(smokeResult(profile, started, { code: 1 }).report).toBe(
    "Launch 0 ms\nFailed during Shell 0 ms\nEnded with exit code 1\nThe app wrote down no reason\n",
  );
  destroyed = false;
  expect(send(own)).toBe("project");
  expect(nativeTheme.themeSource).toBe("dark");
  expect(sendInputEvent).toHaveBeenCalledExactlyOnceWith({ type: "mouseMove", x: 2, y: 2 });
  expect(capturePage).toHaveBeenCalledOnce();
  notePassed(profile);
  expect(smokeResult(profile, started, { code: 0 }).report).toBe(
    "Launch 0 ms\nShell 0 ms\nAdd folder 0 ms\nDesktop bridge 0 ms\n",
  );
  expect(executeJavaScript).toHaveBeenCalledExactlyOnceWith(
    "window.whaleshark.notifications.supported()",
  );
  await vi.waitFor(() => expect(pass).toHaveBeenCalledOnce());
  expect(fail.mock.calls).toEqual([
    ["CSP violation: script-src file"],
    ["Smoke check failed: error"],
  ]);
  executeJavaScript.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("missing"));
  ipc.emit("smoke-passed", own, "test");
  ipc.emit("smoke-passed", own, "test");
  await Promise.resolve();
  expect(pass).toHaveBeenCalledOnce();
  expect(fail.mock.calls.slice(2)).toEqual([
    ["No notification support answer"],
    ["Could not check the notifications interface"],
  ]);
  executeJavaScript.mockResolvedValue(true);
  ipc.emit("smoke-passed", own, "test");
  ipc.emit("smoke-passed", own, "test");
  await vi.waitFor(() => expect(fail).toHaveBeenCalledTimes(6));
  expect(fail.mock.calls.slice(4)).toEqual([
    ["It reaches the app"],
    ["Could not check a window that the page opens"],
  ]);
  expect(pass).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(readFileSync(join(profile, "page.html"), "utf8")).toBe("<p>"));
  await vi.waitFor(() =>
    expect(sendCommand.mock.calls.map(([, { type }]) => type)).toEqual([
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
    ]),
  );
  expect(sendCommand).toHaveBeenLastCalledWith("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: 3,
    y: 4,
    button: "left",
    clickCount: 1,
  });
});

function smokeChecks(cleanup: (fn: () => void) => void) {
  const profile = smokeProfile(cleanup);
  const sender = Object.assign(new EventEmitter(), { mainFrame: {} });
  const own = { sender, senderFrame: sender.mainFrame };
  const fail = vi.fn();
  installSmokeChecks(
    { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow,
    {
      project: "project",
      pageFile: join(profile, "page.html"),
      machineName: () => undefined,
      label: "test",
      ownWindowProblem: async () => undefined,
      pass: vi.fn(),
      fail,
    },
  );
  return { sender, own, fail };
}

test("what a closed page reports while the app parses it counts only during that check", ({
  onTestFinished,
}) => {
  const { own, fail } = smokeChecks(onTestFinished);
  const report = (directive: string) => ipc.emit("csp-violation", own, directive, "inline");
  ipc.emit("smoke-step", own, "Files");
  report("script-src-attr");
  report("base-uri");
  expect(fail).not.toHaveBeenCalled();
  report("script-src-elem");
  ipc.emit("smoke-step", own, "Terminal");
  report("base-uri");
  expect(fail.mock.calls).toEqual([
    ["CSP violation: script-src-elem inline"],
    ["CSP violation: base-uri inline"],
  ]);
});

test("a frame that cannot load counts, except during the check of a closed page", ({
  onTestFinished,
}) => {
  const { sender, own, fail } = smokeChecks(onTestFinished);
  const failed = (isMainFrame: boolean) =>
    sender.emit("did-fail-load", {}, -30, "ERR_BLOCKED_BY_CSP", "http://127.0.0.1/", isMainFrame);
  failed(false);
  expect(fail).toHaveBeenCalledTimes(1);
  ipc.emit("smoke-step", own, "Files");
  failed(false);
  expect(fail).toHaveBeenCalledTimes(1);
  failed(true);
  expect(fail).toHaveBeenCalledTimes(2);
  ipc.emit("smoke-step", own, "Terminal");
  failed(false);
  expect(fail.mock.calls).toEqual(
    Array.from({ length: 3 }, () => ["Load failed: -30 ERR_BLOCKED_BY_CSP"]),
  );
});
