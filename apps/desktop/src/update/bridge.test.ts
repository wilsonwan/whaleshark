import type { BrowserWindow, IpcMain } from "electron";
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vite-plus/test";
import { updateBridge } from "./bridge";
import { updates } from "./channels";
import type { Updates } from "./controller";

function fixture() {
  const ipc = new EventEmitter();
  const handle = vi.fn();
  const busy = vi.fn(() => true);
  const detach = vi.fn();
  const controller = {
    page: vi.fn((_live: () => boolean, _notify: (state: unknown) => void) => ({ busy, detach })),
    check: vi.fn(),
    download: vi.fn(),
    later: vi.fn(),
    cancel: vi.fn(),
    automatic: vi.fn(),
    snapshot: vi.fn(() => "state"),
  };
  const attach = updateBridge(
    Object.assign(ipc, { handle }) as unknown as IpcMain,
    controller as unknown as Updates,
  );
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: vi.fn(() => false),
    isLoadingMainFrame: vi.fn(() => false),
    send: vi.fn(),
  });
  const window = { webContents: contents, isDestroyed: vi.fn(() => false) };
  attach(window as unknown as BrowserWindow);
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  const send = (event: object, channel: string, ...args: unknown[]) => {
    const request = { ...event, returnValue: undefined };
    ipc.emit(channel, request, ...args);
    return request.returnValue;
  };
  expect(handle.mock.calls[0][0]).toBe(updates.action);
  const call = handle.mock.calls[0][1];
  const start = () => send(sender, updates.attach);
  return { controller, window, contents, sender, send, start, call, detach, busy };
}

test("only the current attached main document of each live window may act", () => {
  const { controller, window, contents, sender, send, start, call, detach, busy } = fixture();
  expect(start()).toBe(false);
  contents.emit("did-navigate");
  expect(send(sender, updates.attach, 0)).toBe(false);
  const token = start();
  expect(token).toBe(1);
  expect(start()).toBe(false);
  expect(call(sender, token, "state")).toBe("state");
  call(sender, token, "check");
  expect(controller.check).not.toHaveBeenCalled();
  contents.emit("did-finish-load");
  for (const event of [
    { ...sender, sender: {} },
    { ...sender, senderFrame: null },
    { ...sender, senderFrame: {} },
  ]) {
    expect(send(event, updates.busy, token, "upload", true)).toBe(false);
    expect(call(event, token, "state")).toBeUndefined();
    call(event, token, "check");
  }
  for (const args of [
    ["check", 1],
    ["cancel", false],
    ["later", "1.2.3"],
    ["later", "1.2.3", 1, false],
    ["download"],
    ["download", "1.2.3", 1, 1],
    ["setAutomatic", 1],
    ["setAutomatic", false, 1],
    ["state", 0],
  ])
    expect(call(sender, token, ...args)).toBeUndefined();
  expect(controller.snapshot).toHaveBeenCalledOnce();
  for (const fn of [
    controller.automatic,
    controller.check,
    controller.cancel,
    controller.later,
    controller.download,
    busy,
  ])
    expect(fn).not.toHaveBeenCalled();
  expect(send(sender, updates.busy, token, "upload", true)).toBe(true);
  expect(busy).toHaveBeenCalledWith("upload", true);
  call(sender, token, "check");
  call(sender, token, "cancel");
  call(sender, token, "setAutomatic", true);
  call(sender, token, "later", "1.2.3", 1);
  expect(controller.later).toHaveBeenCalledWith("1.2.3", 1);
  call(sender, token, "download", "1.2.3", 1);
  expect(controller.check).toHaveBeenCalledOnce();
  expect(controller.cancel).toHaveBeenCalledOnce();
  expect(controller.automatic).toHaveBeenCalledWith(true);
  expect(controller.download).toHaveBeenCalledWith("1.2.3", 1);
  const [live, notify] = controller.page.mock.calls[0];
  expect(live()).toBe(true);
  notify("sample");
  expect(contents.send).toHaveBeenCalledWith(updates.changed, token, "sample");
  contents.isLoadingMainFrame.mockReturnValueOnce(true);
  expect(live()).toBe(false);
  contents.emit("did-start-navigation", {}, "", false, true);
  expect(live()).toBe(false);
  expect(detach).toHaveBeenCalledOnce();
  expect(call(sender, token, "state")).toBeUndefined();
  contents.emit("did-navigate");
  const second = start();
  expect(second).toBe(2);
  contents.emit("did-finish-load");
  expect(call(sender, token, "state")).toBeUndefined();
  expect(send(sender, updates.busy, token, "upload", false)).toBe(false);
  expect(call(sender, second, "state")).toBe("state");
  window.isDestroyed.mockReturnValueOnce(true);
  expect(call(sender, second, "state")).toBeUndefined();
  contents.isDestroyed.mockReturnValueOnce(true);
  expect(call(sender, second, "state")).toBeUndefined();
  contents.emit("render-process-gone");
  expect(call(sender, second, "state")).toBeUndefined();
  contents.emit("destroyed");
  expect(detach).toHaveBeenCalledTimes(3);
});

test("a dead window or renderer receives no update events", () => {
  const { controller, window, contents, start } = fixture();
  contents.emit("did-navigate");
  start();
  contents.emit("did-finish-load");
  const [, notify] = controller.page.mock.calls[0];
  window.isDestroyed.mockReturnValueOnce(true);
  notify("dead window");
  contents.isDestroyed.mockReturnValueOnce(true);
  notify("dead renderer");
  contents.mainFrame = {};
  notify("different frame");
  expect(contents.send).not.toHaveBeenCalled();
});

test("main document navigation retires the previous update subscription", () => {
  const { controller, contents, start, detach } = fixture();
  contents.emit("did-navigate");
  start();
  contents.emit("did-finish-load");
  const [live, notify] = controller.page.mock.calls[0];
  contents.emit("did-start-navigation", {}, "", true, true);
  contents.emit("did-start-navigation", {}, "", false, false);
  expect(detach).not.toHaveBeenCalled();
  contents.emit("did-start-navigation", {}, "", false, true);
  expect(detach).toHaveBeenCalledOnce();
  notify("in flight");
  contents.emit("did-navigate");
  const token = start();
  contents.emit("did-finish-load");
  expect(live()).toBe(false);
  notify("late");
  const [current, send] = controller.page.mock.calls[1];
  expect(current()).toBe(true);
  send("current");
  expect(contents.send).toHaveBeenCalledExactlyOnceWith(updates.changed, token, "current");
});
