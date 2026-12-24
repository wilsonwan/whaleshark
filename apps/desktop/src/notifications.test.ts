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
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  });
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
    locked: vi.fn(() => false),
    localServer: linux,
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
  other.show("0123456789ab/s/1");
  expect(other.platform.create).toHaveBeenCalledWith(expect.objectContaining({ body: item.body }));
  expect(other.send(channels.setBadge, 1)).toBe(false);
  expect(other.platform.badge).not.toHaveBeenCalled();
});

const approve = { token: "7", buttons: ["Allow once", "Deny"] };

test("a button or a written answer goes to the page once, without showing the window", () => {
  const { platform, webContents, window, show } = setup();
  const first = show(item.key, { answer: { ...approve, reply: "Your answer" } });
  expect(platform.create).toHaveBeenLastCalledWith(
    expect.objectContaining({
      actions: [
        { type: "button", text: "Allow once" },
        { type: "button", text: "Deny" },
      ],
      hasReply: true,
      replyPlaceholder: "Your answer",
    }),
  );
  first.emit("action", { actionIndex: 1 });
  first.emit("action", { actionIndex: 0 });
  first.emit("click");
  expect(first.close).toHaveBeenCalledOnce();
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.answer, {
    token: "7",
    button: 1,
  });
  show(item.key, { answer: { token: "8", buttons: [], reply: "Your answer" } }).emit("reply", {
    reply: "Port 80",
  });
  expect(webContents.send).toHaveBeenLastCalledWith(channels.answer, {
    token: "8",
    reply: "Port 80",
  });
  expect(window.show).not.toHaveBeenCalled();
});

test("a notice that was replaced gives no answer, and a locked screen only opens the session", () => {
  const { platform, webContents, show } = setup();
  const old = show(item.key, { answer: approve });
  const current = show(item.key, { answer: { ...approve, token: "8" } });
  old.emit("action", { actionIndex: 0 });
  expect(webContents.send).not.toHaveBeenCalled();
  platform.locked.mockReturnValue(true);
  current.emit("action", { actionIndex: 0 });
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.click, item.key);
});

test.each([
  { ...approve, token: "x" },
  { ...approve, buttons: ["Allow", "Allow for this session", "Deny"] },
  { ...approve, buttons: ["Allow\u202e"] },
  { ...approve, buttons: ["x".repeat(41)] },
  { ...approve, reply: "" },
  null,
])("rejects an invalid answer at the bridge (case %#)", (answer) => {
  const { platform, send } = setup();
  send(channels.show, { ...item, answer });
  expect(platform.create).not.toHaveBeenCalled();
  expect(platform.log).toHaveBeenCalledExactlyOnceWith("answer");
});

