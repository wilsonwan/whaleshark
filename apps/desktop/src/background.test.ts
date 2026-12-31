import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { NativeImage, Notification } from "electron";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { Background, type BackgroundOptions, type BackgroundState } from "./background";
import { linuxTrayProbe } from "./linux-tray";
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

function fixture(started: Partial<BackgroundOptions> = { program }) {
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

function native() {
  const check = vi.fn(async (_icon: boolean) => true);
  const restore = vi.fn();
  const ordinaryClose = vi.fn();
  const base = fixture({
    platform: platformFor("linux"),
    tray: { check, restore, close: ordinaryClose },
  });
  const background = base.make();
  background.attach(base.window);
  onTestFinished(() => background.stop());
  return { ...base, background, check, restore, ordinaryClose };
}

test("Linux requires a registered tray host", async () => {
  const query = vi.fn<() => Promise<string>>();
  const check = linuxTrayProbe(query);
  const signal = new AbortController().signal;
  for (const answer of ["", "b false", "b true or false"]) {
    query.mockResolvedValueOnce(answer);
    expect(await check(false, signal)).toBe(false);
  }
  query.mockResolvedValueOnce("b true\n");
  expect(await check(false, signal)).toBe(true);
});

test.each([":1.55", ":1.55/StatusNotifierItem", ":1.55@/StatusNotifierItem"])(
  "Linux confirms the tray item %s belongs to this process",
  async (item) => {
    const query = vi.fn(async () => "");
    const check = linuxTrayProbe(query);
    const signal = new AbortController().signal;
    query.mockResolvedValueOnce(`b true\nas 2 ":1.12/StatusNotifierItem" "${item}"\n`);
    query.mockResolvedValueOnce(":1.12 0 other\n:1.55 " + process.pid + " app\n");
    expect(await check(true, signal)).toBe(true);
    query.mockResolvedValueOnce('b true\nas 2 ":1.12@/StatusNotifierItem" ":1.55@"\n');
    expect(await check(true, signal)).toBe(false);
  },
);

test("Linux starts off, hides only with its icon, and remembers the first notice across runs", async () => {
  const { background, close, window, showIcon, hideIcon, tellWhere, world } = native();
  const closed = vi.fn();
  background.onClosed(closed);
  expect(close()).toBe(false);
  await background.start();
  expect(background.state).toEqual({ on: false, trayAvailable: true });
  expect(showIcon).not.toHaveBeenCalled();
  expect(await background.set(true)).toEqual({ ok: true });
  await background.set(true);
  expect(showIcon).toHaveBeenCalledOnce();
  expect(world.entry).toBeUndefined();
  expect(close()).toBe(true);
  await background.look();
  expect(window.hide).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledOnce();
  expect(tellWhere).toHaveBeenCalledOnce();
  expect(JSON.parse(readFileSync(join(folder, "background.json"), "utf8"))).toEqual({
    on: true,
    told: true,
  });
  background.stop();
  expect(hideIcon).toHaveBeenCalledOnce();
  const next = native();
  expect(next.close()).toBe(false);
  await next.background.start();
  expect(next.showIcon).toHaveBeenCalledOnce();
  expect(next.close()).toBe(true);
  await next.background.look();
  expect(next.window.hide).toHaveBeenCalledOnce();
  expect(next.tellWhere).not.toHaveBeenCalled();
  next.background.opened();
  expect(await next.background.set(false)).toEqual({ ok: true });
  expect(next.hideIcon).toHaveBeenCalledOnce();
  expect(next.close()).toBe(false);
  expect(next.restore).not.toHaveBeenCalled();
});

test("Linux never hides when detection fails or an icon fails to register", async () => {
  const { background, close, check, showIcon, hideIcon } = native();
  check.mockRejectedValueOnce(new Error("No session bus"));
  await background.start();
  expect(background.state).toEqual({ on: false, trayAvailable: false });
  expect(close()).toBe(false);
  expect(showIcon).not.toHaveBeenCalled();
  check.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await background.set(true)).ok).toBe(false);
  expect(hideIcon).toHaveBeenCalledOnce();
  expect(close()).toBe(false);
  const next = native();
  await next.background.start();
  expect(next.showIcon).not.toHaveBeenCalled();
});

