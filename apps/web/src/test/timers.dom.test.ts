import { afterEach, expect, test, vi } from "vite-plus/test";
import { restoreRealTimers } from "./timers";

afterEach(() => {
  vi.useRealTimers();
});

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

test("a frame requested on a fake clock runs before real timers return, and later frames still run", async () => {
  await nextFrame();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const ran: string[] = [];
  requestAnimationFrame(() => {
    ran.push("first");
    requestAnimationFrame(() => ran.push("second"));
  });
  restoreRealTimers();
  expect(ran).toEqual(["first", "second"]);
  expect(vi.isFakeTimers()).toBe(false);
  await expect(nextFrame()).resolves.toBeTypeOf("number");
});
