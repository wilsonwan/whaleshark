import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { WebContents } from "electron";
import { memoryLimit, PageHealth } from "./page-health";
import { Guest } from "./page-test-support";

vi.mock("electron", async () => (await import("./page-test-support")).electron);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function watched(workingSetSize = 1000) {
  const memory = { workingSetSize, peakWorkingSetSize: workingSetSize };
  const health = new PageHealth(() => [{ pid: 7, memory }]);
  const guest = new Guest();
  const stop = vi.fn();
  const unwatch = health.watch(guest as unknown as WebContents, stop);
  return { guest, stop, unwatch, memory };
}

test("a page that answers keeps running", async () => {
  const { stop, guest } = watched();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(stop).not.toHaveBeenCalled();
  expect(guest.ran().length).toBeGreaterThan(10);
});

test("a page that hangs is stopped after four checks without an answer", async () => {
  const { stop, guest } = watched();
  guest.executeJavaScriptInIsolatedWorld.mockReturnValue(new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(8000);
  expect(stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(stop).toHaveBeenCalledExactlyOnceWith("unresponsive");
});

test("a page that answers late starts its count again", async () => {
  const { stop, guest } = watched();
  let answer!: () => void;
  guest.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(
    new Promise<void>((resolve) => (answer = resolve)),
  );
  await vi.advanceTimersByTimeAsync(7000);
  answer();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(stop).not.toHaveBeenCalled();
});

test("a page that takes too much memory is stopped", async () => {
  const { stop, memory } = watched(memoryLimit);
  await vi.advanceTimersByTimeAsync(2000);
  expect(stop).not.toHaveBeenCalled();
  memory.workingSetSize = memoryLimit + 1;
  await vi.advanceTimersByTimeAsync(2000);
  expect(stop).toHaveBeenCalledExactlyOnceWith("stopped");
});

test("nothing is checked once no page is watched", () => {
  const { unwatch } = watched();
  expect(vi.getTimerCount()).toBe(1);
  unwatch();
  expect(vi.getTimerCount()).toBe(0);
});
