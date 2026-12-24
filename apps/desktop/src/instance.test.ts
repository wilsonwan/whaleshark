import { createHash } from "node:crypto";
import { realpathSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { instanceFor, startInstance, takeOverSwitch } from "./instance";
import { linux } from "./platform";
import { startedAgain, windowOptions } from "./window";

test("an instance follows the resolved folder, including aliases and missing paths", ({
  onTestFinished,
}) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "other");
  expect(instanceFor(join(home, ".whaleshark"), home)).toEqual({ kind: "default" });
  const id = createHash("sha256").update(path).digest("hex").slice(0, 12);
  expect(instanceFor(home + "/a/../other", home)).toEqual({ kind: "other", id, label: "other" });
  mkdirSync(path);
  symlinkSync(path, join(home, "alias"));
  expect(instanceFor(join(home, "alias"), home)).toMatchObject({ id });
  expect(instanceFor(join(home, "a/other"), home)).not.toMatchObject({ id });
  expect(instanceFor(join(home, "a *" + "a".repeat(41)), home)).toMatchObject({
    label: "a--" + "a".repeat(37),
  });
});

function fakeApp() {
  const window = {
    restore: vi.fn(),
    focus: vi.fn(),
    isMinimized: () => true,
    isVisible: () => true,
    show: vi.fn(),
  };
  const app = {
    commandLine: {
      appendSwitch: vi.fn(),
      hasSwitch: (_name?: string) => false,
      getSwitchValue: () => "/override",
    },
    getPath: () => "/config",
    setPath: vi.fn(),
    setAppUserModelId: vi.fn(),
    setDesktopName: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    on: vi.fn(),
  };
  const start = (data = "/home/.whaleshark") =>
    startInstance(
      app,
      instanceFor(data, "/home"),
      (args) => startedAgain(window, args),
      (code) => {
        throw new Error("exit " + code);
      },
      linux,
    );
  return { app, start, window };
}
test.each(["/home/.whaleshark", "/home/ws"])(
  "the window, desktop identity and storage for %s",
  (data) => {
    const { app, start, window } = fakeApp();
    start(data);
    const instance = instanceFor(data, "/home");
    const name = instance.kind === "default" ? "whaleshark" : "whaleshark-" + instance.id;
    const storage =
      instance.kind === "default" ? "whaleshark" : "whaleshark-instances/" + instance.id;
    expect(app.setPath).toHaveBeenCalledWith("userData", "/config/" + storage);
    expect(app.setPath).toHaveBeenCalledBefore(app.requestSingleInstanceLock);
    expect(app.setDesktopName).toHaveBeenCalledWith(name);
    expect(app.commandLine.appendSwitch).toHaveBeenCalledWith("class", name);
    expect(
      windowOptions(
        "",
        false,
        { width: 900, height: 720 },
        { instance, app: { version: "1" }, packaged: false },
      ).title,
    ).toBe(data.endsWith("/ws") ? "Whaleshark (ws)" : "Whaleshark");
    expect(app.on).toHaveBeenCalledWith("second-instance", expect.any(Function));
    app.on.mock.calls[0]![1]({}, ["app", "--in-background"]);
    expect(window.focus).not.toHaveBeenCalled();
    app.on.mock.calls[0]![1]({}, ["app"]);
    expect(window.restore).toHaveBeenCalledBefore(window.focus);
  },
);

test("a start that takes over asks again until the running app has ended", () => {
  const { app, start } = fakeApp();
  app.requestSingleInstanceLock.mockReturnValueOnce(false).mockReturnValueOnce(false);
  expect(start).toThrow("exit 0");
  app.requestSingleInstanceLock.mockClear();
  app.commandLine.hasSwitch = (name?: string) => name === takeOverSwitch;
  start();
  expect(app.requestSingleInstanceLock).toHaveBeenCalledTimes(2);
  expect(app.on).toHaveBeenCalledOnce();
});
