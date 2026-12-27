import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { NativeImage, Notification } from "electron";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Background, type BackgroundState } from "./background";
import { platformFor } from "./platform";
import type { Spawn } from "./ssh/run-limited";
import { temporaryFolder } from "./ssh/test-support";
import { askToQuit, showTray, tellWhere, trayImage } from "./tray";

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

function fixture(started: Partial<{ program: string | undefined; entry: string }> = { program }) {
  const { world, spawn } = registry();
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() });
  const hideIcon = vi.fn();
  const showIcon = vi.fn(() => hideIcon);
  const ask = vi.fn(async () => false);
  const tellWhere = vi.fn();
  const make = () =>
    new Background({
      app,
      folder,
      showIcon,
      askToQuit: ask,
      tellWhere,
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
  return { world, app, hideIcon, showIcon, ask, tellWhere, make, window, close };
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

test("says where the app is the first time that its window closes, and never again", async () => {
  const { make, window, close, tellWhere } = fixture();
  const background = make();
  background.attach(window);
  await background.set(true);
  expect(tellWhere).not.toHaveBeenCalled();
  close();
  expect(tellWhere).toHaveBeenCalledOnce();
  close();
  await background.set(false);
  await background.set(true);
  const next = fixture();
  next.make().attach(next.window);
  expect(next.close()).toBe(true);
  expect(tellWhere).toHaveBeenCalledOnce();
  expect(next.tellWhere).not.toHaveBeenCalled();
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

test("closing hides the window again after cancelling a confirmed tray quit", async () => {
  const { make, window, close, app, ask } = fixture();
  const background = make();
  background.attach(window);
  await background.set(true);
  ask.mockResolvedValue(true);
  await background.quit();
  expect(app.quit).toHaveBeenCalledOnce();
  app.emit("before-quit");
  expect(close()).toBe(false);
  background.cancelQuit();

  expect(close()).toBe(true);
  expect(window.hide).toHaveBeenCalledOnce();
  expect(app.quit).toHaveBeenCalledOnce();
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

test("the icon next to the clock is the app's own, as large as the screen needs", () => {
  const drawn = {} as NativeImage;
  const resize = vi.fn(() => drawn);
  const createFromPath = vi.fn(() => ({ resize }) as unknown as NativeImage);
  expect(trayImage({ createFromPath }, "app", 1.5)).toBe(drawn);
  expect(createFromPath).toHaveBeenCalledExactlyOnceWith(join("app", "assets", "icon.png"));
  expect(resize).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ width: 24, height: 24 }),
  );

  const icon = Object.assign(new EventEmitter(), {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    destroy: vi.fn(),
  });
  const Tray = vi.fn(function () {
    return icon;
  });
  const electron = { Tray, Menu: { buildFromTemplate: vi.fn() } };
  const open = vi.fn();
  const hide = showTray(electron as unknown as Parameters<typeof showTray>[0], drawn, {
    open,
    quit: vi.fn(),
  });
  expect(Tray).toHaveBeenCalledExactlyOnceWith(drawn);
  icon.emit("click");
  expect(open).toHaveBeenCalledOnce();
  hide();
  expect(icon.destroy).toHaveBeenCalledOnce();
});

test("a click on the word about the icon opens the window", () => {
  const notice = Object.assign(new EventEmitter(), { show: vi.fn() });
  const open = vi.fn();
  tellWhere(() => notice as unknown as Notification, open);
  expect(notice.show).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  notice.emit("click");
  expect(open).toHaveBeenCalledOnce();
});

test("a candidate keeps sign-in pointing at the installation entry until it commits", async () => {
  const { make, world } = fixture({
    program: program.replace("Whaleshark.exe", "candidate\\Whaleshark.exe"),
    entry: program,
  });
  await make().set(true);
  await make().start();
  expect(world.entry).toBe(`"${program}" --in-background`);
});
