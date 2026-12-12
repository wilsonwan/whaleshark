import { createHash } from "node:crypto";
import { realpathSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { instanceFor, startInstance, sandboxMessage } from "./instance";
import { linux } from "./platform";
import { windowOptions } from "./window";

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

function fakeApp(smoke = false, sandbox = true, lock = true) {
  const window = { restore: vi.fn(), focus: vi.fn(), isMinimized: () => true };
  const app = {
    commandLine: {
      appendSwitch: vi.fn(),
      hasSwitch: (key: string) => (key === "smoke" ? smoke : !sandbox),
      getSwitchValue: () => "/override",
    },
    getPath: () => "/config",
    setPath: vi.fn(),
    setAppUserModelId: vi.fn(),
    setDesktopName: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => lock),
    on: vi.fn(),
  };
  const start = (data = "/home/.whaleshark") =>
    startInstance(
      app,
      instanceFor(data, "/home"),
      () => window,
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
    app.on.mock.calls[0]![1]();
    expect(window.restore).toHaveBeenCalledBefore(window.focus);
  },
);
test("smoke storage wins and a second start exits successfully", () => {
  const { app, start } = fakeApp(true, true, false);
  expect(() => start()).toThrow("exit 0");
  expect(app.setPath).toHaveBeenCalledWith("userData", "/override");
  expect(app.on).not.toHaveBeenCalled();
});
test("no sandbox stops startup before taking a lock", () => {
  const { app, start } = fakeApp(false, false);
  using log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => start()).toThrow("exit 1");
  expect(log).toHaveBeenCalledWith(sandboxMessage);
  expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
});
