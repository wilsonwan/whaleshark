import type { BrowserWindow } from "electron";
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vite-plus/test";

const ipc = new EventEmitter();
const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
const nativeTheme = { themeSource: "system" };
vi.mock("electron", () => ({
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

test("only the main frame of the live smoke window can use the smoke channels", () => {
  const sender = Object.assign(new EventEmitter(), { mainFrame: {}, focus: vi.fn() });
  const own = { sender, senderFrame: sender.mainFrame };
  let destroyed = false;
  const window = { webContents: sender, isDestroyed: () => destroyed } as unknown as BrowserWindow;
  const pass = vi.fn();
  const fail = vi.fn();
  installSmokeChecks(window, { project: "project", label: "test", pass, fail });
  sender.emit("dom-ready");
  expect(sender.focus).toHaveBeenCalledOnce();
  const send = (event: unknown) => {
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
  expect(pass).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
  expect(nativeTheme.themeSource).toBe("system");
  destroyed = false;
  expect(send(own)).toBe("project");
  expect(nativeTheme.themeSource).toBe("dark");
  expect(pass).toHaveBeenCalledOnce();
  expect(fail.mock.calls).toEqual([
    ["CSP violation: script-src file"],
    ["Smoke check failed: error"],
  ]);
});
