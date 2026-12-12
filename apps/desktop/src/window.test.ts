import { describe, expect, test } from "vite-plus/test";
import { allowPermission, windowOptions } from "./window";

const largeScreen = { width: 2560, height: 1440 };

describe("window options", () => {
  test("isolates the renderer and loads the sandboxed preload", () => {
    expect(windowOptions("/bundle/preload.cjs", false, largeScreen).webPreferences).toEqual({
      preload: "/bundle/preload.cjs",
      additionalArguments: [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
  });

  test("passes the smoke flag to the preload only for the smoke check", () => {
    expect(
      windowOptions("/bundle/preload.cjs", true, largeScreen).webPreferences?.additionalArguments,
    ).toEqual(["--smoke"]);
  });

  test("has no system frame", () => {
    expect(windowOptions("/p.cjs", false, largeScreen).frame).toBe(false);
  });

  test("opens at 1440 by 900 with a minimum of 720 by 480", () => {
    const options = windowOptions("/p.cjs", false, largeScreen);
    expect([options.width, options.height]).toEqual([1440, 900]);
    expect([options.minWidth, options.minHeight]).toEqual([720, 480]);
  });

  test("opens at the size of a smaller work area", () => {
    const options = windowOptions("/p.cjs", false, { width: 1366, height: 728 });
    expect([options.width, options.height]).toEqual([1366, 728]);
    expect([options.minWidth, options.minHeight]).toEqual([720, 480]);
  });
});

test("only the app's main page can ask for audio alone", () => {
  const page = "file:///app/index.html";
  const audio = { requestingUrl: page, isMainFrame: true, mediaTypes: ["audio"] };
  expect(allowPermission("media", page, audio)).toBe(true);
  for (const mediaTypes of [undefined, [], ["video"], ["audio", "video"]]) {
    expect(allowPermission("media", page, { ...audio, mediaTypes })).toBe(false);
  }
  for (const requestingUrl of ["file:///elsewhere.html", "https://example.org/"]) {
    expect(allowPermission("media", page, { ...audio, requestingUrl })).toBe(false);
  }
  expect(allowPermission("media", page, { ...audio, isMainFrame: false })).toBe(false);
  expect(allowPermission("display-capture", page, audio)).toBe(false);
  expect(allowPermission("notifications", page, {})).toBe(true);
});
