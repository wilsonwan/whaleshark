import { EventEmitter } from "node:events";
import type { BrowserWindow, IpcMain, NotificationConstructorOptions } from "electron";
import { expect, test, vi } from "vite-plus/test";
import { notificationChannels as channels } from "./notification-channels";
import { installNotifications } from "./notifications";

const item = {
  key: "local/s/1",
  title: "<Title>",
  body: "<b>&</b>",
  silent: false,
  urgency: "normal",
};

class Delivery extends EventEmitter {
  show = vi.fn();
  close = vi.fn();
}

function setup(linux = true) {
  const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
  const add = handlers.set.bind(handlers);
  const webContents = { mainFrame: {}, isDestroyed: vi.fn(() => false), send: vi.fn() };
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  });
  const platform = {
    linux,
    icon: "icon.png",
    supported: vi.fn(() => true),
    badge: vi.fn((_count: number) => true),
    flash: vi.fn(),
    log: vi.fn(),
    create: vi.fn((_options: NotificationConstructorOptions) => new Delivery()),
  };
  installNotifications(
    { on: add, handle: add } as unknown as IpcMain,
    window as unknown as BrowserWindow,
    platform,
  );
  const own = { sender: webContents, senderFrame: webContents.mainFrame };
  const send = (channel: string, value?: unknown, event: unknown = own) =>
    handlers.get(channel)!(event, value);
  const show = (key = item.key, fields: object = {}) => {
    send(channels.show, { ...item, key, ...fields });
    return platform.create.mock.results.at(-1)!.value as Delivery;
  };
  return { platform, window, webContents, own, send, show };
}

test.each([
  ["key", null],
  ["key", "other/id"],
  ["key", "local"],
  ["key", "local/"],
  ["key", "ABCDEF123456/s"],
  ["key", "local/" + "🐋".repeat(201)],
  ["key", "local/" + "x".repeat(201)],
  ["title", ""],
  ["title", "\n"],
  ["title", "\u202e"],
  ["title", "\u200b"],
  ["title", "x".repeat(101)],
  ["title", "🐋".repeat(101)],
  ["body", 42],
  ["body", "\u2028"],
  ["body", "\u2029"],
  ["body", "x".repeat(201)],
  ["body", "🐋".repeat(201)],
  ["urgency", "critical"],
  ["silent", 1],
] as const)("rejects invalid %s at the bridge (case %#)", (field, value) => {
  const { platform, send } = setup();
  send(channels.show, { ...item, [field]: value });
  expect(platform.create).not.toHaveBeenCalled();
  expect(platform.log).toHaveBeenCalledExactlyOnceWith(field);
});

test("the full limits are accepted, only Linux body markup is escaped and extras stay out", () => {
  const { platform, show, send } = setup();
  show("0123456789ab/" + "🐋".repeat(200), { title: "🐋".repeat(100), body: "🐋".repeat(200) });
  expect(platform.create).toHaveBeenCalledOnce();
  show(item.key, { actions: [{}] });
  expect(platform.create).toHaveBeenLastCalledWith({
    title: item.title,
    body: "&lt;b&gt;&amp;&lt;/b&gt;",
    icon: "icon.png",
    silent: false,
    urgency: "normal",
  });
  send(channels.close, "bad");
  expect(platform.log).toHaveBeenCalledExactlyOnceWith("key");
  const other = setup(false);
  other.show();
  expect(other.platform.create).toHaveBeenCalledWith(expect.objectContaining({ body: item.body }));
  expect(other.send(channels.setBadge, 1)).toBe(false);
  expect(other.platform.badge).not.toHaveBeenCalled();
});

test("only live main frames can ask about support, focus, delivery or badges", () => {
  const { platform, own, window, send, show } = setup();
  const current = show();
  window.isFocused.mockReturnValue(true);
  for (const event of [
    { ...own, senderFrame: null },
    { ...own, senderFrame: {} },
    { ...own, sender: {} },
  ]) {
    expect(send(channels.supported, undefined, event)).toBe(false);
    expect(send(channels.focused, undefined, event)).toBe(false);
    expect(send(channels.setBadge, 1, event)).toBe(false);
    send(channels.show, item, event);
    send(channels.close, item.key, event);
  }
  window.isDestroyed.mockReturnValue(true);
  send(channels.close, item.key);
  expect(platform.badge).not.toHaveBeenCalled();
  expect(platform.create).toHaveBeenCalledOnce();
  expect(current.close).not.toHaveBeenCalled();
});

