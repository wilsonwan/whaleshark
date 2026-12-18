import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { desktopSmoke } from "./desktop-smoke.ts";
import { smokeSteps } from "./smoke-timing.ts";

let profile: string;
const child = Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });

vi.mock("node:child_process", () => ({ spawn: () => child }));
vi.mock("../../../scripts/smoke-server.ts", () => ({
  runSmoke: (check: (folders: { userData: string }) => Promise<number>) =>
    check({ userData: profile }),
}));
vi.mock("./ssh/smoke-machine.ts", () => ({
  withSmokeMachine: (_dir: string, check: () => Promise<number>) => check(),
}));

beforeEach(() => {
  vi.useFakeTimers();
  profile = mkdtempSync(join(tmpdir(), "smoke-"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(profile, { recursive: true, force: true });
});

test("the launcher reports progress even if Electron hangs until the backstop", async () => {
  const stop = vi.fn(() => {
    child.emit("exit", null);
    return true as const;
  });
  vi.spyOn(process, "kill").mockImplementation(stop);
  child.kill.mockImplementation(stop);
  const report = vi.fn();
  const run = desktopSmoke({ report, env: {} }, "packaged-app");
  vi.advanceTimersByTime(200);
  const fail = vi.fn();
  const step = smokeSteps(profile, fail);
  step("Shell");
  vi.advanceTimersByTime(800);
  step("Machines");
  vi.advanceTimersByTime(59_999);
  expect(fail).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(fail).toHaveBeenCalledExactlyOnceWith("Desktop smoke step timed out: Machines");
  vi.advanceTimersByTime(178_999);
  expect(stop).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(stop).toHaveBeenCalled();
  expect(await run).toBe(1);
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "Launch 200 ms\nShell 800 ms\nFailed during Machines 239000 ms\n",
  );
});
