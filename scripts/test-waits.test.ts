import { expect, test, vi } from "vite-plus/test";
import { patient, waitTimeout } from "./test-waits.ts";

test("a wait takes the time of a busy runner unless the test names its own", () => {
  const asked: unknown[] = [];
  const wait = patient((callback, options) => {
    asked.push(options);
    return vi.waitFor(callback);
  });
  const check = () => {};
  void wait(check);
  void wait(check, { interval: 5 });
  void wait(check, { timeout: 20 });
  void wait(check, 30);
  expect(asked).toEqual([
    { timeout: waitTimeout },
    { interval: 5, timeout: waitTimeout },
    { timeout: 20 },
    30,
  ]);
});

test("every test has waits that outlast a slow second", async () => {
  const from = performance.now();
  await vi.waitFor(() => expect(performance.now() - from).toBeGreaterThan(1_100));
});