test("replacement retires the old object before the new one shows, even with late callbacks", () => {
  const { window, webContents, show } = setup();
  const old = show();
  const current = show();
  expect(old.close).toHaveBeenCalledBefore(current.show);
  old.emit("close");
  old.emit("failed");
  old.emit("click");
  old.emit("show");
  expect(webContents.send).not.toHaveBeenCalled();
  window.isMinimized.mockReturnValue(true);
  current.emit("click");
  current.emit("click");
  expect(current.close).toHaveBeenCalledOnce();
  expect(window.restore).toHaveBeenCalledBefore(window.show);
  expect(window.show).toHaveBeenCalledBefore(window.focus);
  expect(window.focus).toHaveBeenCalledBefore(webContents.send);
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.click, item.key);
});

test("the 25th closes the oldest across machines and window teardown retires all remaining", () => {
  const { show, send, webContents, window } = setup();
  const first = show();
  const rest = Array.from({ length: 23 }, (_, i) => show("local/" + i));
  expect(first.close).not.toHaveBeenCalled();
  const last = show("0123456789ab/s/1");
  expect(first.close).toHaveBeenCalledBefore(last.show);
  first.emit("click");
  rest[0]!.emit("close");
  send(channels.close, "local/1");
  window.emit("closed");
  expect(rest[0]!.close).not.toHaveBeenCalled();
  for (const delivery of [...rest.slice(1), last]) {
    expect(delivery.close).toHaveBeenCalledOnce();
    delivery.emit("click");
  }
  expect(webContents.send).not.toHaveBeenCalled();
});

test("only a shown normal notification flashes until native focus returns", () => {
  const { show, send, platform, window, webContents } = setup();
  show(item.key, { urgency: "low" }).emit("show");
  const request = show();
  expect(platform.flash).not.toHaveBeenCalled();
  request.emit("show");
  expect(platform.flash).toHaveBeenCalledExactlyOnceWith(true);
  window.isFocused.mockReturnValue(true);
  window.emit("focus");
  expect(send(channels.focused)).toBe(true);
  expect(webContents.send).toHaveBeenLastCalledWith(channels.focusChange, true);
  show().emit("show");
  expect(platform.flash.mock.calls).toEqual([[true], [false]]);
  window.isMinimized.mockReturnValue(true);
  expect(send(channels.focused)).toBe(false);
  window.isMinimized.mockReturnValue(false);
  window.isVisible.mockReturnValue(false);
  expect(send(channels.focused)).toBe(false);
  window.isVisible.mockReturnValue(true);
  window.isFocused.mockReturnValue(false);
  window.emit("blur");
  expect(webContents.send).toHaveBeenLastCalledWith(channels.focusChange, false);
});

test("badge support is the result of each write, even without notifications", () => {
  const { send, platform } = setup();
  expect(send(channels.supported)).toBe(true);
  platform.supported.mockReturnValue(false);
  expect(send(channels.supported)).toBe(false);
  send(channels.show, item);
  expect(platform.create).not.toHaveBeenCalled();
  for (const count of [-1, 1.5, 10000, "0", NaN])
    expect(send(channels.setBadge, count)).toBe(false);
  expect(platform.log.mock.calls).toEqual(Array(5).fill(["count"]));
  platform.badge.mockReturnValueOnce(false);
  expect(send(channels.setBadge, 0)).toBe(false);
  expect(send(channels.setBadge, 9999)).toBe(true);
  expect(platform.badge.mock.calls).toEqual([[0], [9999]]);
});

test("native exceptions and refusals release objects without flashing, logging or retrying", () => {
  const { send, platform, show, webContents } = setup();
  const fail = () => {
    throw new Error("platform details");
  };
  platform.supported.mockImplementationOnce(fail);
  expect(send(channels.supported)).toBe(false);
  platform.badge.mockImplementationOnce(fail);
  expect(send(channels.setBadge, 1)).toBe(false);
  platform.create.mockImplementationOnce(fail);
  send(channels.show, item);
  const broken = new Delivery();
  broken.show.mockImplementationOnce(fail);
  platform.create.mockReturnValueOnce(broken);
  show();
  broken.emit("click");
  const refused = show();
  refused.emit("failed", {}, "platform details");
  refused.emit("click");
  refused.emit("show");
  send(channels.close, item.key);
  expect(refused.close).not.toHaveBeenCalled();
  expect(platform.create).toHaveBeenCalledTimes(3);
  expect(broken.show).toHaveBeenCalledOnce();
  expect(refused.show).toHaveBeenCalledOnce();
  expect(platform.flash).not.toHaveBeenCalled();
  expect(platform.log).not.toHaveBeenCalled();
  expect(webContents.send).not.toHaveBeenCalled();
});

test("a failed flash or close does not keep the old object active or block the next click", () => {
  const { show, platform, webContents, window } = setup();
  const fail = () => {
    throw new Error("native error");
  };
  platform.flash.mockImplementationOnce(fail);
  const first = show();
  first.emit("show");
  first.close.mockImplementationOnce(fail);
  const second = show();
  first.emit("click");
  second.emit("click");
  expect(window.restore).not.toHaveBeenCalled();
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.click, item.key);
  expect(platform.log).not.toHaveBeenCalled();
});
