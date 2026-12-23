import { afterEach, expect, test, vi } from "vite-plus/test";
import { windowsDrive } from "./drive";

const folder = "C:\\Users\\Friend\\AppData\\Local\\wsl\\{1}";
afterEach(() => {
  vi.useRealTimers();
});

test.each([
  [folder, "C"],
  ["\\\\?\\d:\\Linux\\Ubuntu", "D"],
])("the drive of %s is %s, with its free space in KiB", async (path, letter) => {
  const read = vi.fn(async () => 5 * 1024 * 1024 + 1);
  expect(await windowsDrive(path, read)).toEqual({ letter, free: 5120 });
  expect(read).toHaveBeenCalledExactlyOnceWith(path.replace("\\\\?\\", ""));
});

test("a drive that cannot be read is not known", async () => {
  const read = vi.fn(async () => 1);
  for (const path of [undefined, "", "\\\\nas\\linux", "\\\\?\\Volume{1}\\linux"])
    expect(await windowsDrive(path, read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(await windowsDrive(folder, () => Promise.reject(new Error("EPERM")))).toBeUndefined();
  expect(await windowsDrive(folder, async () => Number.NaN)).toBeUndefined();
});

test("a drive that does not answer is given up after five seconds", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const drive = windowsDrive(folder, () => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(5000);
  expect(await drive).toBeUndefined();
});
