import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { waitForEmptyDownloads } from "./smoke-page";

const temporary = ".org.chromium.Chromium.39FQGS";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("an empty downloads folder passes on the first look", async () => {
  const read = vi.fn(() => []);
  await waitForEmptyDownloads(read);
  expect(read).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([10, 5000])("passes as soon as Chromium removes its entry at %i ms", async (at) => {
  const done = waitForEmptyDownloads(() => (performance.now() < at ? [temporary] : [])).then(() =>
    performance.now(),
  );
  await vi.advanceTimersByTimeAsync(at);
  expect(await done).toBe(at);
});

test("a temporary entry still present at five seconds fails and cannot pass a tick later", async () => {
  const read = vi.fn(() => (performance.now() <= 5000 ? [temporary] : []));
  const done = waitForEmptyDownloads(read);
  vi.advanceTimersByTime(5000);
  await expect(done).rejects.toThrow(temporary);
  const calls = read.mock.calls.length;
  vi.advanceTimersByTime(10);
  expect(read).toHaveBeenCalledTimes(calls);
});

test("a late poll cannot accept a folder first seen empty past the deadline", async () => {
  const read = vi.fn((): string[] => []).mockReturnValueOnce([temporary]);
  const done = waitForEmptyDownloads(read);
  vi.spyOn(performance, "now").mockReturnValue(5001);
  vi.advanceTimersByTime(10);
  await expect(done).rejects.toThrow(temporary);
});

test.each([
  ["test.txt"],
  ["test.txt.crdownload"],
  [temporary + ".crdownload"],
  [".other"],
  [temporary, ".org.chromium.Chromium.abc123"],
  [temporary, "test.txt"],
])("rejects unexpected downloads immediately: %s", async (...entries) => {
  await expect(waitForEmptyDownloads(() => entries)).rejects.toThrow(entries.at(-1));
});

test("a real download during cleanup fails as soon as it appears", async () => {
  const read = vi.fn(() => ["test.txt"]).mockReturnValueOnce([temporary]);
  const done = waitForEmptyDownloads(read);
  vi.advanceTimersToNextTimer();
  await expect(done).rejects.toThrow("test.txt");
  expect(read).toHaveBeenCalledTimes(2);
});

test("a directory read error reaches the caller unchanged", async () => {
  const error = new Error("Cannot read downloads");
  await expect(
    waitForEmptyDownloads(() => {
      throw error;
    }),
  ).rejects.toBe(error);
});