test("Linux rolls back an icon or save failure and keeps an already working icon on a failed save", async () => {
  const { background, showIcon, hideIcon, close } = native();
  await background.start();
  showIcon.mockImplementationOnce(() => {
    throw new Error("Could not draw");
  });
  expect(await background.set(true)).toMatchObject({
    ok: false,
    message: expect.stringContaining("icon"),
  });
  expect(background.state).toEqual({ on: false, trayAvailable: true });
  expect(close()).toBe(false);
  expect(await background.set(true)).toEqual({ ok: true });
  mkdirSync(join(folder, "background.json." + process.pid));
  expect((await background.set(false)).ok).toBe(false);
  expect(background.state.on).toBe(true);
  expect(hideIcon).not.toHaveBeenCalled();
  const next = native();
  expect((await next.background.set(true)).ok).toBe(false);
  expect(next.hideIcon).toHaveBeenCalledOnce();
  expect(next.close()).toBe(false);
});

test("a close cannot hide the window after it is reopened or quit while checking the tray", async () => {
  const { background, close, window, app } = native();
  await background.set(true);
  close();
  background.opened();
  await background.look();
  expect(window.hide).not.toHaveBeenCalled();
  close();
  app.emit("before-quit");
  await background.look();
  expect(window.hide).not.toHaveBeenCalled();
  expect(close()).toBe(false);
});

test("a lost Linux tray restores the hidden window and allows a normal close", async () => {
  vi.useFakeTimers();
  try {
    const { background, check, close, restore, hideIcon } = native();
    await background.set(true);
    close();
    await background.look();
    check.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(restore).toHaveBeenCalledOnce();
    expect(hideIcon).toHaveBeenCalledOnce();
    expect(background.state).toEqual({ on: false, trayAvailable: false });
    expect(close()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("Linux resumes hiding only after the replacement tray icon registers", async () => {
  vi.useFakeTimers();
  try {
    const { background, check, close, restore, showIcon, hideIcon, window, tellWhere } = native();
    await background.set(true);
    close();
    await background.look();
    check.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(restore).toHaveBeenCalledOnce();
    expect(showIcon).toHaveBeenCalledOnce();
    check.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(background.state).toEqual({ on: false, trayAvailable: false });
    expect(hideIcon).toHaveBeenCalledTimes(2);
    check.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(background.state).toEqual({ on: true, trayAvailable: true });
    expect(showIcon).toHaveBeenCalledTimes(3);
    expect(window.hide).toHaveBeenCalledOnce();
    expect(close()).toBe(true);
    await background.look();
    expect(window.hide).toHaveBeenCalledTimes(2);
    expect(tellWhere).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("Linux waits for a tray at startup only while the saved preference is on", async () => {
  vi.useFakeTimers();
  try {
    const previous = native();
    await previous.background.set(true);
    previous.background.stop();
    const { background, check, showIcon } = native();
    check.mockResolvedValueOnce(false);
    await background.start();
    expect(background.state).toEqual({ on: false, trayAvailable: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(background.state).toEqual({ on: true, trayAvailable: true });
    expect(showIcon).toHaveBeenCalledOnce();
    await background.set(false);
    check.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(check).not.toHaveBeenCalled();
    expect(background.state.on).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("a tray lost just before close falls back to closing without a hide or notice", async () => {
  const { background, check, close, ordinaryClose, window, tellWhere } = native();
  await background.set(true);
  check.mockResolvedValue(false);
  close();
  await background.look();
  expect(ordinaryClose).toHaveBeenCalledOnce();
  expect(window.hide).not.toHaveBeenCalled();
  expect(tellWhere).not.toHaveBeenCalled();
  expect(close()).toBe(false);
});

test("Linux leaves the tray working on Cancel and lets a confirmed Quit or shutdown through", async () => {
  const { background, app, close, ask } = native();
  await background.set(true);
  await background.quit();
  expect(app.quit).not.toHaveBeenCalled();
  expect(close()).toBe(true);
  await background.look();
  ask.mockResolvedValueOnce(true);
  await background.quit();
  expect(app.quit).toHaveBeenCalledOnce();
  app.emit("before-quit");
  expect(close()).toBe(false);
  background.cancelQuit();
  background.shutDown();
  expect(close()).toBe(false);
});

test("the Linux notice opens the window and Quit explains that the server stays up", async () => {
  const notice = Object.assign(new EventEmitter(), { show: vi.fn() });
  const create = vi.fn(() => notice as unknown as Notification);
  const open = vi.fn();
  tellWhere(create, open, true);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ body: expect.stringMatching(/system tray.*Quit/) }),
  );
  notice.emit("click");
  expect(open).toHaveBeenCalledOnce();
  const showMessageBox = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
  expect(await askToQuit({ showMessageBox }, true)).toBe(false);
  expect(showMessageBox).toHaveBeenCalledWith(
    expect.objectContaining({
      buttons: ["Cancel", "Quit"],
      cancelId: 0,
      detail: expect.stringMatching(/notifications will stop.*Linux server will keep running/),
    }),
  );
});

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