test("a client rejects local notification delivery and closure but forwards SSH clicks", () => {
  const { send, show, platform, webContents } = setup(false);
  send(channels.show, item);
  send(channels.close, item.key);
  expect(platform.create).not.toHaveBeenCalled();
  expect(platform.log.mock.calls).toEqual([["key"], ["key"]]);
  const remote = "0123456789ab/session";
  const first = show(remote);
  send(channels.close, remote);
  expect(first.close).toHaveBeenCalledOnce();
  show(remote).emit("click");
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.click, remote);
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
  old.emit("close", {});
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
  rest[0]!.emit("close", {});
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

test("native exceptions and refusals release objects without flashing, logging or retrying", async () => {
  const { send, platform, show, webContents } = setup();
  const fail = () => {
    throw new Error("platform details");
  };
  platform.supported.mockImplementationOnce(fail);
  expect(send(channels.supported)).toBe(false);
  platform.badge.mockImplementationOnce(fail);
  expect(send(channels.setBadge, 1)).toBe(false);
  platform.create.mockImplementationOnce(fail);
  await send(channels.show, item);
  const broken = new Delivery();
  broken.show.mockImplementationOnce(fail);
  platform.create.mockReturnValueOnce(broken);
  await send(channels.show, item);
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

test.each(["did-start-navigation", "did-navigate", "render-process-gone", "destroyed"])(
  "%s retires the old page before a late native click",
  (event) => {
    const { show, window, webContents, platform } = setup();
    const first = show();
    const second = show("local/other");
    webContents.emit(event, { isMainFrame: true, isSameDocument: false });
    first.emit("click");
    second.emit("show");
    expect(window.focus).not.toHaveBeenCalled();
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
    expect(platform.flash).not.toHaveBeenCalled();
    expect(webContents.send).not.toHaveBeenCalled();
  },
);

test("child and same-document navigation leave the notification clickable", () => {
  const { show, webContents } = setup();
  const live = show();
  webContents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  live.emit("click");
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.click, item.key);
});

test("a window that only goes to the background still notifies", () => {
  const { show, window, webContents } = setup();
  window.emit("close", { defaultPrevented: true });
  show().emit("click");
  expect(window.show).toHaveBeenCalledOnce();
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.click, item.key);
});

test("window close refuses clicks and new shows before closed", () => {
  const { show, window, webContents, platform, send } = setup();
  const first = show();
  window.emit("close", { defaultPrevented: false });
  first.emit("click");
  send(channels.show, item);
  expect(window.show).not.toHaveBeenCalled();
  expect(window.focus).not.toHaveBeenCalled();
  expect(webContents.send).not.toHaveBeenCalled();
  expect(platform.create).toHaveBeenCalledOnce();
  expect(first.close).toHaveBeenCalledOnce();
  window.emit("closed");
  expect(first.close).toHaveBeenCalledOnce();
});

test.each(["window", "contents"])(
  "a destroyed %s rejects late callbacks even before its teardown event",
  (what) => {
    const { show, window, webContents, platform } = setup();
    const delivery = show();
    (what === "window" ? window : webContents).isDestroyed.mockReturnValue(true);
    delivery.emit("show");
    delivery.emit("click");
    expect(platform.flash).not.toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    expect(webContents.send).not.toHaveBeenCalled();
  },
);

test.each(["close", "failed", "click", "replace", "evict", "teardown"])(
  "show settles on %s and never before",
  async (reason) => {
    const { send, platform, show, window } = setup();
    const finished = vi.fn();
    const lifetime = send(channels.show, item) as Promise<void>;
    const delivery = platform.create.mock.results[0]!.value as Delivery;
    void lifetime.then(finished);
    delivery.emit("show");
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    if (reason === "replace") show();
    else if (reason === "teardown") window.emit("close", { defaultPrevented: false });
    else if (reason === "evict") for (let i = 0; i < 24; i++) show("local/" + i);
    else delivery.emit(reason, {});
    await Promise.resolve();
    expect(finished).toHaveBeenCalledOnce();
  },
);

const testAlert = {
  key: "test",
  title: "Whaleshark",
  body: "Notifications are working",
  silent: false,
  urgency: "normal",
};

test.each([
  ["key", "test/other"],
  ["key", "test "],
  ["title", "Other"],
  ["body", "Other"],
  ["silent", true],
  ["urgency", "low"],
] as const)("the test rejects a different %s (case %#)", (field, value) => {
  const { platform, send } = setup();
  send(channels.show, { ...testAlert, [field]: value });
  expect(platform.log).toHaveBeenCalledExactlyOnceWith(field);
  expect(platform.create).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a test replaces a test and a click only dismisses it (local server %s)",
  async (localServer) => {
    const { show, send, window, webContents, platform, own } = setup(localServer);
    send(channels.show, testAlert, { ...own, senderFrame: {} });
    send(channels.show, testAlert, { ...own, sender: {} });
    expect(platform.create).not.toHaveBeenCalled();
    const old = show("test", testAlert);
    send(channels.close, "test");
    expect(platform.log).toHaveBeenCalledExactlyOnceWith("key");
    expect(old.close).not.toHaveBeenCalled();
    const retired = send(channels.show, testAlert);
    const current = platform.create.mock.results[1]!.value as Delivery;
    expect(old.close).toHaveBeenCalledBefore(current.show);
    expect(platform.create).toHaveBeenLastCalledWith({
      title: "Whaleshark",
      body: "Notifications are working",
      silent: false,
      urgency: "normal",
      icon: "icon.png",
    });
    old.emit("click");
    expect(current.close).not.toHaveBeenCalled();
    current.emit("show");
    window.isMinimized.mockReturnValue(true);
    current.emit("click");
    await retired;
    expect(current.close).toHaveBeenCalledOnce();
    expect(platform.flash).not.toHaveBeenCalled();
    expect(platform.badge).not.toHaveBeenCalled();
    expect(window.restore).not.toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    expect(webContents.send).not.toHaveBeenCalled();
  },
);

test("tests and sessions share the 24 slots and retire with their page", () => {
  const { show, webContents } = setup();
  const first = show();
  for (let i = 0; i < 23; i++) show("local/" + i);
  const alert = show("test", testAlert);
  expect(first.close).toHaveBeenCalledBefore(alert.show);
  for (let i = 0; i < 23; i++) show("local/new" + i);
  expect(alert.close).not.toHaveBeenCalled();
  show("local/last");
  expect(alert.close).toHaveBeenCalledOnce();
  const next = show("test", testAlert);
  webContents.emit("did-navigate");
  expect(next.close).toHaveBeenCalledOnce();
});

test("Windows still opens the session of a notification that left the screen", () => {
  const remote = "0123456789ab/session";
  const { show, webContents } = setup(false);
  const late = show(remote);
  late.emit("close", { reason: "timedOut" });
  late.emit("click");
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(channels.click, remote);
  webContents.send.mockClear();
  const dismissed = show(remote);
  dismissed.emit("close", { reason: "userCanceled" });
  dismissed.emit("click");
  expect(webContents.send).not.toHaveBeenCalled();
});
