import type { WebContents, Session } from "electron";
import { describe, expect, test } from "vite-plus/test";
import { guardNavigation, allowPermission, installPermissions, windowOptions } from "./window";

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

  test("disables background throttling only for smoke windows", () => {
    expect(windowOptions("/p.cjs", true, largeScreen).webPreferences?.backgroundThrottling).toBe(
      false,
    );
    expect(windowOptions("/p.cjs", false, largeScreen).webPreferences).not.toHaveProperty(
      "backgroundThrottling",
    );
  });

  test("has no system frame", () => {
    expect(windowOptions("/p.cjs", false, largeScreen).frame).toBe(false);
  });

  test("opens at 1920 by 1080 with a minimum of 720 by 480", () => {
    const options = windowOptions("/p.cjs", false, largeScreen);
    expect([options.width, options.height]).toEqual([1920, 1080]);
    expect([options.minWidth, options.minHeight]).toEqual([720, 480]);
  });

  test("opens at the size of a smaller work area", () => {
    const options = windowOptions("/p.cjs", false, { width: 1366, height: 728 });
    expect([options.width, options.height]).toEqual([1366, 728]);
    expect([options.minWidth, options.minHeight]).toEqual([720, 480]);
  });
});

test("the smoke window stays hidden", () => {
  expect(windowOptions("preload", true, largeScreen).show).toBe(false);
  expect(windowOptions("preload", false, largeScreen).show).toBe(true);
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

test("only the running development page can reload itself", () => {
  const page = "http://127.0.0.1:5174/";
  function blocked(devPage: string | undefined, current: string, url: string) {
    let prevented = false;
    const contents = {
      getURL: () => current,
      on: (name: string, handle: (event: { url: string; preventDefault: () => void }) => void) => {
        expect(name).toBe("will-navigate");
        handle({
          url,
          preventDefault: () => {
            prevented = true;
          },
        });
      },
    };
    guardNavigation(contents as unknown as WebContents, devPage);
    return prevented;
  }
  expect(blocked(page, page, page)).toBe(false);
  expect(blocked(page, page, page + "other")).toBe(true);
  expect(blocked(page, "about:blank", page)).toBe(true);
  expect(blocked(undefined, page, page)).toBe(true);
});
