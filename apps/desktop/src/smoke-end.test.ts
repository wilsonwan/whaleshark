import type { App } from "electron";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { watchEnd } from "./smoke-end.ts";
import { smokeResult } from "./smoke-timing.ts";

test("everything that can end the app is written down", ({ onTestFinished }) => {
  const profile = mkdtempSync(join(tmpdir(), "smoke-"));
  const print = vi.spyOn(console, "error").mockReturnValue();
  onTestFinished(() => {
    print.mockRestore();
    rmSync(profile, { recursive: true, force: true });
  });
  const exit = vi.fn();
  const app = Object.assign(new EventEmitter(), { exit });
  const events = new EventEmitter();
  watchEnd(app as unknown as App, events as unknown as NodeJS.Process, profile);
  app.emit("render-process-gone", {}, {}, { reason: "crashed", exitCode: 139 });
  app.emit("child-process-gone", {}, { type: "GPU", reason: "killed", exitCode: 9 });
  events.emit("unhandledRejection", new Error("late"));
  app.emit("before-quit");
  app.emit("quit", {}, 0);
  events.emit("exit", 0);
  expect(exit).not.toHaveBeenCalled();
  events.emit("uncaughtException", new Error("lost"));
  expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  const { report } = smokeResult(profile, Date.now(), { code: 1 });
  const notes = report.split("\n").filter((line) => line.startsWith("  "));
  expect(notes.map((line) => line.replace(/^  \S+ /, ""))).toEqual([
    "A page process was lost: crashed, exit code 139",
    "A helper process was lost: GPU, killed, exit code 9",
    "Unhandled rejection: Error: late",
    "The app was asked to quit",
    "The app quit with exit code 0",
    "The app's process ended itself with exit code 0",
    "Uncaught error: Error: lost",
  ]);
});
