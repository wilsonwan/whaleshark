import type { BrowserWindow, IpcMain } from "electron";
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vite-plus/test";
import { updateBridge } from "./bridge";
import { updates } from "./channels";
import type { Updates } from "./controller";

test("only the current attached main document of each live window may act", () => {
  const ipc = new EventEmitter();
  const handle = vi.fn();
  const busy = vi.fn(() => true);
  const detach = vi.fn();
  const controller = {
    page: vi.fn((_live: () => boolean, _notify: (state: unknown) => void) => ({ busy, detach })),
    check: vi.fn(),
    download: vi.fn(),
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
    controller.download,
    busy,
  ])
    expect(fn).not.toHaveBeenCalled();
  expect(send(sender, updates.busy, token, "upload", true)).toBe(true);
  expect(busy).toHaveBeenCalledWith("upload", true);
  call(sender, token, "check");
  call(sender, token, "cancel");
  call(sender, token, "setAutomatic", true);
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
