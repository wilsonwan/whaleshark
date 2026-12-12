import type { BrowserWindow } from "electron";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { smokeReport } from "./smoke-timing";

const getPath = vi.fn<() => string>();
const ipc = new EventEmitter();
const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
const nativeTheme = { themeSource: "system" };
vi.mock("electron", () => ({
  app: { getPath },
  ipcMain: Object.assign(ipc, { handle: handlers.set.bind(handlers) }),
  nativeTheme,
  session: { defaultSession: { webRequest: { onBeforeRequest: vi.fn() } } },
}));
const { isLocalRequest, installSmokeChecks } = await import("./smoke");

test("only the app's own files count as local requests", () => {
  expect(isLocalRequest("file:///app/web/dist/assets/geist-latin-wght-normal.woff2")).toBe(true);
  expect(isLocalRequest("devtools://devtools/bundled/inspector.html")).toBe(true);
  expect(isLocalRequest("https://fonts.gstatic.com/s/geist.woff2")).toBe(false);
  expect(isLocalRequest("http://127.0.0.1:5173/")).toBe(false);
  expect(isLocalRequest("data:font/woff2;base64,AAAA")).toBe(false);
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

test("the Windows shell allows its 90 second render wait before the step limit", ({
  onTestFinished,
}) => {
  smokeProfile(onTestFinished);
  const window = { webContents: new EventEmitter() } as unknown as BrowserWindow;
  const fail = vi.fn();
  installSmokeChecks(window, {
    project: "",
    label: "test",
    clientVersion: "1.0.0",
    fail,
    pass: vi.fn(),
  });
  vi.advanceTimersByTime(119_999);
  expect(fail).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(fail).toHaveBeenCalledExactlyOnceWith("Desktop smoke step timed out: Shell");
});

test("only the main frame of the live smoke window can use the smoke channels", async ({
  onTestFinished,
}) => {
  const profile = smokeProfile(onTestFinished);
  const started = Date.now();
  const executeJavaScript = vi.fn<() => Promise<unknown>>().mockResolvedValue(false);
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    focus: vi.fn(),
    executeJavaScript,
  });
  const own = { sender, senderFrame: sender.mainFrame };
  let destroyed = false;
  const window = { webContents: sender, isDestroyed: () => destroyed } as unknown as BrowserWindow;
  const pass = vi.fn();
  const fail = vi.fn();
  installSmokeChecks(window, { project: "project", label: "test", pass, fail });
  sender.emit("dom-ready");
  expect(sender.focus).toHaveBeenCalledOnce();
  const send = (event: unknown) => {
    ipc.emit("smoke-step", event, "Add project");
    ipc.emit("csp-violation", event, "script-src", "file");
    ipc.emit("smoke-failed", event, "error");
    ipc.emit("smoke-passed", event, "test");
    handlers.get("smoke-color-scheme")!(event, "dark");
    return handlers.get("smoke-project")!(event);
  };
  expect(send({ ...own, sender: {} })).toBeUndefined();
  expect(send({ ...own, senderFrame: {} })).toBeUndefined();
  destroyed = true;
  expect(send(own)).toBeUndefined();
  expect(executeJavaScript).not.toHaveBeenCalled();
  expect(pass).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
  expect(nativeTheme.themeSource).toBe("system");
  expect(smokeReport(profile, started, false)).toBe("Launch 0 ms\nFailed during Shell 0 ms\n");
  destroyed = false;
  expect(send(own)).toBe("project");
  expect(nativeTheme.themeSource).toBe("dark");
  expect(smokeReport(profile, started, true)).toBe(
    "Launch 0 ms\nShell 0 ms\nAdd project 0 ms\nDesktop bridge 0 ms\n",
  );
  expect(executeJavaScript).toHaveBeenCalledExactlyOnceWith(
    "window.whaleshark.notifications.supported()",
  );
  await Promise.resolve();
  expect(pass).toHaveBeenCalledOnce();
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
});
