import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { windowChannels } from "./window-channels";
import {
  installWindowControls,
  reportScreenLock,
  type ControlledWindow,
  type WindowIpc,
} from "./window-controls";

type Listener = (event: unknown) => unknown;

function setup() {
  const listeners = new Map<string, Listener>();
  const ipc: WindowIpc = {
    on: (channel, listener) => listeners.set(channel, listener as Listener),
    handle: (channel, listener) => listeners.set(channel, listener as Listener),
  };
  const windowEvents = new Map<string, () => void>();
  let maximised = false;
  const mainFrame = { name: "main frame" };
  const webContents = { mainFrame, isDestroyed: () => false, send: vi.fn() };
  const window = {
    webContents,
    isMaximized: () => maximised,
    isDestroyed: () => false,
    minimize: vi.fn(),
    maximize: vi.fn(() => {
      maximised = true;
    }),
    unmaximize: vi.fn(() => {
      maximised = false;
    }),
    close: vi.fn(),
    on: (event: string, listener: () => void) => windowEvents.set(event, listener),
  } satisfies ControlledWindow;
  const restart = vi.fn();
  installWindowControls(ipc, window, restart);
  const send = (channel: string, event: unknown) => listeners.get(channel)!(event);
  const own = { sender: webContents, senderFrame: mainFrame };
  return {
    window,
    restart,
    send,
    own,
    windowEvents,
    setMaximised: (value: boolean) => (maximised = value),
  };
}

let context: ReturnType<typeof setup>;
beforeEach(() => {
  context = setup();
});

describe("window controls", () => {
  test("act on the window for a message from its own page", async () => {
    const { window, send, own } = context;
    send(windowChannels.restart, own);
    expect(context.restart).toHaveBeenCalledOnce();
    send(windowChannels.minimise, own);
    expect(window.minimize).toHaveBeenCalledOnce();
    send(windowChannels.toggleMaximise, own);
    expect(window.maximize).toHaveBeenCalledOnce();
    expect(await send(windowChannels.isMaximised, own)).toBe(true);
    send(windowChannels.toggleMaximise, own);
    expect(window.unmaximize).toHaveBeenCalledOnce();
    send(windowChannels.close, own);
    expect(window.close).toHaveBeenCalledOnce();
  });

  const strangers = {
    "another page": { sender: { mainFrame: {} }, senderFrame: {} },
    "a frame inside the page": { sender: "own", senderFrame: { name: "child frame" } },
    "a frame that is gone": { sender: "own", senderFrame: null },
  };

  test.each(Object.entries(strangers))("ignore a message from %s", (_name, stranger) => {
    const { window, send } = context;
    const event = {
      ...stranger,
      sender: stranger.sender === "own" ? window.webContents : stranger.sender,
    };
    for (const channel of [
      windowChannels.minimise,
      windowChannels.toggleMaximise,
      windowChannels.close,
    ]) {
      send(channel, event);
    }
    expect(window.minimize).not.toHaveBeenCalled();
    expect(window.maximize).not.toHaveBeenCalled();
    expect(window.unmaximize).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();
    context.setMaximised(true);
    expect(send(windowChannels.isMaximised, event)).toBeUndefined();
  });

  test("report maximising and restoring by the window manager to the page", () => {
    const { window, windowEvents, setMaximised } = context;
    setMaximised(true);
    windowEvents.get("maximize")!();
    expect(window.webContents.send).toHaveBeenLastCalledWith(windowChannels.maximisedChanged, true);
    setMaximised(false);
    windowEvents.get("unmaximize")!();
    expect(window.webContents.send).toHaveBeenLastCalledWith(
      windowChannels.maximisedChanged,
      false,
    );
  });

  test("tell the page each time the screen locks, until unsubscribed", () => {
    const { window } = context;
    const listeners = new Set<() => void>();
    const power = {
      on: (_event: "lock-screen", listener: () => void) => listeners.add(listener),
      off: (_event: "lock-screen", listener: () => void) => listeners.delete(listener),
    };
    const stop = reportScreenLock(window, power);
    for (const listener of listeners) listener();
    expect(window.webContents.send).toHaveBeenLastCalledWith(windowChannels.screenLocked);
    stop();
    expect(listeners.size).toBe(0);
  });

  test("tell the page when the computer goes to sleep, as when the screen locks", () => {
    const { window } = context;
    const listeners = new Map<string, Set<() => void>>();
    const power = {
      on: (event: "lock-screen" | "suspend", listener: () => void) =>
        listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
      off: (event: "lock-screen" | "suspend", listener: () => void) =>
        listeners.get(event)?.delete(listener),
    };
    const stop = reportScreenLock(window, power);
    for (const listener of listeners.get("suspend") ?? []) listener();
    expect(window.webContents.send).toHaveBeenLastCalledWith(windowChannels.screenLocked);
    stop();
    expect([...listeners.values()].every((set) => set.size === 0)).toBe(true);
  });
});
