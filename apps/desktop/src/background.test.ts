import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Background, type BackgroundState } from "./background";
import { platformFor } from "./platform";
import type { Spawn } from "./ssh/run-limited";
import { temporaryFolder } from "./ssh/test-support";
import { askToQuit } from "./tray";

let folder: string;
let remove: () => Promise<void>;
beforeEach(async () => ({ path: folder, remove } = await temporaryFolder()));
afterEach(() => remove());

const program = "C:\\Users\\Sam Lee\\Whaleshark\\Whaleshark.exe";

/** The part of the registry that the app writes, and what the person turned off in Windows. */
function registry() {
  const world = { entry: undefined as string | undefined, off: false, broken: false };
  const spawn = ((_command: string, args: readonly string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: null,
      stdin: null,
      kill: () => true,
    });
    const [verb, key] = args as [string, string];
    const answer = (): [number, string] => {
      if (world.broken) return [2, ""];
      if (key.includes("StartupApproved"))
        return world.off ? [0, "  Whaleshark    REG_BINARY    0300000012AB\r\n"] : [1, ""];
      if (verb === "query") return [world.entry === undefined ? 1 : 0, ""];
      world.entry = verb === "add" ? args[args.indexOf("/d") + 1] : undefined;
      return [0, ""];
    };
    const [code, text] = answer();
    child.stdout.end(text);
    child.stdout.once("close", () => child.emit("close", code));
    child.stdout.resume();
    return child as unknown as ChildProcess;
  }) as Spawn;
  return { world, spawn };
}

function fixture(started: Partial<{ program: string | undefined }> = { program }) {
  const { world, spawn } = registry();
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() });
  const hideIcon = vi.fn();
  const showIcon = vi.fn(() => hideIcon);
  const ask = vi.fn(async () => false);
  const make = () =>
    new Background({
      app,
      folder,
      showIcon,
      askToQuit: ask,
      env: { SystemRoot: "C:\\Windows" },
      platform: platformFor("win32"),
      spawn,
      log: () => {},
      ...started,
    });
  const window = Object.assign(new EventEmitter(), { hide: vi.fn() });
  const close = () => {
    const event = { preventDefault: vi.fn() };
    window.emit("close", event);
    return event.preventDefault.mock.calls.length === 1;
  };
  return { world, app, hideIcon, showIcon, ask, make, window, close };
}

test("is off until the person chooses it, and closing the window then quits", async () => {
  const { make, window, close, showIcon, world } = fixture();
  const background = make();
  background.attach(window);
  await background.start();
  expect(background.state).toEqual({ on: false });
  expect(close()).toBe(false);
  expect(showIcon).not.toHaveBeenCalled();
  expect(world.entry).toBeUndefined();
});

test("keeps the app open without its window, and starts it at sign-in, until turned off", async () => {
  const { make, window, close, showIcon, hideIcon, world } = fixture();
  const background = make();
  background.attach(window);
  const closed = vi.fn();
  background.onClosed(closed);
  expect(await background.set(true)).toEqual({ ok: true });
  expect(world.entry).toBe(`"${program}" --in-background`);
  expect(showIcon).toHaveBeenCalledOnce();
  expect(close()).toBe(true);
  expect(window.hide).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledOnce();
  expect(make().state).toEqual({ on: true });

  expect(await background.set(false)).toEqual({ ok: true });
  expect(world.entry).toBeUndefined();
  expect(hideIcon).toHaveBeenCalledOnce();
  expect(close()).toBe(false);
  expect(make().state).toEqual({ on: false });
  expect(await background.set(false)).toEqual({ ok: true });
});

test("quits when the app or Windows ends, and from the icon only after a yes", async () => {
  const { make, window, close, app, ask } = fixture();
  const background = make();
  background.attach(window);
  await background.set(true);
  await background.quit();
  expect(app.quit).not.toHaveBeenCalled();
  let answer!: (yes: boolean) => void;
  ask.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const asked = background.quit();
  await background.quit();
  expect(ask).toHaveBeenCalledTimes(2);
  answer(true);
  await asked;
  expect(app.quit).toHaveBeenCalledOnce();
  app.emit("before-quit");
  expect(close()).toBe(false);

  const next = fixture();
  const other = next.make();
  other.attach(next.window);
  expect(other.state.on).toBe(true);
  next.window.emit("session-end");
  expect(next.close()).toBe(false);
});

test("says when Windows does not start it, and does not overrule the person there", async () => {
  const { make, world } = fixture();
  const background = make();
  const told: BackgroundState[] = [];
  background.onChange((state) => told.push(state));
  await background.set(true);
  world.off = true;
  await background.look();
  expect(told).toEqual([{ on: true }, { on: true, notAtSignIn: true }]);
  world.entry = '"C:\\old\\Whaleshark.exe" --in-background';
  const next = make();
  await next.start();
  expect(world.entry).toContain(program);
  expect(next.state).toEqual({ on: true, notAtSignIn: true });
});

test("says what did not work", async () => {
  const { make, world, showIcon } = fixture();
  const background = make();
  world.broken = true;
  expect(await background.set(true)).toMatchObject({ ok: false });
  expect(background.state).toEqual({ on: true });
  expect(await background.set(false)).toMatchObject({
    ok: false,
    message: expect.stringContaining("Startup") as string,
  });
  rmSync(folder, { recursive: true });
  showIcon.mockClear();
  expect(await background.set(true)).toMatchObject({ ok: false });
  expect(background.state).toEqual({ on: false });
  expect(showIcon).not.toHaveBeenCalled();
});

test("a copy that is not installed is not started at sign-in", async () => {
  const { make, world } = fixture({ program: undefined });
  expect(await make().set(true)).toEqual({ ok: true });
  expect(world.entry).toBeUndefined();
});

test("Quit says what stops, and nothing stops when the question is closed", async () => {
  const showMessageBox = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
  expect(await askToQuit({ showMessageBox })).toBe(false);
  expect(showMessageBox).toHaveBeenCalledWith(
    expect.objectContaining({
      detail: expect.stringMatching(/phones cannot connect.*automations.*server stops/) as string,
      cancelId: 0,
    }),
  );
  showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false });
  expect(await askToQuit({ showMessageBox })).toBe(true);
});
