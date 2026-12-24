import type { WebContents, Session } from "electron";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  allowPermission,
  installPermissions,
  readPlace,
  restoreState,
  sizeWithoutScreen,
  windowOptions,
  windowPlace,
  workAreas,
} from "./window";

const largeScreen = { width: 2560, height: 1440 };

describe("window options", () => {
  test("isolates the renderer and loads the sandboxed preload", () => {
    expect(windowOptions("/bundle/preload.cjs", false, largeScreen).webPreferences).toEqual({
      preload: "/bundle/preload.cjs",
      additionalArguments: [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    });
  });

  test("passes the smoke flag to the preload only for the smoke check", () => {
    expect(
      windowOptions("/bundle/preload.cjs", true, largeScreen).webPreferences?.additionalArguments,
    ).toEqual(["--smoke"]);
  });

  test("disables background throttling only for smoke windows", () => {
    expect(windowOptions("/p.cjs", true, largeScreen).webPreferences?.backgroundThrottling).toBe(
      false,
    );
    expect(windowOptions("/p.cjs", false, largeScreen).webPreferences).not.toHaveProperty(
      "backgroundThrottling",
    );
  });

  test("opens at 1920 by 1080 with a minimum of 720 by 480", () => {
    const options = windowOptions("/p.cjs", false, largeScreen);
    expect(options).toMatchObject({ frame: false, show: true });
    expect(windowOptions("/p.cjs", true, largeScreen).show).toBe(false);
    expect(windowOptions("/p.cjs", false, largeScreen, undefined, undefined, true).show).toBe(
      false,
    );
    expect([options.width, options.height]).toEqual([1920, 1080]);
    expect([options.minWidth, options.minHeight]).toEqual([720, 480]);
  });

  test("opens at the size of a smaller work area", () => {
    const options = windowOptions("/p.cjs", false, { width: 1366, height: 728 });
    expect([options.width, options.height]).toEqual([1366, 728]);
    expect([options.minWidth, options.minHeight]).toEqual([720, 480]);
  });

  test("opens at 1920 by 1080 while no screen is there", () => {
    const none = { workArea: { x: 0, y: 0, width: 0, height: 0 } };
    const areas = workAreas([none, none]);
    expect(areas).toEqual([]);
    expect(windowOptions("/p.cjs", false, areas[0])).toMatchObject({ width: 1920, height: 1080 });
    const setSize = vi.fn();
    sizeWithoutScreen({ setSize });
    sizeWithoutScreen({ setSize }, { width: 1200, height: 800 });
    expect(setSize.mock.calls).toEqual([
      [1920, 1080],
      [1200, 800],
    ]);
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

test("installed media handlers require the owning window and its main frame", () => {
  let check!: NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>;
  let request!: NonNullable<Parameters<Session["setPermissionRequestHandler"]>[0]>;
  const page = "file:///app/index.html";
  const contents = {
    session: {
      setPermissionCheckHandler: (fn: typeof check) => {
        check = fn;
      },
      setPermissionRequestHandler: (fn: typeof request) => {
        request = fn;
      },
    },
  } as unknown as WebContents;
  installPermissions(contents, page);
  for (const sender of [contents, {} as WebContents]) {
    for (const isMainFrame of [true, false]) {
      const details = { requestingUrl: page, isMainFrame };
      const allowed = sender === contents && isMainFrame;
      expect(check(sender, "media", "file://", { ...details, mediaType: "audio" })).toBe(allowed);
      let answer: boolean | undefined;
      request(
        sender,
        "media",
        (value) => {
          answer = value;
        },
        { ...details, mediaTypes: ["audio"] },
      );
      expect(answer).toBe(allowed);
    }
  }
});

describe("the place of the window across a new start", () => {
  const bounds = { x: -120, y: 40, width: 1111, height: 777 };
  const window = (on?: "maximised" | "fullscreen" | "minimised") => ({
    getNormalBounds: () => bounds,
    isMaximized: () => on === "maximised",
    isFullScreen: () => on === "fullscreen",
    isMinimized: () => on === "minimised",
  });

  test.each([undefined, "maximised", "fullscreen", "minimised"] as const)(
    "is told and restored: %s",
    (state) => {
      const place = readPlace(windowPlace(window(state)));
      expect(place).toEqual({ bounds, state: state ?? "normal" });
      expect(
        windowOptions("/p.cjs", false, largeScreen, undefined, undefined, false, place!.bounds),
      ).toMatchObject(bounds);
      const next = { maximize: vi.fn(), minimize: vi.fn(), setFullScreen: vi.fn() };
      restoreState(next, place!.state);
      expect(next.maximize).toHaveBeenCalledTimes(state === "maximised" ? 1 : 0);
      expect(next.setFullScreen).toHaveBeenCalledTimes(state === "fullscreen" ? 1 : 0);
      expect(next.minimize).toHaveBeenCalledTimes(state === "minimised" ? 1 : 0);
    },
  );

  test.each(["", "1,2,3,4", "1,2,-3,4,normal", "1,2,3,4,other", "a,2,3,4,normal"])(
    "is left out when it cannot be read: %s",
    (text) => expect(readPlace(text)).toBeUndefined(),
  );
});
