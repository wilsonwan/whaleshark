import { describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "./desktop";

function fullWindow() {
  return {
    minimise: vi.fn(),
    toggleMaximise: vi.fn(),
    close: vi.fn(),
    isMaximised: vi.fn(async () => true),
    onMaximisedChange: vi.fn(() => () => {}),
  };
}

describe("the desktop interface", () => {
  test("requires the whole native Linux background bridge and a boolean tray result", async () => {
    const background = {
      state: async () => ({ on: true, trayAvailable: "yes" }),
      onChange: vi.fn(),
      onClosed: vi.fn(),
      set: vi.fn(),
    };
    expect(readDesktop({ platform: "windows", background }).background).toBeUndefined();
    expect(
      readDesktop({ platform: "linux", background: { ...background, set: null } }).background,
    ).toBeUndefined();
    const part = readDesktop({ platform: "linux", background }).background!;
    expect(await part.state()).toEqual({ on: true });
    const changed = vi.fn();
    part.onChange(changed);
    background.onChange.mock.calls[0]![0]({ on: true, trayAvailable: true });
    expect(changed).toHaveBeenCalledWith({ on: true, trayAvailable: true });
  });

  test("is missing in a plain browser", () => {
    expect(readDesktop(undefined)).toEqual({});
    expect(readDesktop(null)).toEqual({});
    expect(readDesktop("desktop")).toEqual({});
    expect(readDesktop({})).toEqual({});
  });

  test("keeps file actions independent of an incomplete sign-in bridge", () => {
    const fileAction = vi.fn();
    const mcpSignIn = { start: vi.fn(), cancel: vi.fn(), onProgress: vi.fn() };
    expect(readDesktop({ fileAction, mcpSignIn })).toEqual({ fileAction, mcpSignIn });
    expect(readDesktop({ fileAction, mcpSignIn: { start: vi.fn() } })).toEqual({ fileAction });
  });

  test.each(["minimise", "toggleMaximise", "close", "isMaximised", "onMaximisedChange"])(
    "has no window part when %s is not a function",
    (name) => {
      expect(readDesktop({ window: { ...fullWindow(), [name]: "not a function" } })).toEqual({});
    },
  );

  test("has no window part when reading it throws", () => {
    const desktop = {
      get window() {
        throw new Error("blocked");
      },
    };
    expect(readDesktop(desktop)).toEqual({});
  });

  test("calls through to the exposed functions", async () => {
    const exposed = { ...fullWindow(), cancelClose: vi.fn() };
    const window = readDesktop({ window: exposed }).window!;
    window.minimise();
    window.toggleMaximise();
    window.close();
    window.cancelClose?.();
    expect(exposed.cancelClose).toHaveBeenCalledOnce();
    expect(exposed.minimise).toHaveBeenCalledOnce();
    expect(exposed.toggleMaximise).toHaveBeenCalledOnce();
    expect(exposed.close).toHaveBeenCalledOnce();
    expect(await window.isMaximised()).toBe(true);
  });

  test("passes only true or false to a listener", () => {
    let forward: (value: unknown) => void = () => {};
    const unsubscribe = vi.fn();
    const exposed = {
      ...fullWindow(),
      onMaximisedChange: (listener: (value: unknown) => void) => {
        forward = listener;
        return unsubscribe;
      },
    };
    const listener = vi.fn();
    const stop = readDesktop({ window: exposed }).window!.onMaximisedChange(listener);
    forward("yes");
    forward(true);
    expect(listener.mock.calls).toEqual([[false], [true]]);
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  test("forwards screen locks without what the shell passes, when the shell reports them", () => {
    expect(readDesktop({ window: fullWindow() }).window!.onScreenLock).toBeUndefined();
    let forward: (value?: unknown) => void = () => {};
    const unsubscribe = vi.fn();
    const window = readDesktop({
      window: {
        ...fullWindow(),
        onScreenLock: (listener: (value?: unknown) => void) => {
          forward = listener;
          return unsubscribe;
        },
      },
    }).window!;
    const listener = vi.fn();
    const stop = window.onScreenLock!(listener);
    forward("anything");
    expect(listener.mock.calls).toEqual([[]]);
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

test("the logs folder is read only when it can be opened, and a failure is always text", async () => {
  expect(readDesktop({ logs: { open: "no" } }).logs).toBeUndefined();
  const logs = readDesktop({ logs: { open: async () => 7 } }).logs;
  expect(await logs?.open()).toBe("The logs folder could not be opened.");
  expect(await readDesktop({ logs: { open: async () => "" } }).logs?.open()).toBe("");
  const refused = readDesktop({
    logs: { open: () => Promise.reject(new Error("The folder could not be made")) },
  }).logs;
  expect(await refused?.open()).toBe("The logs folder could not be opened.");
});

describe("the quit key", () => {
  test("is missing in a browser, and when a function is missing", () => {
    expect(readDesktop({}).quitKey).toBeUndefined();
    expect(readDesktop({ quitKey: { set: vi.fn() } }).quitKey).toBeUndefined();
    expect(readDesktop({ quitKey: { onHint: vi.fn() } }).quitKey).toBeUndefined();
  });

  test("sends the choice, and an unknown hint is none", () => {
    let forward: (value: unknown) => void = () => {};
    const unsubscribe = vi.fn();
    const set = vi.fn();
    const quitKey = readDesktop({
      quitKey: {
        set,
        onHint: (listener: (value: unknown) => void) => {
          forward = listener;
          return unsubscribe;
        },
      },
    }).quitKey!;
    quitKey.set("twice");
    expect(set).toHaveBeenCalledExactlyOnceWith("twice");
    const listener = vi.fn();
    const stop = quitKey.onHint(listener);
    for (const hint of ["hold", "twice", "release", "later", 1, null]) forward(hint);
    expect(listener.mock.calls.flat()).toEqual(["hold", "twice", "release", null, null, null]);
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
