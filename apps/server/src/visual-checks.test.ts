import { expect, test, vi } from "vite-plus/test";
import { BrowserReadError, type VisualCheckResult } from "@whaleshark/protocol";
import type { ClientRequester } from "./connection.ts";
import { TestClock } from "./test-sessions.ts";
import { maxChecksPerMinute, VisualChecks } from "./visual-checks.ts";

const params = { session: "s", page: "p", width: 360, pictureHeight: 1200 };
const drawn: VisualCheckResult = {
  state: "drawn",
  scheme: "light",
  errors: [],
  moreErrors: 0,
  height: 300,
  contentWidth: 360,
  picture: null,
};
const { signal } = new AbortController();

function app(
  checkVisual: NonNullable<ClientRequester["checkVisual"]> = async () => drawn,
  features = ["visualChecks"],
) {
  return { features, read: vi.fn(), checkVisual: vi.fn(checkVisual) };
}

function setup() {
  const clock = new TestClock();
  return { clock, checks: new VisualChecks(clock) };
}

test("without an app that can draw, the answer comes at once", async () => {
  const { checks } = setup();
  expect(await checks.check(params, signal)).toBe("no-app");
  const old = app(undefined, ["clientRequests"]);
  checks.connect(old, "whaleshark-desktop");
  expect(await checks.check(params, signal)).toBe("no-app");
  expect(old.checkVisual).not.toHaveBeenCalled();
  const gone = app();
  checks.connect(gone, "whaleshark-desktop");
  checks.disconnect(gone);
  expect(await checks.check(params, signal)).toBe("no-app");
});

test("a computer draws before a phone, and a phone when the computer cannot", async () => {
  const { checks } = setup();
  const phone = app();
  const desktop = app();
  checks.connect(phone, "whaleshark-android");
  checks.connect(desktop, "whaleshark-desktop");
  expect(await checks.check(params, signal)).toBe(drawn);
  expect(phone.checkVisual).not.toHaveBeenCalled();
  desktop.checkVisual.mockRejectedValue(new BrowserReadError());
  expect(await checks.check(params, signal)).toBe(drawn);
  expect(phone.checkVisual).toHaveBeenCalledExactlyOnceWith(params, signal);
  phone.checkVisual.mockRejectedValue(new BrowserReadError("limit_reached"));
  expect(await checks.check(params, signal)).toBe("no-app");
});

test("no other app is asked after one that took all the time", async () => {
  const { checks } = setup();
  const phone = app();
  checks.connect(
    app(() => Promise.reject(new BrowserReadError("timed_out"))),
    "whaleshark-desktop",
  );
  checks.connect(phone, "whaleshark-android");
  expect(await checks.check(params, signal)).toBe("timed-out");
  expect(phone.checkVisual).not.toHaveBeenCalled();
});

test("a cancelled check ends without another app", async () => {
  const { checks } = setup();
  const controller = new AbortController();
  const phone = app();
  checks.connect(
    app(async () => {
      controller.abort();
      throw new BrowserReadError();
    }),
    "whaleshark-desktop",
  );
  checks.connect(phone, "whaleshark-android");
  await expect(checks.check(params, controller.signal)).rejects.toThrow();
  expect(phone.checkVisual).not.toHaveBeenCalled();
});

test("a session checks only a few visuals a minute", async () => {
  const { checks, clock } = setup();
  const desktop = app();
  checks.connect(desktop, "whaleshark-desktop");
  for (let count = 0; count < maxChecksPerMinute; count++)
    expect(await checks.check(params, signal)).toBe(drawn);
  expect(await checks.check(params, signal)).toBe("too-many");
  expect(await checks.check({ ...params, session: "other" }, signal)).toBe(drawn);
  clock.advance(60_000);
  expect(await checks.check(params, signal)).toBe(drawn);
  expect(desktop.checkVisual).toHaveBeenCalledTimes(maxChecksPerMinute + 2);
});
