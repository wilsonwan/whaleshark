import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { desktopSmoke } from "./desktop-smoke.ts";
import { noteEnd, notePassed, smokeResult, smokeSteps } from "./smoke-timing.ts";

let profile: string;
const child = Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });

const spawn = vi.hoisted(() => vi.fn<(command: string, args: string[]) => unknown>());
vi.mock("node:child_process", () => ({ spawn }));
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
  spawn.mockReturnValue(child);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(profile, { recursive: true, force: true });
});

test.runIf(process.platform === "linux").each([
  ["is shown on a virtual screen", {}, true],
  ["stays hidden on a person's screen", { DISPLAY: ":0" }, false],
])("the app's window %s", async (_name, env, shown) => {
  const run = desktopSmoke({ report: vi.fn(), env }, "packaged-app");
  expect(spawn.mock.lastCall![1].includes("--smoke-shown")).toBe(shown);
  child.emit("exit", 1);
  expect(await run).toBe(1);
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
  expect(fail).toHaveBeenCalledExactlyOnceWith(
    "Desktop smoke step timed out: Machines\nIt did not say what it waited for",
  );
  vi.advanceTimersByTime(178_999);
  expect(stop).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(stop).toHaveBeenCalled();
  expect(await run).toBe(1);
  expect(report).toHaveBeenCalledExactlyOnceWith(
    [
      "Launch 200 ms",
      "Shell 800 ms",
      "Failed during Machines 239000 ms",
      "Ended with no exit code, stopped by the launcher: no end after 240000 ms",
      "The app wrote down no reason",
      "",
    ].join("\n"),
  );
});

test("a step that runs out of time tells what it waited for and what it had done", () => {
  const fail = vi.fn<(reason: string) => void>();
  const step = smokeSteps(profile, fail);
  step("Page limits");
  step.waitFor("an earlier step");
  step("Page requests");
  for (let wait = 1; wait <= 42; wait++) {
    step.waitFor(`page ${wait}`);
    vi.advanceTimersByTime(10);
  }
  step.waitFor("the connection");
  vi.advanceTimersByTime(60_000);
  const lines = fail.mock.calls[0]![0].split("\n");
  expect(lines.slice(0, 5)).toEqual([
    "Desktop smoke step timed out: Page requests",
    "The last thing it waited for: the connection, 59580 ms",
    "Before that, in this step:",
    "  2 earlier ones",
    "  page 3, 10 ms",
  ]);
  expect(lines).toHaveLength(44);
  expect(lines.at(-1)).toBe("  page 42, 10 ms");
});

test.each([
  [{ code: 1 }, "exit code 1"],
  [{ code: 0 }, "exit code 0"],
  [{ code: 137 }, "exit code 137 (signal SIGKILL)"],
  [{ code: null, signal: "SIGTERM" as const }, "signal SIGTERM"],
  [
    { code: null, signal: "SIGKILL" as const, stopped: "it got SIGINT" },
    "signal SIGKILL, stopped by the launcher: it got SIGINT",
  ],
])("a check that did not pass tells how it ended: %o", (end, how) => {
  const started = Date.now();
  noteEnd(profile, "The check failed: Error: first line\nsecond line\nthird line");
  const { passed, report } = smokeResult(profile, started, end);
  expect(passed).toBe(false);
  expect(report).toBe(
    `Failed during Launch 0 ms\nEnded with ${how}\nThe app wrote down:\n  ${new Date(started).toISOString()} The check failed: Error: first line. second line\n`,
  );
});

test("a check passes only with the app's word and exit code 0", () => {
  notePassed(profile);
  expect(smokeResult(profile, Date.now(), { code: 0 })).toEqual({
    passed: true,
    report: "Launch 0 ms\n",
  });
  expect(smokeResult(profile, Date.now(), { code: 1 }).passed).toBe(false);
});
