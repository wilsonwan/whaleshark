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

test("a temporary entry still present at five seconds fails and cannot pass a tick later", async () => {
  const read = vi.fn(() => (performance.now() <= 5000 ? [temporary] : []));
  const done = waitForEmptyDownloads(read);
  vi.advanceTimersByTime(5000);
  await expect(done).rejects.toThrow(temporary);
  const calls = read.mock.calls.length;
  vi.advanceTimersByTime(10);
  expect(read).toHaveBeenCalledTimes(calls);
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
