import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { sandboxMessage, startInstance } from "./instance";
import { platformFor } from "./platform";
import { startedAgain } from "./window";

test.each(["linux", "win32"] as const)("identity, lock and sandbox on %s", (os) => {
  const platform = platformFor(os);
  const windows = os === "win32";
  expect(platform.localServer).toBe(!windows);
  expect(platform.name).toBe(windows ? "windows" : "linux");
  let smoke = false;
  let sandbox = true;
  let blocked = false;
  const app = {
    commandLine: {
      hasSwitch: (name: string) =>
        (name === "smoke" && smoke) ||
        (name === "no-sandbox" && !sandbox) ||
        (name === "whaleshark-userns-blocked" && blocked),
      appendSwitch: vi.fn(),
      getSwitchValue: (name: string) => (name === "smoke-user-data" ? "/override" : ""),
    },
    setAppUserModelId: vi.fn(),
    setDesktopName: vi.fn(),
    getPath: () => "profile",
    setPath: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    on: vi.fn(),
  };
  const window = {
    isMinimized: () => true,
    isVisible: () => false,
    show: vi.fn(),
    restore: vi.fn(),
    focus: vi.fn(),
  };
  const start = (packaged = false) =>
    startInstance(
      app,
      { kind: "default" },
      (args) => startedAgain(window, args),
      (code) => {
        throw Error("exit " + code);
      },
      platform,
      packaged,
    );
  expect(start()).toBe(false);
  expect(app.setPath).toHaveBeenCalledExactlyOnceWith("userData", join("profile", "whaleshark"));
  expect(app.setPath).toHaveBeenCalledBefore(app.requestSingleInstanceLock);
  if (windows) {
    expect(app.setAppUserModelId).toHaveBeenCalledExactlyOnceWith("dev.whaleshark.app");
    expect(app.commandLine.appendSwitch).not.toHaveBeenCalled();
    expect(app.setDesktopName).not.toHaveBeenCalled();
  } else {
    expect(app.setAppUserModelId).not.toHaveBeenCalled();
    expect(app.setDesktopName).toHaveBeenCalledWith("whaleshark");
    expect(app.commandLine.appendSwitch).toHaveBeenCalledWith("class", "whaleshark");
  }
  app.on.mock.calls[0]![1]({}, ["app"]);
  expect(window.show).toHaveBeenCalledOnce();
  expect(window.restore).toHaveBeenCalledBefore(window.focus);
  app.requestSingleInstanceLock.mockReturnValue(false);
  smoke = true;
  app.on.mockClear();
  expect(start).toThrow("exit 0");
  expect(app.setPath).toHaveBeenLastCalledWith("userData", "/override");
  expect(app.on).not.toHaveBeenCalled();
  smoke = false;
  using log = vi.spyOn(console, "error").mockImplementation(() => {});
  sandbox = false;
  expect(start).toThrow("exit 1");
  expect(log).toHaveBeenCalledWith(windows ? expect.stringContaining("sandbox") : sandboxMessage);
  expect(() => start(true)).toThrow("exit 1");
  blocked = true;
  expect(() => start()).toThrow("exit 1");
  expect(app.requestSingleInstanceLock).toHaveBeenCalledTimes(2);
  app.requestSingleInstanceLock.mockReturnValue(true);
  log.mockClear();
  if (windows) expect(() => start(true)).toThrow("exit 1");
  else {
    expect(start(true)).toBe(true);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "Chromium’s sandbox is off because this system blocks user namespaces.",
    );
  }
});
