import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { setImmediate } from "node:timers/promises";
import { visualColours, type VisualStyle } from "@whaleshark/protocol";
import { PageDrawing } from "./page-drawing";
import { forgetPages, served, views, type Guest } from "./page-test-support";
import { preparePages } from "./page-view";

vi.mock("electron", async () => (await import("./page-test-support")).electron);

beforeEach(() => {
  forgetPages();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => vi.useRealTimers());

const style: VisualStyle = {
  scheme: "dark",
  colours: Object.fromEntries(
    visualColours.map((name) => [name, "#123456"]),
  ) as VisualStyle["colours"],
  font: "Inter",
  mono: "monospace",
  radius: 6,
  textSize: 14,
  lineHeight: 1.5,
  faces: [],
};
const wanted = { width: 360, pictureHeight: 0 };
const metrics = (clientWidth: number, clientHeight = 460) => ({
  cssLayoutViewport: { clientWidth, clientHeight },
});

function setup() {
  let pages: ReturnType<typeof preparePages> | undefined;
  const unwatch = vi.fn();
  const watch = vi.fn((_contents: unknown, _stop: (reason: "unresponsive" | "stopped") => void) => {
    return unwatch;
  });
  const drawing = new PageDrawing(
    () => (pages ??= preparePages()),
    () => style,
    { watch },
  );
  const controller = new AbortController();
  const draw = (html = "ok") => drawing.draw(html, wanted, controller.signal);
  /** The contents of the next page, once it was told to load. */
  const next = async (count = 1) => {
    for (let turn = 0; turn < 20 && !views[count - 1]?.url; turn++) await setImmediate();
    const contents = views[count - 1]!;
    contents.executeJavaScriptInIsolatedWorld.mockResolvedValue(420);
    contents.debugger.sendCommand.mockResolvedValue(metrics(360));
    return contents;
  };
  const load = async (contents: Guest) => {
    contents.emit("did-navigate", {}, contents.url);
    await setImmediate();
    contents.emit("preferred-size-changed", {}, { width: 100, height: 699.5 });
    contents.emit("did-finish-load");
    await setImmediate();
  };
  return { drawing, draw, next, load, controller, watch, unwatch };
}

test("a page is drawn at the width asked for, in the app's style, and is gone afterwards", async () => {
  const { draw, next, load, unwatch } = setup();
  const result = draw("<b>ok</b>");
  const contents = await next();
  const answer = served(contents.url).text();
  await load(contents);
  expect(await answer).toMatch(/^<!doctype html><style.*color-scheme:dark.*<b>ok<\/b>$/);
  expect(contents.debugger.sendCommand.mock.calls).toEqual([
    ["Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }],
    [
      "Emulation.setDeviceMetricsOverride",
      { width: 360, height: 460, deviceScaleFactor: 1, mobile: false },
    ],
    ["Page.getLayoutMetrics"],
  ]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toEqual({
    state: "drawn",
    scheme: "dark",
    errors: [],
    moreErrors: 0,
    height: 700,
    contentWidth: 420,
    picture: null,
  });
  expect(contents.close).toHaveBeenCalledOnce();
  expect(unwatch).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test("a page starts only once it has its size", async () => {
  const { draw, next, controller } = setup();
  const result = draw("<b>ok</b>");
  const contents = await next();
  const sizes = [metrics(340), metrics(360, 400), metrics(360)];
  contents.debugger.sendCommand.mockImplementation(async (command) =>
    command === "Page.getLayoutMetrics" ? sizes.shift() : undefined,
  );
  let started = false;
  const answer = served(contents.url)
    .text()
    .then(() => (started = true));
  contents.emit("did-navigate", {}, contents.url);
  for (const left of [2, 1]) {
    await setImmediate();
    expect([sizes.length, started]).toEqual([left, false]);
    await vi.advanceTimersByTimeAsync(10);
  }
  await answer;
  controller.abort();
  await expect(result).rejects.toThrow();
});

test("a page that cannot get its size is not drawn, and is not called unresponsive", async () => {
  const { draw, next } = setup();
  const slow = draw();
  const first = await next();
  first.debugger.sendCommand.mockResolvedValue(metrics(340));
  first.emit("did-navigate", {}, first.url);
  await Promise.all([expect(slow).rejects.toThrow("size"), vi.advanceTimersByTimeAsync(6000)]);
  expect(first.closed).toBe(true);
  const result = draw();
  const contents = await next(2);
  contents.debugger.sendCommand.mockRejectedValue(new Error("gone"));
  contents.emit("did-navigate", {}, contents.url);
  await expect(result).rejects.toThrow("gone");
});

test("only errors are kept, a few of them, with lines of the page's own HTML", async () => {
  const { draw, next, load } = setup();
  const result = draw();
  const contents = await next();
  const say = (message: string, details: object = {}) =>
    contents.emit("console-message", {
      level: "error",
      message,
      lineNumber: 3,
      sourceId: contents.url,
      ...details,
    });
  say("fine", { level: "warning" });
  say("a".repeat(900));
  say("elsewhere", { sourceId: "blob:1" });
  say("half \ud800");
  for (let count = 0; count < 4; count++) say("more");
  await load(contents);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toMatchObject({
    errors: [
      { text: "a".repeat(300), line: 3 },
      { text: "elsewhere" },
      { text: "half ", line: 3 },
      { text: "more", line: 3 },
      { text: "more", line: 3 },
    ],
    moreErrors: 2,
  });
});

test.each<[string, string, (contents: Guest) => void]>([
  [
    "leaves",
    "blocked",
    (contents) => contents.emit("will-frame-navigate", { preventDefault() {} }),
  ],
  ["arrives elsewhere", "blocked", (contents) => contents.emit("did-navigate", {}, "about:blank")],
  [
    "fails elsewhere",
    "blocked",
    (contents) => contents.emit("did-fail-load", {}, -2, "", "https://example.test/", true),
  ],
  [
    "fails to load",
    "stopped",
    (contents) => contents.emit("did-fail-load", {}, -2, "", contents.url, true),
  ],
  ["crashes", "stopped", (contents) => contents.emit("render-process-gone")],
  ["hangs", "unresponsive", (contents) => contents.emit("unresponsive")],
])("a page that %s ends as %s", async (_name, state, happens) => {
  const { draw, next } = setup();
  const result = draw();
  const contents = await next();
  happens(contents);
  expect(await result).toEqual({ state, scheme: "dark", errors: [], moreErrors: 0 });
  expect(contents.close).toHaveBeenCalledOnce();
  expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(Number(state === "unresponsive"));
});

test("a page that never finishes is stopped in time, and one that takes too much memory at once", async () => {
  const { draw, next, watch } = setup();
  const slow = draw();
  const first = await next();
  first.emit("did-navigate", {}, first.url);
  await vi.advanceTimersByTimeAsync(5999);
  expect(first.closed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await slow).toMatchObject({ state: "unresponsive" });
  expect(first.forcefullyCrashRenderer).toHaveBeenCalledOnce();
  const greedy = draw();
  await next(2);
  watch.mock.calls[1]![1]("stopped");
  expect(await greedy).toMatchObject({ state: "stopped" });
});

test("pages are drawn one at a time, and a cancelled one makes room", async () => {
  const { drawing, draw, next, load, controller } = setup();
  const first = draw();
  const second = draw();
  const contents = await next();
  expect(views).toHaveLength(1);
  drawing.close();
  await expect(first).rejects.toThrow();
  expect(contents.closed).toBe(true);
  const other = await next(2);
  await load(other);
  controller.abort();
  await expect(second).rejects.toThrow();
  expect(other.closed).toBe(true);
  await expect(draw()).rejects.toThrow();
  expect(views).toHaveLength(2);
});
